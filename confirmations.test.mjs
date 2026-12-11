import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import worker from "./confirmations.mjs";

const env = {NOTIFICATION_URL:"https://example.org/square", SQUARE_SIGNATURE_KEY:"fixture",
  SQUARE_LOCATION_ID:"shop", SQUARE_ACCESS_TOKEN:"fake", RESEND_API_KEY:"fake",
  MAIL_FROM:"shop@example.org", TEST_TO:"test@example.org"};
const payment = {status:"COMPLETED", location_id:"shop", order_id:"order1",
  created_at:new Date().toISOString(), amount_money:{currency:"USD",amount:2100}};
const order = {id:"order1", reference_id:"box", location_id:"shop", total_money:payment.amount_money,
  line_items:[{quantity:"1", modifiers:[{name:"4 × Valedictorian"},{name:"2 × Party Animal"}], name:"Box – 6 cookies · Prepared for pickup on Friday, January 8, 2027"}],
  fulfillments:[{type:"PICKUP", pickup_details:{pickup_at:"2027-01-08T14:30:00Z",
    note:"1050 N. Davis Street", recipient:{display_name:"Jo Smith",email_address:"jo@example.org"}}}]};
const calls = [];
let failure = false;
globalThis.fetch = async (url, options) => {
  if (url.endsWith("/orders/order1")) return Response.json({order});
  assert.equal(url,"https://api.resend.com/emails");
  calls.push([options.headers["Idempotency-Key"], JSON.parse(options.body)]);
  return new Response(null,{status:failure ? 429 : 200});
};
async function send(changes={}, key="fixture") {
  const body = JSON.stringify({type:"payment.updated",data:{object:{payment:{...payment,...changes}}}});
  const signature = createHmac("sha256",key).update(env.NOTIFICATION_URL + body).digest("base64");
  return (await worker.fetch(new Request(env.NOTIFICATION_URL,{method:"POST",body,
    headers:{"x-square-hmacsha256-signature":signature}}),env)).status;
}
assert.equal(await send({}, "wrong"),403);
for (const change of [{status:"PENDING"},{location_id:"other"},{refunded_money:{amount:1}},
  {created_at:"2020-01-01"},{amount_money:{amount:100,currency:"USD"}}]) assert.equal(await send(change),204);
order.reference_id = "";
assert.equal(await send(),204);
assert.equal(calls.length,0);
order.reference_id = "box";
assert.equal(await send(),204);
assert.deepEqual(calls[0][1].to,["test@example.org"]);
env.SQUARE_ENV = "production";
assert.equal(await send(),204);
assert.equal(await send(),204);
assert.deepEqual(calls[1],calls[2]);
assert.deepEqual(calls[1][1].to,["jo@example.org"]);
for (const part of ["Hi Jo,", "Friday, January 8, 2027","1050 N. Davis","9:30 a.m.","intellectual and developmental differences"])
  assert.ok(calls[1][1].text.includes(part));
assert.ok(!calls[1][1].text.includes("one cookie at a time"));
assert.ok(calls[1][1].text.includes("Box – 6 cookies\n  • 4 × Valedictorian\n  • 2 × Party Animal\nTotal cookies: 6"));
order.line_items.push({name:"Gift box",quantity:"1"},{name:"Box 2 – 12 cookies",quantity:"1"},
  {name:"Overachiever – individually wrapped",quantity:"3"});
assert.equal(await send(),204);
assert.ok(calls.at(-1)[1].text.includes("3 × Overachiever – individually wrapped\nTotal cookies: 21"));
assert.ok(calls[1][1].text.includes("Total cookies: 6\nTotal paid: $21.00"));
assert.equal(await send({total_money:{amount:2355,currency:"USD"},tip_money:{amount:255,currency:"USD"}}),204);
assert.ok(calls.at(-1)[1].text.includes("Total paid: $23.55"));
failure = true;
assert.equal(await send(),503);
