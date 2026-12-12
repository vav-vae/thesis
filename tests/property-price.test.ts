import test from "node:test";
import assert from "node:assert/strict";
import { formatPropertyPrice, parsePropertyPrice } from "../src/lib/property-price.ts";

test("Philippine peso prices show grouping without redundant zero centavos", () => {
  assert.equal(formatPropertyPrice("9999"), "₱9,999");
  assert.equal(formatPropertyPrice(2950000), "₱2,950,000");
  assert.equal(parsePropertyPrice("PHP 9,999.25"), 9999.25);
  assert.equal(formatPropertyPrice("₱9,999.25"), "₱9,999.25");
});

test("missing or unstructured values prompt the buyer for a price", () => {
  assert.equal(formatPropertyPrice(undefined), "Contact for price");
  assert.equal(formatPropertyPrice("Contact broker"), "Contact for price");
  assert.equal(parsePropertyPrice("9,999/month"), null);
  assert.equal(parsePropertyPrice(-9999), null);
});
