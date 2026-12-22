import test from "node:test";
import assert from "node:assert/strict";
import { deleteMessageText } from "../src/lib/negotiation-message.ts";

const sent = { id: "a", senderId: "buyer", text: "Hello", createdAt: 123 };
const reply = { ...sent, id: "b", senderId: "broker", text: "Hi" };

test("deleting text preserves the original position, timestamp and concurrent replies", () => {
  const result = deleteMessageText([sent, reply], "a", "buyer");
  assert.deepEqual(result, [{ ...sent, text: "", deleted: true }, reply]);
  assert.equal(sent.text, "Hello");
  assert.throws(() => deleteMessageText(result, "a", "buyer"));
  assert.equal(deleteMessageText(result, "b", "broker")[1].text, "");
});

test("rejects another person's text, offers, missing and ambiguous messages", () => {
  assert.throws(() => deleteMessageText([sent], "a", "broker"));
  assert.throws(() => deleteMessageText([{ ...sent, offerAmount: 100 }], "a", "buyer"));
  assert.throws(() => deleteMessageText([sent], "missing", "buyer"));
  assert.throws(() => deleteMessageText([sent, sent], "a", "buyer"));
});
