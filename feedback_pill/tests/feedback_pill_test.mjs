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

test("computeScaledSize preserves small images and caps oversized output", () => {
  assert.deepEqual(helpers.computeScaledSize(800, 600, 1920), {
    width: 800,
    height: 600,
  });

  assert.deepEqual(helpers.computeScaledSize(3840, 2160, 1920), {
    width: 1920,
    height: 1080,
  });
});

test("matchesShortcut detects modifier + key combos cleanly", () => {
  assert.equal(
    helpers.matchesShortcut(
      { key: "F", code: "KeyF", altKey: true, shiftKey: true, ctrlKey: false, metaKey: false },
      "Alt+Shift+F"
    ),
    true
  );
  // macOS Option+Shift+F produces a special character as event.key, so event.code matters.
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

test("recordAndCheckRageClick detects 4 rapid clicks in a tight radius and ignores spread/slow clicks", () => {
  let history = [];
  for (let i = 0; i < 3; i += 1) {
    const res = helpers.recordAndCheckRageClick(history, { x: 100 + i * 5, y: 200, t: 1000 + i * 200 });
    assert.equal(res.triggered, false);
    history = res.history;
  }
  const fourth = helpers.recordAndCheckRageClick(history, { x: 112, y: 205, t: 1650 });
  assert.equal(fourth.triggered, true);

  // Clicks spread far apart should not trigger rage click.
  let spread = [];
  for (let i = 0; i < 4; i += 1) {
    const res = helpers.recordAndCheckRageClick(spread, { x: 50 + i * 120, y: 100, t: 5000 + i * 100 });
    assert.equal(res.triggered, false);
    spread = res.history;
  }

  // Clicks outside the time window should expire.
  let slow = [];
  for (let i = 0; i < 4; i += 1) {
    const res = helpers.recordAndCheckRageClick(slow, { x: 100, y: 100, t: 1000 + i * 600 });
    assert.equal(res.triggered, false);
    slow = res.history;
  }
});

test("canShowNudge enforces grace period, session cap, cooldown, typing, and open-state guardrails", () => {
  const base = {
    now: 20000,
    pageLoadedAt: 0,
    graceMs: 12000,
    sessionShown: false,
    cooldownUntil: 0,
    isTyping: false,
    isOpen: false,
    isOverlayOpen: false,
    force: false,
  };
  assert.equal(helpers.canShowNudge(base), true);
  assert.equal(helpers.canShowNudge({ ...base, now: 5000 }), false);
  assert.equal(helpers.canShowNudge({ ...base, sessionShown: true }), false);
  assert.equal(helpers.canShowNudge({ ...base, cooldownUntil: 30000 }), false);
  assert.equal(helpers.canShowNudge({ ...base, cooldownUntil: 15000 }), true);
  assert.equal(helpers.canShowNudge({ ...base, isTyping: true }), false);
  assert.equal(helpers.canShowNudge({ ...base, isOpen: true }), false);
  assert.equal(helpers.canShowNudge({ ...base, isOverlayOpen: true }), false);
  // force bypasses cooldown/grace, but never opens on top of open panel/overlay.
  assert.equal(helpers.canShowNudge({ ...base, now: 100, cooldownUntil: 99999, force: true }), true);
  assert.equal(helpers.canShowNudge({ ...base, isOpen: true, force: true }), false);
});

test("classifyJsErrorName returns only allowlisted error types", () => {
  assert.equal(helpers.classifyJsErrorName(new TypeError("Phone 612345678 invalid")), "TypeError");
  assert.equal(helpers.classifyJsErrorName("RangeError: bad index"), "RangeError");
  assert.equal(helpers.classifyJsErrorName("CustomSecretError: /reset/abc"), "RuntimeError");
  assert.equal(helpers.classifyJsErrorName("secret string", "UnhandledRejection"), "UnhandledRejection");
});

test("sanitizeErrorSnippet redacts URLs, emails, long tokens, and never splits emojis", () => {
  assert.equal(
    helpers.sanitizeErrorSnippet(
      "Failed fetching https://app.example.com/reset/SECRET-TOKEN-1234567890?a=1 for alice@example.com with tok_abcdefghijklmnopqrstuvwxyz123456"
    ),
    "Failed fetching [url] for [email] with [redacted]"
  );
  const withEmoji = `${"a ".repeat(23)}🚀 trailing context`;
  const clipped = helpers.sanitizeErrorSnippet(withEmoji, 50);
  assert.equal(Array.from(clipped).length, 50);
  assert.equal(clipped.endsWith("..."), true);
  // Ensure no lone UTF-16 surrogates exist.
  assert.equal(/[\uD800-\uDFFF]/.test(clipped.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")), false);
});

test("mergeMetadataWithinLimit preserves host metadata when adding nudge data would exceed 4000 chars", () => {
  const small = helpers.mergeMetadataWithinLimit(
    { plan: "pro" },
    { nudge_trigger: "htmx_error", nudge_error: "HTTP 500" },
    4000
  );
  assert.deepEqual(small, { plan: "pro", nudge_trigger: "htmx_error", nudge_error: "HTTP 500" });

  const nearLimit = { payload: "a".repeat(3940) };
  const trimmed = helpers.mergeMetadataWithinLimit(
    nearLimit,
    { nudge_trigger: "js_error", nudge_error: "b".repeat(100) },
    4000
  );
  assert.equal(trimmed.payload, nearLimit.payload);
  assert.equal(trimmed.nudge_trigger, "js_error");
  assert.equal("nudge_error" in trimmed, false);
  assert.ok(JSON.stringify(trimmed).length <= 4000);

  const atLimit = { payload: "a".repeat(3980) };
  const preserved = helpers.mergeMetadataWithinLimit(
    atLimit,
    { nudge_trigger: "js_error", nudge_error: "HTTP 500" },
    4000
  );
  assert.deepEqual(preserved, atLimit);
});
