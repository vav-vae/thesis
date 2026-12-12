import assert from "node:assert/strict";
import { test } from "node:test";
import { panoramaImageHref } from "../src/lib/panorama-image-link.ts";

test("allows same-origin panorama paths and valid remote images", () => {
  assert.equal(panoramaImageHref("/survey/living-room.jpg"), "/survey/living-room.jpg");
  assert.equal(panoramaImageHref("https://example.com/outputs/room.jpg?size=full"), "https://example.com/outputs/room.jpg?size=full");
  assert.equal(panoramaImageHref("http://127.0.0.1:8000/outputs/room.jpg"), "http://127.0.0.1:8000/outputs/room.jpg");
});

test("does not expose links to unsafe schemes or URLs with credentials", () => {
  for (const input of ["javascript:alert(1)", "data:text/html,example", "//example.com/a", "/\\example.com/a", "https://user:secret@example.com", "http://example.com/room.jpg"]) {
    assert.equal(panoramaImageHref(input), undefined);
  }
});
