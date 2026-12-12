import test from "node:test";
import assert from "node:assert/strict";
import { propertyBrowseHref, propertyDetailsHref } from "../src/lib/buyer-property-links.ts";

test("property detail links carry the tour filter and other supported browse filters", () => {
  const filters = new URLSearchParams("location=Iloilo+City&beds=2&tour=1&other=ignored");
  const detail = propertyDetailsHref("id", filters);
  assert.equal(detail, "/buyer/properties/id?location=Iloilo+City&beds=2&tour=1");
  assert.equal(propertyBrowseHref(new URL(detail, "https://example.test").searchParams), "/buyer/properties?location=Iloilo+City&beds=2&tour=1");
});

test("direct listings and unvalidated return URLs use the plain browse route", () => {
  assert.equal(propertyBrowseHref(new URLSearchParams("tour=0&return=https%3A%2F%2Fexample.com")), "/buyer/properties");
  assert.equal(propertyDetailsHref("id", new URLSearchParams()), "/buyer/properties/id");
});
