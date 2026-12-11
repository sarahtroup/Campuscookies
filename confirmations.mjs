// Deploy separately from square-checkout.mjs. See confirmations.md.
const encoder = new TextEncoder();
const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", dateStyle: "full"
});
const reply = status => new Response(null, {status});

async function valid(request, raw, env) {
  const signature = request.headers.get("x-square-hmacsha256-signature");
  if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(env.SQUARE_SIGNATURE_KEY),
    {name: "HMAC", hash: "SHA-256"}, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(atob(signature), c => c.charCodeAt(0)),
    encoder.encode(env.NOTIFICATION_URL + raw));
}

function summary(items) {
  let total = 0;
  let known = true;
  const rows = [];
  for (const item of items) {
    const name = (item.name || "Item").split(" · Prepared for pickup on ")[0];
    const count = Number(item.quantity ?? 1);
    const box = name.match(/^Box(?: \d+)? – (\d+) cookies?$/);
    if (box) total += count * Number(box[1]);
    else if (name.endsWith(" – individually wrapped")) total += count;
    else if (!name.startsWith("Gift box")) known = false;
    rows.push(box && count === 1 ? name : count + " × " + name);
    // Square checkout stores flavor counts in each modifier's name.
    for (const flavor of item.modifiers || []) rows.push("  • " + flavor.name);
  }
  if (known && total > 0) rows.push("Total cookies: " + total);
  return rows.join("\n");
}

function confirmation(order, pickup, cents) {
  const first = pickup.recipient.display_name?.trim().split(/\s+/)[0];
  return `${first ? "Hi " + first : "Hello"},

Thank you for your order! We’re excited to bake something special for you.

Your Order
${summary(order.line_items)}
Total paid: ${new Intl.NumberFormat("en-US", {style:"currency", currency:"USD"}).format(cents / 100)}

Your Pickup Details
Order number: ${order.ticket_name || order.id}
Pickup date: ${date.format(new Date(pickup.pickup_at))}
Pickup time: 9:30 a.m. to 3 p.m. Eastern
Pickup location: The Arc Jacksonville, 1050 N. Davis Street, Jacksonville, FL 32209

Please have your order confirmation ready when you arrive.

Cookies with a purpose. ❤️

Campus Cookies is a social enterprise of The Arc Jacksonville that creates jobs and training opportunities for people with intellectual and developmental differences.

With every order, you’re helping individuals build valuable job skills, gain confidence, and experience the pride of meaningful employment.

With gratitude,
The Campus Cookies Team
A social enterprise of The Arc Jacksonville`;
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST" || request.url !== env.NOTIFICATION_URL) return reply(404);
    if (!env.SQUARE_SIGNATURE_KEY || !env.SQUARE_LOCATION_ID || !env.SQUARE_ACCESS_TOKEN) return reply(503);
    try {
      const raw = await request.text();
      if (!await valid(request, raw, env)) return reply(403);
      const event = JSON.parse(raw);
      const p = event.data?.object?.payment;
      if (!["payment.created", "payment.updated"].includes(event.type) ||
          p?.status !== "COMPLETED" || p.location_id !== env.SQUARE_LOCATION_ID ||
          !p.order_id || p.refunded_money?.amount > 0) return reply(204);
      // Keep repeated deliveries within the provider's 24-hour idempotency window.
      const age = Date.now() - Date.parse(p.created_at);
      if (!Number.isFinite(age) || age > 23 * 3600000 || age < -300000) return reply(204);
      const live = env.SQUARE_ENV === "production";
      const base = live ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
      const result = await fetch(base + "/v2/orders/" + encodeURIComponent(p.order_id), {
        headers: {Authorization: "Bearer " + env.SQUARE_ACCESS_TOKEN, "Square-Version": "2026-11-18"},
        signal: AbortSignal.timeout(4000)
      });
      if (!result.ok) return reply(503);
      const {order} = await result.json();
      const fulfillment = order.fulfillments?.find(f => f.type === "PICKUP");
      const pickup = fulfillment?.pickup_details;
      if (order.id !== p.order_id || order.location_id !== env.SQUARE_LOCATION_ID ||
          order.state === "CANCELED" || !order.reference_id ||
          !order.line_items?.some(i => i.name?.includes(" · Prepared for pickup on ")) ||
          !pickup?.note?.includes("1050 N. Davis Street") ||
          ["CANCELED","FAILED"].includes(fulfillment.state) ||
          !(order.total_money?.amount > 0) || !(p.amount_money?.amount + (p.tip_money?.amount ?? 0) >= order.total_money.amount) ||
          p.amount_money?.currency !== "USD" || order.total_money.currency !== "USD") return reply(204);
      const paid = p.total_money ?? p.amount_money;
      if (paid.currency !== "USD" || !Number.isSafeInteger(paid.amount) ||
          paid.amount < order.total_money.amount) return reply(204);
      const to = live ? pickup.recipient?.email_address : env.TEST_TO;
      if (!env.RESEND_API_KEY || !env.MAIL_FROM || !pickup.recipient ||
          !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to || "") ||
          !Number.isFinite(Date.parse(pickup.pickup_at))) return reply(503);
      const sent = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json",
          "Idempotency-Key": "campus-" + (live ? "live-" : "test-") + order.id},
        body: JSON.stringify({from: env.MAIL_FROM, to: [to],
          subject: "Your Campus Cookies order is confirmed! 🍪", text: confirmation(order, pickup, paid.amount)}),
        signal: AbortSignal.timeout(4000)
      });
      return reply(sent.ok ? 204 : 503);
    } catch {
      return reply(503);
    }
  }
};
