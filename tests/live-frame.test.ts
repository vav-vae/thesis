import test from "node:test";
import assert from "node:assert/strict";
import { frameWarning, liveFrameSize } from "../src/lib/live-frame.ts";

function patch(value: number, edge = false): ImageData {
  const data = new Uint8ClampedArray(96 * 96 * 4);
  for (let i = 0; i < 96 * 96; i++) {
    data.fill(edge && i % 96 > 48 ? 200 : value, i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  return { data, width: 96, height: 96, colorSpace: "srgb" } as ImageData;
}

test("live frames use the upload size without upscaling or stretching", () => {
  assert.deepEqual(liveFrameSize(1920, 1440, false), { width: 1600, height: 1200 });
  assert.deepEqual(liveFrameSize(1080, 1920, true), { width: 1600, height: 900 });
  assert.deepEqual(liveFrameSize(1280, 720, false), { width: 1280, height: 720 });
});

test("review low detail walls and poor exposure without blocking plain poles or partial textures", () => {
  assert.match(frameWarning([patch(10)], true), /dark/);
  assert.match(frameWarning([patch(250)], false), /bright/);
  assert.match(frameWarning([patch(110)], false), /sharp/);
  assert.equal(frameWarning([patch(110)], true), "");
  assert.equal(frameWarning([patch(110), patch(60, true)], false), "");
});
