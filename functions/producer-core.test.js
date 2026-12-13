const test = require("node:test"); const assert = require("node:assert/strict");
const { eventId, scheduleEvent, negotiationEvent, verificationEvent, validEvent } = require("./producer-core");
test("schedule transitions", () => { assert.equal(scheduleEvent(null, { brokerId: "b", status: "pending" }).type, "viewing-request"); assert.equal(scheduleEvent({ status: "pending" }, { status: "pending" }), null); assert.equal(scheduleEvent({ status: "pending" }, { status: "confirmed", buyerId: "u" }).recipientId, "u"); assert.equal(scheduleEvent({ status: "confirmed" }, { status: "rescheduled", buyerId: "u" }).type, "viewing-rescheduled"); });
test("negotiation derives the other participant from messages", () => { assert.equal(negotiationEvent({ messages: [] }, { buyerId: "u", brokerId: "b", messages: [{ senderId: "u" }] }).recipientId, "b"); assert.equal(negotiationEvent({ messages: [{ senderId: "u" }] }, { buyerId: "u", brokerId: "b", messages: [{ senderId: "u" }] }), null); assert.equal(negotiationEvent({ messages: [{ senderId: "u" }] }, { buyerId: "u", brokerId: "b", messages: [{ senderId: "u" }, { senderId: "b" }] }).recipientId, "u"); });
test("verification and constraints", () => { assert.equal(verificationEvent({ verificationStatus: "pending" }, { role: "broker", verificationStatus: "verified" }, "b").recipientId, "b"); assert.equal(verificationEvent({ verificationStatus: "verified" }, { role: "broker", verificationStatus: "verified" }, "b"), null); assert.equal(validEvent({ type: "negotiation-update", target: "/buyer/negotiations" }), true); assert.equal(validEvent({ type: "negotiation-update", target: "https://evil" }), false); });
test("event IDs are stable", () => assert.equal(eventId("x", "s", "r", "v"), eventId("x", "s", "r", "v")));

test("new conversations and replies target only the other participant's chat", () => {
  const chat = { buyerId: "u", brokerId: "b", messages: [{ senderId: "u", text: "private" }] };
  const first = negotiationEvent(null, chat, "u_house");
  assert.deepEqual(first, { type: "negotiation-started", recipientId: "b", target: "/broker/negotiations?chat=u_house" });
  assert.ok(validEvent(first));
  const reply = { ...chat, messages: [...chat.messages, { senderId: "b" }] };
  assert.deepEqual(negotiationEvent(chat, reply, "u_house"), {
    type: "negotiation-update", recipientId: "u", target: "/buyer/negotiations?chat=u_house",
  });
  assert.equal(negotiationEvent(reply, chat), null);
  assert.equal(negotiationEvent(null, { ...chat, archivedBy: ["b"] }), null);
  assert.equal(negotiationEvent(null, { ...chat, brokerId: "u" }), null);
  assert.equal(negotiationEvent(null, { ...chat, messages: [{senderId: "x"}] }), null);
});
