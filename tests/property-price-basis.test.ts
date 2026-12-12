import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePriceBasis, priceBasisLabel } from "../src/lib/property-price-basis.ts";

test("price basis labels distinguish sale, rent, and survey samples", () => {
  assert.equal(priceBasisLabel("sale"), "Sale price");
  assert.equal(priceBasisLabel("monthly_rent"), "Monthly rent");
  assert.equal(priceBasisLabel("sample"), "Sample price · not an offer");
});

test("legacy or unknown prices do not imply sale or rent", () => {
  for (const input of [undefined, null, "", "invalid", 0]) {
    assert.equal(parsePriceBasis(input), "");
    assert.equal(priceBasisLabel(input), "Listed price");
  }
});
