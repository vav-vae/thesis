import test from "node:test";
import { adminHref, adminSection } from "../src/lib/admin-navigation.ts";
import assert from "node:assert/strict";
import { afterLogin, isPublicBuyerListing, loginFor, logoDestination, navigationRole } from "../src/lib/role-access.ts";

test("logo clicks before hydration wait for account resolution instead of going to the guest page", () => {
  assert.equal(logoDestination(undefined), "/home");
  assert.equal(logoDestination(null), "/");
});

for (const role of ["buyer", "broker", "admin"] as const) {
  test(role + " navigation follows the active profile without waiting for listings", () => {
    assert.equal(logoDestination(navigationRole({ role })), "/" + role);
    assert.equal(afterLogin(role, ""), "/" + role);
    assert.equal(navigationRole({ role, accountStatus: "inactive" }), null);
  });
}

test("only the catalog and listing details are public buyer routes", () => {
  for (const path of ["/buyer/properties", "/buyer/properties/", "/buyer/properties/123"]) assert.ok(isPublicBuyerListing(path));
  for (const path of ["/buyer", "/buyer/profile", "/buyer/properties/123/edit", "/buyer/properties-other"]) assert.ok(!isPublicBuyerListing(path));
});

test("role-scoped sign-in preserves filters, deep links and fragments", () => {
  for (const target of ["/buyer/negotiations?chat=123#last", "/buyer/properties?location=La+Paz&q=a%26b", "/broker/properties/123/edit?tab=1", "/admin"]) {
    assert.equal(afterLogin(target.split("/")[1], new URL(loginFor(target), "https://libot.software").search), target);
  }
});

test("invalid, external and other-role returns are never followed", () => {
  for (const target of ["https://other.test", "//other.test", "/buyer/../admin", "/buyer/%2e%2e/admin", "/buyer/\\other", "/broker/settings", "/buyer//profile", "/buyer2", "/login"]) {
    assert.equal(afterLogin("buyer", "?returnTo=" + encodeURIComponent(target)), "/buyer");
  }
  assert.equal(navigationRole({ role: "unknown" }), null);
  assert.equal(afterLogin(undefined, "?study=1"), "/login?reason=account-unavailable");
});

test("survey invitations take precedence only for buyers", () => {
  assert.equal(afterLogin("buyer", "?study=1&returnTo=/buyer/settings"), "/survey");
  for (const role of ["broker", "admin"]) assert.equal(afterLogin(role, "?study=1"), "/" + role);
});

test("admin logo resets to dashboard and each section survives refresh and sign-in", () => {
  assert.equal(adminHref("dashboard"), "/admin");
  assert.equal(adminSection(null), "dashboard");
  assert.equal(adminSection("unknown"), "dashboard");
  for (const section of ["buyers", "brokers", "verification", "properties", "reports", "tourLogs", "profile"] as const) {
    const href = adminHref(section);
    const destination = afterLogin("admin", new URL(loginFor(href), "https://libot.software").search);
    assert.equal(destination, href);
    assert.equal(adminSection(new URL(destination, "https://libot.software").searchParams.get("section")), section);
  }
});
