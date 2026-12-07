import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const helpers = require("../static/feedback_pill/feedback-pill.js");

test("normalizeSelectionRect handles reverse drags and clamps to viewport", () => {
  const forward = helpers.normalizeSelectionRect(20, 40, 220, 190, 1280, 720);
  assert.deepEqual(forward, { x: 20, y: 40, width: 200, height: 150 });

  const reverse = helpers.normalizeSelectionRect(300, 250, -30, 10, 1280, 720);
  assert.deepEqual(reverse, { x: 0, y: 10, width: 300, height: 240 });

  const clamped = helpers.normalizeSelectionRect(1200, 700, 1500, 900, 1280, 720);
  assert.deepEqual(clamped, { x: 1200, y: 700, width: 80, height: 20 });
});

test("computeCropBox scales by device pixel ratio and caps oversized output", () => {
  const retinaArea = helpers.computeCropBox(
    2880,
    1800,
    1440,
    900,
    { x: 100, y: 50, width: 400, height: 300 }
  );
  assert.deepEqual(retinaArea, {
    sx: 200,
    sy: 100,
    sw: 800,
    sh: 600,
    dw: 800,
    dh: 600,
  });

  const fullOversized = helpers.computeCropBox(3840, 2160, 1920, 1080, null);
  assert.equal(fullOversized.dw, 1920);
  assert.equal(fullOversized.dh, 1080);
});

test("matchesShortcut detects modifier + key combos cleanly", () => {
  assert.equal(
    helpers.matchesShortcut(
      { key: "F", code: "KeyF", altKey: true, shiftKey: true, ctrlKey: false, metaKey: false },
      "Alt+Shift+F"
    ),
    true
  );
  // macOS Option+Shift+F produces a special character as event.key, so event.code matters!
  assert.equal(
    helpers.matchesShortcut(
      { key: "Ï", code: "KeyF", altKey: true, shiftKey: true, ctrlKey: false, metaKey: false },
      "Alt+Shift+F"
    ),
    true
  );
  assert.equal(
    helpers.matchesShortcut(
      { key: "f", code: "KeyF", altKey: false, shiftKey: false, ctrlKey: false, metaKey: false },
      "Alt+Shift+F"
    ),
    false
  );
});

test("getCookie and formatBytes handle edge cases", () => {
  assert.equal(helpers.getCookie("csrftoken", "a=1; csrftoken=abc%3D123; b=2"), "abc=123");
  assert.equal(helpers.getCookie("missing", "a=1"), "");
  assert.equal(helpers.formatBytes(512), "512 B");
  assert.equal(helpers.formatBytes(45 * 1024), "45 KB");
  assert.equal(helpers.formatBytes(2.5 * 1024 * 1024), "2.5 MB");
});
