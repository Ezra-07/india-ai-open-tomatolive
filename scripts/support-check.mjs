// HTTP-only check. Uses fresh evaluation actors, without payment or model credentials.
import assert from "node:assert/strict";
import { api, place, seed, send, status } from "./client.mjs";

const team = await seed(0, 2, 2);
const [alice, bob] = team.customers;
const [pending, cancelled] = await Promise.all([
  place(team, undefined, alice),
  place(team, undefined, bob),
]);
const endpoint = "support/ask";
const tracking = "Where is my order?";
const delay = "Why is it late?";

async function ask(actor, order, question, expectedTool) {
  const response = await api(endpoint, actor, { order_id: order.id, question });
  const snapshot = await api("orders/" + order.id, actor);
  assert.deepEqual(response.tools, [expectedTool]);
  assert.ok(["workers-ai", "local-bayes"].includes(response.model));
  for (const field of ["delay_reason", "eta_minutes"])
    assert.equal(response[field], snapshot[field]);
  assert.equal(response.order_status, snapshot.status);
  if (process.env.EXPECT_REMOTE_AI === "true")
    assert.equal(
      response.model,
      "workers-ai",
      expectedTool + " used local inference",
    );
  console.log(
    response.model,
    expectedTool,
    response.order_status,
    response.delay_reason,
  );
  return response;
}

try {
  await status(bob, cancelled.id, "CANCELLED");
  for (const [actor, other] of [
    [bob, pending],
    [alice, cancelled],
  ]) {
    const denied = await send(endpoint, actor, {
      order_id: other.id,
      question: tracking,
    });
    assert.equal(denied.status, 403);
  }
  const [first, second, why] = await Promise.all([
    ask(alice, pending, tracking, "get_order"),
    ask(bob, cancelled, tracking, "get_order"),
    ask(alice, pending, delay, "explain_delay"),
  ]);
  assert.match(first.answer, /waiting for payment/i);
  assert.match(second.answer, /cancelled/i);
  assert.equal(second.delay_reason, null);
  assert.equal(why.delay_reason, "PAYMENT_PENDING");
  assert.equal(why.evidence, null);
  assert.match(why.answer, /payment/i);
  console.log(
    "Both tools, fresh order facts and cross-customer isolation passed.",
  );
} finally {
  await status(alice, pending.id, "CANCELLED");
}
