const prices = {
  valedictorian: "Valedictorian",
  "all-nighter": "The All-Nighter",
  "party-animal": "Party Animal",
  overachiever: "Overachiever",
  "nutty-professor": "Nutty Professor",
};
const catalogLocation = "LHQMWSVB3PVF2";
const cookieVariations = {
  valedictorian: "SU7ZVZMPLIPNYC7WFYMBCVVF",
  "all-nighter": "KFTE55EVLLLJ7CCXQTDTHVFP",
  "party-animal": "ON7AMI4M3QOXJSXEF7FCNSBR",
  overachiever: "RPGAQ6CLUPNQL4IIEGCVTTXD",
  "nutty-professor": "67NJNFKSJA7N7Y7ANIDXPCGB",
};
const giftVariations = {
  6: "2X6XUU2HPOPUG4G5RU4DYQXO",
  12: "RPGGRDTWL45IZTC64BKO6NBT",
};
const storefrontOrigins = new Set([
  "https://sarahtroup.github.io",
  "https://campuscookiesjax.com",
  "https://www.campuscookiesjax.com",
]);
const checkoutHosts = new Set(["square.link", "sandbox.square.link", "checkout.square.site"]);
const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

const checkoutDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric",
});

function pickupTime(pickup, now = new Date()) {
  if (typeof pickup !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(pickup) || pickup < "2027-01-08") return null;
  const day = new Date(pickup + "T00:00:00Z");
  if (day.getUTCDay() !== 5 || day.toISOString().slice(0, 10) !== pickup) return null;
  const cutoffDay = new Date(day.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  const {year, month, day: date, hour, minute} = Object.fromEntries(
    eastern.formatToParts(now).map(({type, value}) => [type, value])
  );
  if (`${year}-${month}-${date}T${hour}:${minute}` >= cutoffDay + "T09:30") return null;
  // 13:30 UTC is 9:30 a.m. in daylight time and 8:30 a.m. in standard time.
  const daylightCandidate = new Date(pickup + "T13:30:00Z");
  const localHour = eastern.formatToParts(daylightCandidate).find(part => part.type === "hour").value;
  return localHour === "09" ? daylightCandidate.toISOString() : pickup + "T14:30:00Z";
}

function checkoutResponse(origin, status, data) {
  return new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...(origin ? {"Access-Control-Allow-Origin": origin} : {}),
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

const inventoryWebhookPath = "/square-inventory-webhook";
const inventoryWebhookUrl = "https://campus-cookies-checkout.stroup-e78.workers.dev" + inventoryWebhookPath;
const boxUidPrefix = "campus-mixed-box-";
const squareVersion = "2026-11-18";

async function verifySquareWebhook(signature, secret, raw) {
  if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), {name: "HMAC", hash: "SHA-256"}, false, ["verify"]
  );
  const bytes = Uint8Array.from(atob(signature), char => char.charCodeAt(0));
  return crypto.subtle.verify("HMAC", key, bytes, encoder.encode(inventoryWebhookUrl + raw));
}

function boxFlavorCounts(order) {
  const counts = new Map();
  const flavors = Object.entries(prices);
  for (const item of order.line_items ?? []) {
    if (!item.uid?.startsWith(boxUidPrefix)) continue;
    const size = Object.keys(giftVariations).find(key => giftVariations[key] === item.catalog_object_id);
    if (!size || item.quantity !== "1") throw Error("Invalid Campus Cookies gift box");
    const seen = new Set();
    let total = 0;
    for (const modifier of item.modifiers ?? []) {
      const match = /^([0-9]{1,2}) × (.+)$/.exec(modifier.name ?? "");
      const flavor = match && flavors.find(([, label]) => label === match[2]);
      if (!flavor || seen.has(flavor[0])) throw Error("Invalid Campus Cookies box flavor");
      const quantity = Number(match[1]);
      if (quantity < 1) throw Error("Invalid Campus Cookies box quantity");
      const variation = cookieVariations[flavor[0]];
      seen.add(flavor[0]);
      total += quantity;
      counts.set(variation, (counts.get(variation) ?? 0) + quantity);
    }
    if (total !== Number(size)) throw Error("Campus Cookies box flavors did not match size");
  }
  return counts;
}

