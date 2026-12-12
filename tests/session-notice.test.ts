import test from "node:test";
import assert from "node:assert/strict";
import { consumeSessionNotice, rememberSessionNotice } from "../src/lib/session-notice.ts";

function inMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

test("a fresh tab has no prior-session notice", () => {
  assert.equal(consumeSessionNotice(inMemoryStorage(), 1000), null);
});

test("a confirmed expiry can be shown once and only in the redirecting tab", () => {
  const tab = inMemoryStorage();
  rememberSessionNotice(tab, "session-expired", 1000);
  assert.equal(consumeSessionNotice(inMemoryStorage(), 1001), null);
  assert.equal(consumeSessionNotice(tab, 1001), "session-expired");
  assert.equal(consumeSessionNotice(tab, 1002), null);
});

test("unverified sessions are distinct and stale notices are discarded", () => {
  const tab = inMemoryStorage();
  rememberSessionNotice(tab, "session-unverified", 1000);
  assert.equal(consumeSessionNotice(tab, 1001), "session-unverified");
  rememberSessionNotice(tab, "session-expired", 1000);
  assert.equal(consumeSessionNotice(tab, 122000), null);
  assert.equal(consumeSessionNotice(tab, 1001), null);
});
