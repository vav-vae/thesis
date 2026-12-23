import assert from "node:assert/strict";
import test from "node:test";
import { featuredProperties } from "../src/lib/featured-properties.ts";

test("homepage skips drafts, duplicate tours and unavailable properties, stops at three", async () => {
  const calls: string[][] = [];
  const tours = ["e", "a", "b", "c", "d", "b", "f", "g", "bad/path"].map(propertyId => ({ propertyId, panoramaUrl: "test" }));
  const cards = await featuredProperties([...tours, { propertyId: "aa", panoramaUrl: "test", status: "draft" }], async ids => {
    calls.push(ids);
    return ids.filter(id => id !== "b").map(id => ({ id, status: id === "a" ? "hidden" : "active", brokerId: "private" }));
  });
  assert.deepEqual(calls, [["a", "b", "c"], ["d", "e", "f"]]);
  assert.deepEqual(cards.map(c => c.id), ["c", "d", "e"]);
  assert.equal("brokerId" in cards[0], false);
});

test("no property reads without a published panorama", async () => {
  assert.deepEqual(await featuredProperties([{ propertyId: "a" }], async () => assert.fail()), []);
});