async function inventoryWebhook(request, env) {
  if (request.method !== "POST") return new Response(null, {status: 405});
  if (env.SQUARE_ENV !== "production" || env.SQUARE_LOCATION_ID !== catalogLocation ||
      !env.SQUARE_ACCESS_TOKEN || !env.SQUARE_INVENTORY_WEBHOOK_SIGNATURE_KEY) {
    return new Response(null, {status: 503});
  }
  const raw = await request.text();
  if (raw.length > 100000) return new Response(null, {status: 413});
  if (!await verifySquareWebhook(request.headers.get("x-square-hmacsha256-signature"),
      env.SQUARE_INVENTORY_WEBHOOK_SIGNATURE_KEY, raw)) return new Response(null, {status: 401});
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response(null, {status: 400});
  }
  if (!["payment.created", "payment.updated"].includes(event?.type)) return new Response(null, {status: 204});
  const payment = event.data?.object?.payment;
  if (payment?.status !== "COMPLETED" || payment.location_id !== catalogLocation ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(payment.order_id ?? "")) return new Response(null, {status: 204});

  const headers = {
    Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
    "Square-Version": squareVersion,
    "Content-Type": "application/json",
  };
  try {
    const orderResponse = await fetch("https://connect.squareup.com/v2/orders/" + payment.order_id, {
      headers, signal: AbortSignal.timeout(3500),
    });
    if (!orderResponse.ok) throw Error("Square order lookup failed");
    const {order} = await orderResponse.json();
    if (order?.id !== payment.order_id) throw Error("Square order missing");
    if (order.location_id !== catalogLocation || order.state === "CANCELED" ||
        !/^[a-f0-9]{32}$/.test(order.reference_id ?? "")) return new Response(null, {status: 204});
    const counts = boxFlavorCounts(order);
    if (!counts.size) return new Response(null, {status: 204});
    if (order.total_money?.currency !== "USD" || payment.amount_money?.currency !== "USD" ||
        order.total_money.amount !== payment.amount_money.amount) {
      throw Error("Campus Cookies payment did not cover the full order");
    }
    const occurredAt = new Date(payment.created_at).toISOString();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(order.id));
    const key = Array.from(new Uint8Array(digest).slice(0, 20), byte => byte.toString(16).padStart(2, "0")).join("");
    const changes = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([id, quantity]) => ({
      type: "ADJUSTMENT",
      adjustment: {
        reference_id: order.id, catalog_object_id: id, catalog_object_type: "ITEM_VARIATION",
        location_id: catalogLocation, from_state: "IN_STOCK", to_state: "SOLD",
        quantity: String(quantity), occurred_at: occurredAt,
      },
    }));
    const adjustment = await fetch("https://connect.squareup.com/v2/inventory/changes/batch-create", {
      method: "POST", headers, signal: AbortSignal.timeout(3500),
      body: JSON.stringify({idempotency_key: key, changes}),
    });
    if (!adjustment.ok) throw Error("Square inventory adjustment failed: " + adjustment.status);
    return new Response(null, {status: 204});
  } catch (error) {
    console.error("Campus Cookies inventory webhook:", error.message);
    return new Response(null, {status: 503});
  }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === inventoryWebhookPath) return inventoryWebhook(request, env);
    const origin = request.headers.get("Origin");
    const allowed = storefrontOrigins.has(origin);
    const respond = (status, data) => checkoutResponse(allowed ? origin : null, status, data);
    if (new URL(request.url).pathname !== "/checkout") return respond(404, {error: "Not found."});
    if (!allowed) return respond(403, {error: "Open checkout from Campus Cookies."});
    if (request.method === "OPTIONS") return respond(204, null);
    if (request.method !== "POST") return respond(405, {error: "Use POST."});
    if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
      return respond(415, {error: "Send the order as JSON."});
    }
    let order;
    try {
      const raw = await request.text();
      if (raw.length > 4096) return respond(413, {error: "Order is too large."});
      order = JSON.parse(raw);
    } catch {
      return respond(400, {error: "Review your box and try again."});
    }

    const {id, pickup, quantities, gift, name, email} = order ?? {};
    const boxes = order?.boxes ?? [{quantities, gift}];
    const pickupAt = pickupTime(pickup);
    if (!pickupAt) return respond(400, {error: "Choose an available Friday. Orders close at 9:30 a.m. Eastern the Friday before pickup."});
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) ||
        typeof name !== "string" || !name.trim() || name.length > 100 ||
        typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !Array.isArray(boxes) || boxes.length < 1 || boxes.length > 10 ||
        !boxes.every(box => box && typeof box.gift === "boolean" &&
          (box.individual === undefined || typeof box.individual === "boolean") && box.quantities &&
          Object.keys(box.quantities).length === 5 &&
          Object.keys(prices).every(key => Number.isInteger(box.quantities[key]) && box.quantities[key] >= 0 && box.quantities[key] <= (box.individual ? 125 : 48)) &&
          (box.individual
            ? !box.gift && Object.values(box.quantities).some(qty => qty > 0)
            : [6, 12, 24, 36, 48].includes(Object.values(box.quantities).reduce((total, qty) => total + qty, 0))))) {
      return respond(400, {error: "Review your contact information and fill the selected box size."});
    }

    const production = env.SQUARE_ENV === "production";
    if (!env.SQUARE_ACCESS_TOKEN || !env.SQUARE_LOCATION_ID ||
        (production && env.SQUARE_LOCATION_ID !== catalogLocation)) {
      return respond(503, {error: "Online payment is temporarily unavailable."});
    }
    const base = production ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
    const pickupMessage = `Prepared for pickup on ${checkoutDate.format(new Date(pickupAt))}`;
    const items = boxes.flatMap(({quantities, gift, individual}, index) => {
      if (individual) return Object.entries(prices).flatMap(([key, label]) => quantities[key] ? [{
        quantity: String(quantities[key]),
        ...(production ? {catalog_object_id: cookieVariations[key]} : {
          name: `${label} – individually wrapped`,
          base_price_money: {amount: 350, currency: "USD"},
        }),
      }] : []);
      const size = Object.values(quantities).reduce((total, qty) => total + qty, 0);
      const modifiers = Object.entries(prices).filter(([key]) => quantities[key] > 0).map(([key, label]) => ({
        name: `${quantities[key]} × ${label}`,
        base_price_money: {amount: 0, currency: "USD"},
      }));
      if (production && gift && giftVariations[size]) {
        return [{uid: boxUidPrefix + index, catalog_object_id: giftVariations[size], quantity: "1", modifiers}];
      }
      const boxLabel = boxes.length > 1 ? `Box ${index + 1}` : "Box";
      const boxItem = {
        name: `${boxLabel} – ${size} cookies`,
        quantity: "1", modifiers,
        base_price_money: {amount: size * 350, currency: "USD"},
      };
      if (!gift) return [boxItem];
      return [boxItem, {
        name: boxes.length > 1 ? `Gift box (Box ${index + 1})` : "Gift box",
        quantity: "1", base_price_money: {amount: 500, currency: "USD"},
      }];
    });
    const firstItem = items[0];
    const lineItems = [
      "catalog_object_id" in firstItem
        ? {...firstItem, note: pickupMessage}
        : {...firstItem, name: `${firstItem.name} · ${pickupMessage}`},
      ...items.slice(1),
    ];
    const note = `${pickupMessage}, 9:30 a.m.–3 p.m. ET, 1050 N. Davis Street, Jacksonville`;
    try {
      const response = await fetch(base + "/v2/online-checkout/payment-links", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
          "Square-Version": squareVersion,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: id,
          order: {
            location_id: env.SQUARE_LOCATION_ID, reference_id: id, line_items: lineItems,
            fulfillments: [{
              type: "PICKUP", state: "PROPOSED",
              pickup_details: {
                schedule_type: "SCHEDULED", pickup_at: pickupAt, note,
                recipient: {display_name: name.trim(), email_address: email},
              },
            }],
          },
          payment_note: note,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (response.ok) {
        const link = new URL((await response.json()).payment_link.url);
        if (link.protocol === "https:" && checkoutHosts.has(link.hostname)) {
          return respond(200, {checkoutUrl: link.href});
        }
      }
    } catch {
      // Keep provider response details and credentials out of the storefront.
    }
    return respond(503, {error: "Square checkout is temporarily unavailable. Please try again."});
  },
};
