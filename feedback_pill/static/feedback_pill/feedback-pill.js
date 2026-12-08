(function () {
  "use strict";

  const MIN_SELECTION_PX = 12;
  const MAX_OUTPUT_DIMENSION = 1920;
  const PNG_SIZE_THRESHOLD = 1800 * 1024;
  const RAGE_CLICK_COUNT = 4;
  const RAGE_CLICK_WINDOW_MS = 1200;
  const RAGE_CLICK_RADIUS_PX = 40;
  const INTERACTION_ERROR_WINDOW_MS = 5000;
  const AVOID_GAP_PX = 12;
  const AVOID_TALL_THRESHOLD_PX = 110;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const SESSION_NUDGE_KEY = "fpill_nudge_session";
  const COOLDOWN_NUDGE_KEY = "fpill_nudge_cooldown_until";
  const TURNSTILE_SCRIPT_URL =
    "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

  function normalizeSelectionRect(startX, startY, endX, endY, maxWidth, maxHeight) {
    const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
    const x1 = clamp(Math.round(startX), 0, maxWidth);
    const y1 = clamp(Math.round(startY), 0, maxHeight);
    const x2 = clamp(Math.round(endX), 0, maxWidth);
    const y2 = clamp(Math.round(endY), 0, maxHeight);
    const x = Math.min(x1, x2);
    const y = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);
    return { x, y, width, height };
  }

  function computeScaledSize(width, height, maxDimension) {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    const limit = maxDimension || MAX_OUTPUT_DIMENSION;
    const largest = Math.max(safeW, safeH);
    const scale = largest > limit ? limit / largest : 1;
    return {
      width: Math.max(1, Math.round(safeW * scale)),
      height: Math.max(1, Math.round(safeH * scale)),
    };
  }

  function matchesShortcut(event, shortcut) {
    if (!shortcut || typeof shortcut !== "string") return false;
    const parts = shortcut
      .toLowerCase()
      .split("+")
      .map((part) => part.trim())
      .filter(Boolean);
    if (!parts.length) return false;

    const key = parts[parts.length - 1];
    const mods = new Set(parts.slice(0, -1));
    const wantAlt = mods.has("alt");
    const wantShift = mods.has("shift");
    const wantCtrl = mods.has("ctrl") || mods.has("control");
    const wantMeta = mods.has("meta") || mods.has("cmd");

    const eventKey = (event.key || "").toLowerCase();
    const eventCode = (event.code || "").toLowerCase();
    const keyMatches = eventKey === key || eventCode === `key${key}`;

    return (
      keyMatches &&
      Boolean(event.altKey) === wantAlt &&
      Boolean(event.shiftKey) === wantShift &&
      Boolean(event.ctrlKey) === wantCtrl &&
      Boolean(event.metaKey) === wantMeta
    );
  }

  function getCookie(name, cookieString) {
    const raw = typeof cookieString === "string" ? cookieString : document.cookie || "";
    const parts = raw.split(";");
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i].trim();
      if (part.startsWith(`${name}=`)) {
        return decodeURIComponent(part.slice(name.length + 1));
      }
    }
    return "";
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function isEditableOutsideRoot(target, root) {
    if (!target || (root && root.contains(target))) return false;
    const tag = (target.tagName || "").toUpperCase();
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      Boolean(target.isContentEditable)
    );
  }

  function recordAndCheckRageClick(history, click, opts) {
    const windowMs = (opts && opts.windowMs) || RAGE_CLICK_WINDOW_MS;
    const radiusPx = (opts && opts.radiusPx) || RAGE_CLICK_RADIUS_PX;
    const threshold = (opts && opts.count) || RAGE_CLICK_COUNT;
    const cutoff = click.t - windowMs;
    const recent = (Array.isArray(history) ? history : []).filter((item) => item.t >= cutoff);
    recent.push({ x: click.x, y: click.y, t: click.t });
    const radiusSq = radiusPx * radiusPx;
    let nearby = 0;
    for (let i = 0; i < recent.length; i += 1) {
      const dx = recent[i].x - click.x;
      const dy = recent[i].y - click.y;
      if (dx * dx + dy * dy <= radiusSq) {
        nearby += 1;
      }
    }
    return {
      triggered: nearby >= threshold,
      history: recent,
    };
  }

  function canShowNudge(state) {
    if (!state) return false;
    if (state.isOpen || state.isOverlayOpen || state.isDucked) return false;
    if (state.force) return true;
    if (state.isTyping) return false;
    const graceMs = typeof state.graceMs === "number" ? state.graceMs : 12000;
    if (state.now - state.pageLoadedAt < graceMs) return false;
    if (state.sessionShown) return false;
    if (state.cooldownUntil && state.now < state.cooldownUntil) return false;
    return true;
  }

  const ALLOWED_JS_ERROR_NAMES = new Set([
    "Error",
    "TypeError",
    "ReferenceError",
    "RangeError",
    "SyntaxError",
    "URIError",
    "EvalError",
    "AggregateError",
    "DOMException",
    "AbortError",
    "NetworkError",
    "TimeoutError",
    "SecurityError",
    "QuotaExceededError",
    "NotAllowedError",
    "NotFoundError",
  ]);

  function classifyJsErrorName(errOrEvent, fallbackName) {
    const fallback = fallbackName || "RuntimeError";
    if (!errOrEvent) return fallback;
    const rawName =
      typeof errOrEvent === "object" && errOrEvent.name
        ? String(errOrEvent.name)
        : typeof errOrEvent === "string"
          ? errOrEvent.split(":")[0].trim()
          : "";
    return ALLOWED_JS_ERROR_NAMES.has(rawName) ? rawName : fallback;
  }

  function sanitizeErrorSnippet(raw, maxLen) {
    const limit = maxLen || 120;
    if (!raw) return "";
    const text = String(raw)
      .replace(/https?:\/\/[^\s)]+/gi, "[url]")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[redacted]")
      .replace(/\s+/g, " ")
      .trim();
    const chars = Array.from(text);
    if (chars.length <= limit) return text;
    return `${chars.slice(0, Math.max(1, limit - 3)).join("")}...`;
  }

  function mergeMetadataWithinLimit(baseMeta, nudgeMeta, maxChars) {
    const limit = maxChars || 4000;
    const base = baseMeta && typeof baseMeta === "object" ? Object.assign({}, baseMeta) : {};
    const extra = nudgeMeta && typeof nudgeMeta === "object" ? nudgeMeta : null;
    if (!extra || !Object.keys(extra).length) {
      return base;
    }
    const merged = Object.assign({}, base, extra);
    if (JSON.stringify(merged).length <= limit) {
      return merged;
    }
    // Preserve host context_data first: drop verbose error snippet before dropping trigger.
    if (Object.prototype.hasOwnProperty.call(merged, "nudge_error")) {
      delete merged.nudge_error;
      if (JSON.stringify(merged).length <= limit) {
        return merged;
      }
    }
    return base;
  }

  function resolveBottomAvoidance(obstacles, opts) {
    const o = opts || {};
    const vw = o.viewportWidth || 0;
    const vh = o.viewportHeight || 0;
    if (!vw || !vh || !Array.isArray(obstacles) || !obstacles.length) {
      return { action: "default", bottomPx: null };
    }

    const pillSide = o.pillSide === "left" ? "left" : "right";
    const sideOffset =
      typeof o.pillSideOffset === "number" ? o.pillSideOffset : vw <= 600 ? 14 : 20;
    const baseBottom =
      typeof o.pillBaseBottom === "number" ? o.pillBaseBottom : vw <= 600 ? 14 : 20;
    const pillWidth = Math.max(80, typeof o.pillWidth === "number" ? o.pillWidth : 110);
    const gap = typeof o.gap === "number" ? o.gap : AVOID_GAP_PX;
    const tallThreshold =
      typeof o.tallThreshold === "number" ? o.tallThreshold : AVOID_TALL_THRESHOLD_PX;
    const isOpen = Boolean(o.isOpen);

    const zoneLeft = pillSide === "left" ? sideOffset : vw - sideOffset - pillWidth;
    const zoneRight = pillSide === "left" ? sideOffset + pillWidth : vw - sideOffset;
    const bottomBandTop = vh - baseBottom - 56;

    let shouldHide = false;
    let maxOccupied = 0;
    let forceLift = false;

    for (let i = 0; i < obstacles.length; i += 1) {
      const item = obstacles[i];
      if (!item) continue;
      const mode = String(item.mode || "auto").toLowerCase();
      if (mode === "ignore") continue;

      const width = item.right - item.left;
      const height = item.bottom - item.top;
      if (width < 20 || height < 16) continue;

      const inBottomBand =
        item.bottom > bottomBandTop && item.top < vh - 4 && item.bottom <= vh + 20;
      const overlapsX = item.right > zoneLeft && item.left < zoneRight;
      if (!inBottomBand || !overlapsX) continue;

      const occupied = Math.round(vh - Math.max(0, item.top));
      // Ignore full-screen backdrops/overlays unless explicitly opted in via data-fpill-avoid.
      if (mode === "auto" && item.top <= 10 && occupied >= vh * 0.9) continue;

      if (mode === "hide") {
        shouldHide = true;
      }
      if (occupied > maxOccupied) {
        maxOccupied = occupied;
        forceLift = mode === "lift";
      } else if (occupied === maxOccupied && mode === "lift") {
        forceLift = true;
      }
    }

    if (!maxOccupied && !shouldHide) {
      return { action: "default", bottomPx: null };
    }
    if (shouldHide && !isOpen) {
      return { action: "duck", bottomPx: null };
    }
    if (maxOccupied > tallThreshold && !forceLift && !isOpen) {
      return { action: "duck", bottomPx: null };
    }
    const maxAllowed = Math.max(baseBottom, Math.round(vh - 64));
    const targetBottom = Math.min(maxOccupied + gap, maxAllowed);
    if (targetBottom <= baseBottom) {
      return { action: "default", bottomPx: null };
    }
    return { action: "lift", bottomPx: targetBottom };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      MIN_SELECTION_PX,
      MAX_OUTPUT_DIMENSION,
      RAGE_CLICK_COUNT,
      RAGE_CLICK_WINDOW_MS,
      RAGE_CLICK_RADIUS_PX,
      AVOID_GAP_PX,
      AVOID_TALL_THRESHOLD_PX,
      normalizeSelectionRect,
      computeScaledSize,
      matchesShortcut,
      getCookie,
      formatBytes,
      recordAndCheckRageClick,
      canShowNudge,
      classifyJsErrorName,
      sanitizeErrorSnippet,
      mergeMetadataWithinLimit,
      resolveBottomAvoidance,
    };
  }

  if (typeof document === "undefined" || typeof window === "undefined") {
    return;
  }

  const loadedScripts = new Map();

  function loadScriptOnce(src) {
    if (loadedScripts.has(src)) {
      return loadedScripts.get(src);
    }
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing && existing.dataset.fpillLoaded === "true") {
      const resolved = Promise.resolve();
      loadedScripts.set(src, resolved);
      return resolved;
    }

    const promise = new Promise((resolve, reject) => {
      const script = existing || document.createElement("script");
      script.async = true;
      script.defer = true;
      const created = !existing;
      if (created) {
        script.src = src;
        document.head.appendChild(script);
      }
      script.addEventListener(
        "load",
        () => {
          script.dataset.fpillLoaded = "true";
          resolve();
        },
        { once: true }
      );
      script.addEventListener(
        "error",
        () => {
          loadedScripts.delete(src);
          if (created && script.parentNode) {
            script.parentNode.removeChild(script);
          }
          reject(new Error(`Failed to load ${src}`));
        },
        { once: true }
      );
    });
    loadedScripts.set(src, promise);
    return promise;
  }

  function waitNextFrames() {
    return new Promise((resolve) => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(resolve);
      });
    });
  }

  function resolvePageBackground() {
    const bodyBg = window.getComputedStyle(document.body).backgroundColor;
    if (bodyBg && bodyBg !== "rgba(0, 0, 0, 0)" && bodyBg !== "transparent") {
      return bodyBg;
    }
    const htmlBg = window.getComputedStyle(document.documentElement).backgroundColor;
    if (htmlBg && htmlBg !== "rgba(0, 0, 0, 0)" && htmlBg !== "transparent") {
      return htmlBg;
    }
    return "#ffffff";
  }

  function canvasToBlob(canvas, mimeType, quality) {
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    });
  }

  function initWidget() {
    const root = document.querySelector("[data-fpill-root]");
    const configEl = document.getElementById("fpill-config");
    if (!root || !configEl || root.dataset.fpillInitialized === "true") {
      return;
    }
    root.dataset.fpillInitialized = "true";

    let config;
    try {
      config = JSON.parse(configEl.textContent || "{}");
    } catch (_err) {
      return;
    }
    const i18n = config.i18n || {};

    const triggerBtn = root.querySelector("[data-fpill-trigger]");
    const nudgeLiveEl = root.querySelector("[data-fpill-nudge-live]");
    const nudgeBox = root.querySelector("[data-fpill-nudge-box]");
    const nudgeActionBtn = root.querySelector("[data-fpill-nudge-action]");
    const nudgeTextEl = root.querySelector("[data-fpill-nudge-text]");
    const nudgeDismissBtn = root.querySelector("[data-fpill-nudge-dismiss]");
    const panel = root.querySelector("[data-fpill-panel]");
    const closeBtn = root.querySelector("[data-fpill-close]");
    const formView = root.querySelector("[data-fpill-form-view]");
    const successView = root.querySelector("[data-fpill-success-view]");
    const successTitle = root.querySelector("[data-fpill-success-title]");
    const form = root.querySelector("[data-fpill-form]");
    const categoryInput = root.querySelector("[data-fpill-category-input]");
    const categoryBtns = Array.from(root.querySelectorAll("[data-fpill-category-btn]"));
    const messageInput = root.querySelector("[data-fpill-message]");
    const emailInput = root.querySelector("[data-fpill-email]");
    const captureAreaBtn = root.querySelector("[data-fpill-capture-area]");
    const captureFullBtn = root.querySelector("[data-fpill-capture-full]");
    const uploadTriggerBtn = root.querySelector("[data-fpill-upload-trigger]");
    const fileInput = root.querySelector("[data-fpill-file-input]");
    const previewBox = root.querySelector("[data-fpill-preview]");
    const previewImg = root.querySelector("[data-fpill-preview-img]");
    const previewLabel = root.querySelector("[data-fpill-preview-label]");
    const removeScreenshotBtn = root.querySelector("[data-fpill-remove-screenshot]");
    const turnstileContainer = root.querySelector("[data-fpill-turnstile]");
    const statusEl = root.querySelector("[data-fpill-status]");
    const errorEl = root.querySelector("[data-fpill-error]");
    const submitBtn = root.querySelector("[data-fpill-submit]");
    const sendAnotherBtn = root.querySelector("[data-fpill-send-another]");
    const doneBtn = root.querySelector("[data-fpill-done]");

    const overlay = root.querySelector("[data-fpill-overlay]");
    const overlayBar = root.querySelector("[data-fpill-overlay-bar]");
    const overlayFullBtn = root.querySelector("[data-fpill-overlay-full]");
    const overlayCancelBtn = root.querySelector("[data-fpill-overlay-cancel]");
    const selectionBox = root.querySelector("[data-fpill-selection]");
    const selectionSize = root.querySelector("[data-fpill-selection-size]");

    let isOpen = false;
    let isCapturing = false;
    let isSubmitting = false;
    let captureGen = 0;

    let screenshotBlob = null;
    let screenshotFilename = "screenshot.png";
    let screenshotCaptureMode = "";
    let screenshotObjectUrl = "";

    let turnstileWidgetId = null;
    let turnstileToken = "";
    let dragState = null;

    const pageLoadedAt = Date.now();
    const nudgeCfg = config.nudge || {};
    const enabledTriggers = new Set(
      Array.isArray(nudgeCfg.triggers) ? nudgeCfg.triggers : []
    );
    const cooldownDays =
      typeof nudgeCfg.cooldownDays === "number" ? nudgeCfg.cooldownDays : 7;
    const graceMs = typeof nudgeCfg.graceMs === "number" ? nudgeCfg.graceMs : 12000;
    const autoHideMs =
      typeof nudgeCfg.autoHideMs === "number" ? nudgeCfg.autoHideMs : 9000;

    let memorySessionShown = false;
    let memoryCooldownUntil = 0;
    let activeNudge = null;
    let pendingNudgeMeta = null;
    let nudgeHideTimer = null;
    let pageNudgeTimer = null;
    let clickHistory = [];
    let lastInteractionAt = 0;

    function safeStorageGet(storeName, key) {
      try {
        const store = window[storeName];
        return store ? store.getItem(key) : null;
      } catch (_err) {
        return null;
      }
    }

    function safeStorageSet(storeName, key, value) {
      try {
        const store = window[storeName];
        if (store) {
          store.setItem(key, value);
        }
      } catch (_err) {
        // Ignore storage errors in restricted browsing modes.
      }
    }

    function isSessionNudgeShown() {
      return memorySessionShown || safeStorageGet("sessionStorage", SESSION_NUDGE_KEY) === "1";
    }

    function getCooldownUntil() {
      const stored = parseInt(safeStorageGet("localStorage", COOLDOWN_NUDGE_KEY) || "0", 10);
      return Math.max(memoryCooldownUntil, Number.isFinite(stored) ? stored : 0);
    }

    function markNudgeCooldown() {
      if (cooldownDays <= 0) return;
      const until = Date.now() + cooldownDays * DAY_MS;
      memoryCooldownUntil = Math.max(memoryCooldownUntil, until);
      safeStorageSet("localStorage", COOLDOWN_NUDGE_KEY, String(until));
    }

    function clearNudgeTimer() {
      if (nudgeHideTimer !== null) {
        window.clearTimeout(nudgeHideTimer);
        nudgeHideTimer = null;
      }
    }

    function hideNudge() {
      clearNudgeTimer();
      activeNudge = null;
      if (nudgeBox) {
        nudgeBox.hidden = true;
      }
      if (nudgeLiveEl) {
        nudgeLiveEl.textContent = "";
      }
    }

    function scheduleNudgeAutoHide(delayMs) {
      clearNudgeTimer();
      if (!nudgeBox || nudgeBox.hidden || delayMs <= 0) return;
      nudgeHideTimer = window.setTimeout(() => {
        hideNudge();
      }, delayMs);
    }

    function showNudge(message, opts) {
      if (!nudgeBox || !nudgeTextEl) return false;
      const options = opts || {};
      const text = String(message || "").trim();
      if (!text) return false;

      const allowed = canShowNudge({
        now: Date.now(),
        pageLoadedAt,
        graceMs,
        sessionShown: isSessionNudgeShown(),
        cooldownUntil: getCooldownUntil(),
        isTyping: isEditableOutsideRoot(document.activeElement, root),
        isOpen,
        isOverlayOpen: !overlay.hidden,
        isDucked: root.classList.contains("fpill-root--ducked"),
        force: Boolean(options.force),
      });
      if (!allowed) return false;

      if (!options.force) {
        memorySessionShown = true;
        safeStorageSet("sessionStorage", SESSION_NUDGE_KEY, "1");
      }

      const meta = {};
      if (options.trigger) {
        meta.nudge_trigger = String(options.trigger);
      }
      if (options.error) {
        const cleanErr = sanitizeErrorSnippet(options.error);
        if (cleanErr) {
          meta.nudge_error = cleanErr;
        }
      }
      if (options.metadata && typeof options.metadata === "object") {
        Object.assign(meta, options.metadata);
      }

      const effectiveAutoHide =
        typeof options.autoHideMs === "number" ? options.autoHideMs : autoHideMs;
      activeNudge = {
        trigger: options.trigger ? String(options.trigger) : "",
        category: options.category ? String(options.category) : "",
        metadata: Object.keys(meta).length ? meta : null,
        autoHideMs: effectiveAutoHide,
      };
      nudgeTextEl.textContent = text;
      nudgeBox.hidden = false;
      if (nudgeLiveEl) {
        nudgeLiveEl.textContent = text;
      }
      scheduleNudgeAutoHide(effectiveAutoHide);
      return true;
    }

    function syncControlState() {
      const busy = isCapturing || isSubmitting;
      captureAreaBtn.disabled = busy;
      captureFullBtn.disabled = busy;
      uploadTriggerBtn.disabled = busy;
      submitBtn.disabled = busy;
      if (removeScreenshotBtn) {
        removeScreenshotBtn.disabled = busy;
      }
    }

    function setError(text) {
      if (!text) {
        errorEl.hidden = true;
        errorEl.textContent = "";
      } else {
        errorEl.textContent = text;
        errorEl.hidden = false;
      }
    }

    function setStatus(text) {
      if (!text) {
        statusEl.hidden = true;
        statusEl.textContent = "";
      } else {
        statusEl.textContent = text;
        statusEl.hidden = false;
      }
    }

    function resetTurnstile() {
      if (turnstileWidgetId !== null && window.turnstile) {
        try {
          window.turnstile.reset(turnstileWidgetId);
        } catch (_err) {
          // Ignore reset errors if widget was unmounted.
        }
      }
      turnstileToken = "";
    }

    function clearScreenshot() {
      screenshotBlob = null;
      screenshotFilename = "screenshot.png";
      screenshotCaptureMode = "";
      if (screenshotObjectUrl) {
        URL.revokeObjectURL(screenshotObjectUrl);
        screenshotObjectUrl = "";
      }
      previewImg.removeAttribute("src");
      previewLabel.textContent = "";
      previewBox.hidden = true;
      if (fileInput) {
        fileInput.value = "";
      }
    }

    function setScreenshot(blob, filename, labelText, mode) {
      if (config.maxScreenshotBytes && blob.size > config.maxScreenshotBytes) {
        setError(i18n.fileTooLarge || "Image is too large.");
        return false;
      }
      clearScreenshot();
      screenshotBlob = blob;
      screenshotFilename = filename || "screenshot.png";
      screenshotCaptureMode = mode || "upload";
      screenshotObjectUrl = URL.createObjectURL(blob);
      previewImg.src = screenshotObjectUrl;
      previewLabel.textContent = `${labelText} (${formatBytes(blob.size)})`;
      previewBox.hidden = false;
      setError("");
      return true;
    }

    function showFormView() {
      formView.hidden = false;
      successView.hidden = true;
    }

    function showSuccessView() {
      formView.hidden = true;
      successView.hidden = false;
      if (successTitle) {
        window.setTimeout(() => successTitle.focus(), 20);
      }
    }

    function resetFormState() {
      messageInput.value = "";
      pendingNudgeMeta = null;
      clearScreenshot();
      setError("");
      setStatus("");
      showFormView();
      resetTurnstile();
    }

    function ensureTurnstileReady() {
      if (!config.turnstileRequired || !turnstileContainer || !config.turnstileSiteKey) {
        return;
      }
      if (turnstileWidgetId !== null) {
        return;
      }

      const mountWidget = () => {
        if (!window.turnstile || typeof window.turnstile.render !== "function") {
          setError(i18n.turnstileUnavailable || "Could not load security check.");
          return;
        }
        if (turnstileWidgetId !== null) return;
        turnstileContainer.innerHTML = "";
        turnstileWidgetId = window.turnstile.render(turnstileContainer, {
          sitekey: config.turnstileSiteKey,
          action: config.turnstileAction || "feedback_pill",
          callback: (token) => {
            turnstileToken = token || "";
            setError("");
          },
          "expired-callback": () => {
            turnstileToken = "";
            setError(i18n.turnstileExpired || "Security check expired.");
          },
          "error-callback": () => {
            turnstileToken = "";
            setError(i18n.turnstileFailed || "Security check failed.");
          },
        });
      };

      if (window.turnstile && typeof window.turnstile.render === "function") {
        mountWidget();
        return;
      }

      loadScriptOnce(TURNSTILE_SCRIPT_URL)
        .then(() => {
          let attempts = 0;
          const poll = () => {
            if (window.turnstile && typeof window.turnstile.render === "function") {
              mountWidget();
            } else if (attempts < 25) {
              attempts += 1;
              window.setTimeout(poll, 120);
            } else {
              setError(i18n.turnstileUnavailable || "Could not load security check.");
            }
          };
          poll();
        })
        .catch(() => {
          setError(i18n.turnstileUnavailable || "Could not load security check.");
        });
    }

    function openPanel(opts) {
      hideNudge();
      if (opts && opts.category) {
        selectCategory(opts.category);
      }
      if (opts && Object.prototype.hasOwnProperty.call(opts, "metadata")) {
        pendingNudgeMeta = opts.metadata || null;
      }
      isOpen = true;
      panel.hidden = false;
      triggerBtn.setAttribute("aria-expanded", "true");
      updateAvoidance();
      ensureTurnstileReady();
      if (!formView.hidden) {
        window.setTimeout(() => messageInput.focus(), 20);
      }
    }

    function closePanel(restoreFocus) {
      captureGen += 1;
      isOpen = false;
      pendingNudgeMeta = null;
      panel.hidden = true;
      triggerBtn.setAttribute("aria-expanded", "false");
      updateAvoidance();
      if (restoreFocus && !root.classList.contains("fpill-root--ducked")) {
        triggerBtn.focus();
      }
    }

    function cancelOverlay() {
      dragState = null;
      overlay.hidden = true;
      overlay.classList.remove("fpill-overlay--selecting");
      selectionBox.hidden = true;
      openPanel();
    }

    async function ensureScreenshotLib() {
      if (typeof window.html2canvas === "function") {
        return window.html2canvas;
      }
      if (!config.screenshotLibUrl) {
        throw new Error("Screenshot library URL is missing");
      }
      await loadScriptOnce(config.screenshotLibUrl);
      if (typeof window.html2canvas !== "function") {
        throw new Error("Screenshot library failed to initialize");
      }
      return window.html2canvas;
    }

    async function captureViewport(cropRect, modeLabel, captureMode) {
      if (isCapturing || isSubmitting) return;
      const myGen = ++captureGen;
      isCapturing = true;
      setError("");
      setStatus(i18n.capturing || "Capturing screenshot...");
      syncControlState();

      const prevDisplay = root.style.display;
      const taggedFixed = [];
      try {
        const html2canvas = await ensureScreenshotLib();
        if (myGen !== captureGen) return;

        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const scrollX = window.scrollX || window.pageXOffset || 0;
        const scrollY = window.scrollY || window.pageYOffset || 0;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const region = cropRect || { x: 0, y: 0, width: vw, height: vh };

        overlay.hidden = true;
        root.style.display = "none";
        await waitNextFrames();
        if (myGen !== captureGen) return;

        // html2canvas renders cloned documents at scroll (0, 0), so position:fixed
        // elements stay near the top of the document unless repositioned to the
        // scrolled viewport coordinates inside onclone.
        const fixedSnapshots = [];
        if ((scrollX !== 0 || scrollY !== 0) && document.body) {
          const allEls = document.body.querySelectorAll("*");
          let fixedIdx = 0;
          for (let i = 0; i < allEls.length; i += 1) {
            const el = allEls[i];
            if (root.contains(el) || el.hasAttribute("data-fpill-ignore")) continue;
            const cs = window.getComputedStyle(el);
            if (cs.position !== "fixed") continue;
            if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.01) {
              continue;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw) {
              continue;
            }
            const id = String(++fixedIdx);
            el.setAttribute("data-fpill-capture-fixed", id);
            taggedFixed.push(el);
            fixedSnapshots.push({
              id,
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            });
          }
        }

        const sourceCanvas = await html2canvas(document.documentElement, {
          x: scrollX + region.x,
          y: scrollY + region.y,
          width: region.width,
          height: region.height,
          scrollX: 0,
          scrollY: 0,
          windowWidth: vw,
          windowHeight: vh,
          scale: dpr,
          useCORS: true,
          logging: false,
          backgroundColor: resolvePageBackground(),
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.style.setProperty("scroll-behavior", "auto", "important");
            if (clonedDoc.body) {
              clonedDoc.body.style.setProperty("scroll-behavior", "auto", "important");
            }
            for (let i = 0; i < fixedSnapshots.length; i += 1) {
              const snap = fixedSnapshots[i];
              const clonedEl = clonedDoc.querySelector(
                `[data-fpill-capture-fixed="${snap.id}"]`
              );
              if (!clonedEl) continue;
              clonedEl.removeAttribute("data-fpill-capture-fixed");
              clonedEl.style.setProperty("position", "fixed", "important");
              clonedEl.style.setProperty("left", `${scrollX + snap.left}px`, "important");
              clonedEl.style.setProperty("top", `${scrollY + snap.top}px`, "important");
              clonedEl.style.setProperty("right", "auto", "important");
              clonedEl.style.setProperty("bottom", "auto", "important");
              clonedEl.style.setProperty("box-sizing", "border-box", "important");
              clonedEl.style.setProperty("width", `${snap.width}px`, "important");
              clonedEl.style.setProperty("height", `${snap.height}px`, "important");
              clonedEl.style.setProperty("margin", "0", "important");
              clonedEl.style.setProperty("transform", "none", "important");
            }
          },
          ignoreElements: (el) =>
            Boolean(
              el &&
                (el.hasAttribute?.("data-fpill-ignore") ||
                  el.classList?.contains("fpill-root"))
            ),
        });

        if (myGen !== captureGen) return;

        const scaled = computeScaledSize(
          sourceCanvas.width,
          sourceCanvas.height,
          MAX_OUTPUT_DIMENSION
        );

        let finalCanvas = sourceCanvas;
        if (scaled.width !== sourceCanvas.width || scaled.height !== sourceCanvas.height) {
          const resized = document.createElement("canvas");
          resized.width = scaled.width;
          resized.height = scaled.height;
          const ctx = resized.getContext("2d");
          ctx.drawImage(sourceCanvas, 0, 0, scaled.width, scaled.height);
          finalCanvas = resized;
        }

        let blob = await canvasToBlob(finalCanvas, "image/png");
        let ext = ".png";
        if (blob && blob.size > PNG_SIZE_THRESHOLD) {
          const jpegBlob = await canvasToBlob(finalCanvas, "image/jpeg", 0.86);
          if (jpegBlob && jpegBlob.size < blob.size) {
            blob = jpegBlob;
            ext = ".jpg";
          }
        }
        if (!blob) {
          throw new Error("Could not encode screenshot");
        }
        if (myGen !== captureGen) return;

        root.style.display = prevDisplay;
        openPanel();
        setScreenshot(
          blob,
          `feedback-capture${ext}`,
          `${modeLabel} ${finalCanvas.width}x${finalCanvas.height}`,
          captureMode
        );
      } catch (_err) {
        if (myGen !== captureGen) return;
        root.style.display = prevDisplay;
        openPanel();
        setError(
          i18n.captureFailed ||
            "Could not capture the page automatically. Paste or upload an image instead."
        );
      } finally {
        for (let i = 0; i < taggedFixed.length; i += 1) {
          taggedFixed[i].removeAttribute("data-fpill-capture-fixed");
        }
        root.style.display = prevDisplay;
        isCapturing = false;
        setStatus("");
        syncControlState();
      }
    }

    function startAreaSelection() {
      if (isCapturing || isSubmitting) return;
      setError("");
      panel.hidden = true;
      triggerBtn.setAttribute("aria-expanded", "false");
      overlay.hidden = false;
      overlay.classList.remove("fpill-overlay--selecting");
      selectionBox.hidden = true;
      ensureScreenshotLib().catch(() => {});
    }

    function updateSelectionVisual(rect) {
      selectionBox.hidden = false;
      selectionBox.style.left = `${rect.x}px`;
      selectionBox.style.top = `${rect.y}px`;
      selectionBox.style.width = `${rect.width}px`;
      selectionBox.style.height = `${rect.height}px`;
      selectionSize.textContent = `${rect.width} x ${rect.height}`;
    }

    function handleImageFile(file, sourceMode) {
      if (!file || isCapturing || isSubmitting) return;
      const validTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
      if (file.type && !validTypes.has(file.type)) {
        setError(i18n.invalidFile || "Please choose a PNG, JPEG, or WebP image.");
        return;
      }
      const ext =
        file.type === "image/jpeg" ? ".jpg" : file.type === "image/webp" ? ".webp" : ".png";
      const name = file.name || `screenshot${ext}`;
      setScreenshot(
        file,
        name,
        file.name || i18n.attachedFile || "Attached image",
        sourceMode
      );
    }

    function selectCategory(slug) {
      if (!slug || !categoryBtns.some((btn) => btn.dataset.category === slug)) {
        return;
      }
      if (categoryInput) {
        categoryInput.value = slug;
      }
      categoryBtns.forEach((btn) => {
        const active = btn.dataset.category === slug;
        btn.classList.toggle("fpill-chip-btn--active", active);
        btn.setAttribute("aria-checked", active ? "true" : "false");
      });
    }

    categoryBtns.forEach((btn, idx) => {
      btn.addEventListener("click", () => {
        selectCategory(btn.dataset.category || "");
      });
      btn.addEventListener("keydown", (event) => {
        if (event.key === "ArrowRight" || event.key === "ArrowDown") {
          event.preventDefault();
          const next = categoryBtns[(idx + 1) % categoryBtns.length];
          selectCategory(next.dataset.category || "");
          next.focus();
        } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
          event.preventDefault();
          const prev = categoryBtns[(idx - 1 + categoryBtns.length) % categoryBtns.length];
          selectCategory(prev.dataset.category || "");
          prev.focus();
        }
      });
    });

    triggerBtn.addEventListener("click", () => {
      if (isOpen) {
        closePanel(false);
      } else {
        openPanel({ metadata: null });
      }
    });

    if (nudgeActionBtn) {
      nudgeActionBtn.addEventListener("click", () => {
        const current = activeNudge;
        markNudgeCooldown();
        hideNudge();
        openPanel({
          category: current ? current.category : "",
          metadata: current ? current.metadata : null,
        });
      });
    }

    if (nudgeDismissBtn) {
      nudgeDismissBtn.addEventListener("click", () => {
        const hadFocus = nudgeBox && nudgeBox.contains(document.activeElement);
        markNudgeCooldown();
        hideNudge();
        if (hadFocus && triggerBtn) {
          triggerBtn.focus();
        }
      });
    }

    if (nudgeBox) {
      nudgeBox.addEventListener("mouseenter", clearNudgeTimer);
      nudgeBox.addEventListener("focusin", clearNudgeTimer);
      nudgeBox.addEventListener("mouseleave", () => {
        const delay = activeNudge ? activeNudge.autoHideMs : 0;
        if (delay > 0 && !nudgeBox.contains(document.activeElement)) {
          scheduleNudgeAutoHide(Math.min(delay, 3500));
        }
      });
      nudgeBox.addEventListener("focusout", (event) => {
        const delay = activeNudge ? activeNudge.autoHideMs : 0;
        if (delay > 0 && !nudgeBox.contains(event.relatedTarget)) {
          const hovered = typeof nudgeBox.matches === "function" && nudgeBox.matches(":hover");
          if (!hovered) {
            scheduleNudgeAutoHide(Math.min(delay, 3500));
          }
        }
      });
    }

    closeBtn.addEventListener("click", () => closePanel(true));
    doneBtn.addEventListener("click", () => {
      resetFormState();
      closePanel(true);
    });
    sendAnotherBtn.addEventListener("click", () => {
      resetFormState();
      messageInput.focus();
    });

    captureAreaBtn.addEventListener("click", startAreaSelection);
    captureFullBtn.addEventListener("click", () => {
      captureViewport(null, i18n.fullScreen || "Full screen", "full_screen");
    });

    uploadTriggerBtn.addEventListener("click", () => {
      if (isCapturing || isSubmitting) return;
      fileInput.click();
    });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      if (file) {
        handleImageFile(file, "upload");
      }
    });
    removeScreenshotBtn.addEventListener("click", () => {
      if (isCapturing || isSubmitting) return;
      clearScreenshot();
    });

    overlayCancelBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      cancelOverlay();
    });
    overlayFullBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      dragState = null;
      selectionBox.hidden = true;
      overlay.classList.remove("fpill-overlay--selecting");
      captureViewport(null, i18n.fullScreen || "Full screen", "full_screen");
    });

    overlay.addEventListener("pointerdown", (event) => {
      if (overlayBar.contains(event.target)) return;
      event.preventDefault();
      if (overlay.setPointerCapture) {
        try {
          overlay.setPointerCapture(event.pointerId);
        } catch (_err) {
          // Synthetic events in tests may not have an active pointerId.
        }
      }
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
      };
      overlay.classList.add("fpill-overlay--selecting");
      updateSelectionVisual({ x: event.clientX, y: event.clientY, width: 0, height: 0 });
    });

    overlay.addEventListener("pointermove", (event) => {
      if (!dragState) return;
      const rect = normalizeSelectionRect(
        dragState.startX,
        dragState.startY,
        event.clientX,
        event.clientY,
        window.innerWidth,
        window.innerHeight
      );
      updateSelectionVisual(rect);
    });

    function finishSelection(event) {
      if (!dragState) return;
      const rect = normalizeSelectionRect(
        dragState.startX,
        dragState.startY,
        event.clientX,
        event.clientY,
        window.innerWidth,
        window.innerHeight
      );
      dragState = null;
      overlay.classList.remove("fpill-overlay--selecting");
      selectionBox.hidden = true;

      if (rect.width < MIN_SELECTION_PX || rect.height < MIN_SELECTION_PX) {
        return;
      }
      captureViewport(rect, i18n.areaSelected || "Selected area", "area");
    }

    overlay.addEventListener("pointerup", finishSelection);
    overlay.addEventListener("pointercancel", () => {
      dragState = null;
      overlay.classList.remove("fpill-overlay--selecting");
      selectionBox.hidden = true;
    });

    document.addEventListener("paste", (event) => {
      if (!isOpen || panel.hidden || formView.hidden || isCapturing || isSubmitting) return;
      if (isEditableOutsideRoot(event.target, root)) return;
      const items = event.clipboardData && event.clipboardData.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind === "file" && item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            handleImageFile(file, "paste");
            break;
          }
        }
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (!overlay.hidden) {
          event.preventDefault();
          cancelOverlay();
          return;
        }
        if (isOpen) {
          event.preventDefault();
          closePanel(true);
          return;
        }
        if (nudgeBox && !nudgeBox.hidden) {
          const hadFocus = nudgeBox.contains(document.activeElement);
          markNudgeCooldown();
          hideNudge();
          if (hadFocus && triggerBtn) {
            triggerBtn.focus();
          }
          return;
        }
      }

      if (
        config.shortcut &&
        matchesShortcut(event, config.shortcut) &&
        overlay.hidden
      ) {
        event.preventDefault();
        if (isOpen) {
          closePanel(true);
        } else {
          openPanel({ metadata: null });
        }
      }
    });

    messageInput.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        if (typeof form.requestSubmit === "function") {
          form.requestSubmit();
        } else {
          submitBtn.click();
        }
      }
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (isSubmitting || isCapturing) return;

      const message = (messageInput.value || "").trim();
      if (!message) {
        setError(i18n.emptyMessage || "Please write a short message first.");
        messageInput.focus();
        return;
      }

      if (config.turnstileRequired && !turnstileToken) {
        setError(i18n.turnstilePending || "Please complete the security check first.");
        return;
      }

      isSubmitting = true;
      setError("");
      submitBtn.textContent = i18n.sending || "Sending...";
      syncControlState();

      try {
        const formData = new FormData(form);
        formData.set("message", message);
        // Send origin + path (plus allowlisted query params only) so tokens never leak.
        let pageUrl = `${window.location.origin}${window.location.pathname}`;
        const allowedParams = Array.isArray(config.allowedUrlQueryParams)
          ? config.allowedUrlQueryParams
          : [];
        if (allowedParams.length && window.location.search) {
          const allowedSet = new Set(allowedParams);
          const filtered = new URLSearchParams();
          new URLSearchParams(window.location.search).forEach((val, key) => {
            if (allowedSet.has(key)) {
              filtered.append(key, val);
            }
          });
          const qs = filtered.toString();
          if (qs) {
            pageUrl = `${pageUrl}?${qs}`;
          }
        }
        formData.set("page_url", pageUrl);
        formData.set("page_title", document.title || "");
        formData.set("viewport", `${window.innerWidth}x${window.innerHeight}`);
        if (config.language) {
          formData.set("language", config.language);
        }
        if (screenshotCaptureMode) {
          formData.set("capture_mode", screenshotCaptureMode);
        }
        const mergedMetadata = mergeMetadataWithinLimit(
          config.extraMetadata,
          pendingNudgeMeta,
          4000
        );
        if (Object.keys(mergedMetadata).length) {
          formData.set("metadata", JSON.stringify(mergedMetadata));
        }
        if (screenshotBlob) {
          formData.set("screenshot", screenshotBlob, screenshotFilename);
        }
        if (config.turnstileRequired && turnstileToken) {
          formData.set("cf-turnstile-response", turnstileToken);
        }

        const csrfInput = form.querySelector('input[name="csrfmiddlewaretoken"]');
        const csrfToken = (csrfInput && csrfInput.value) || getCookie("csrftoken");
        const headers = {
          "X-Requested-With": "XMLHttpRequest",
        };
        if (csrfToken) {
          headers["X-CSRFToken"] = csrfToken;
        }

        const response = await window.fetch(config.submitUrl, {
          method: "POST",
          body: formData,
          headers,
          credentials: "same-origin",
        });

        let payload = {};
        try {
          payload = await response.json();
        } catch (_err) {
          payload = {};
        }

        if (!response.ok || !payload.ok) {
          if (config.turnstileRequired) {
            resetTurnstile();
          }
          setError(payload.error || i18n.networkError || "Could not send feedback.");
          return;
        }

        clearScreenshot();
        pendingNudgeMeta = null;
        markNudgeCooldown();
        messageInput.value = "";
        if (emailInput) {
          emailInput.value = "";
        }
        resetTurnstile();
        showSuccessView();
      } catch (_err) {
        if (config.turnstileRequired) {
          resetTurnstile();
        }
        setError(i18n.networkError || "Could not send feedback right now.");
      } finally {
        isSubmitting = false;
        submitBtn.textContent = i18n.send || "Send feedback";
        syncControlState();
      }
    });

    // Declarative inline links/buttons (e.g. <button type="button" data-fpill-open data-fpill-category="bug">).
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || root.contains(target)) return;
      const opener = target.closest("[data-fpill-open]");
      if (opener) {
        event.preventDefault();
        openPanel({
          category: opener.dataset.fpillCategory || "",
          metadata: { source: "inline_trigger" },
        });
      }
    });

    // Opt-in friction triggers.
    if (enabledTriggers.has("rage_click")) {
      const RAGE_IGNORED_TAGS = new Set([
        "INPUT",
        "TEXTAREA",
        "SELECT",
        "OPTION",
        "LABEL",
        "VIDEO",
        "AUDIO",
      ]);
      document.addEventListener("click", (event) => {
        if (event.button !== 0 || event.detail === 0) return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target || root.contains(target)) return;
        if (RAGE_IGNORED_TAGS.has(target.tagName) || target.closest("[data-fpill-ignore-rage]")) {
          return;
        }
        const selection = window.getSelection ? String(window.getSelection() || "") : "";
        if (selection.trim().length > 0) return;

        const res = recordAndCheckRageClick(clickHistory, {
          x: event.clientX,
          y: event.clientY,
          t: Date.now(),
        });
        clickHistory = res.history;
        if (res.triggered) {
          clickHistory = [];
          showNudge(i18n.nudgeRageClick || "Something not working?", {
            category: "bug",
            trigger: "rage_click",
          });
        }
      });
    }

    function showErrorNudge(trigger, errorText) {
      return showNudge(i18n.nudgeError || "Hit a snag? Send a quick note", {
        category: "bug",
        trigger,
        error: errorText,
      });
    }

    if (enabledTriggers.has("js_error")) {
      const recordInteraction = (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target && root.contains(target)) return;
        lastInteractionAt = Date.now();
      };
      document.addEventListener("pointerdown", recordInteraction, { capture: true, passive: true });
      document.addEventListener("keydown", recordInteraction, { capture: true, passive: true });
      document.addEventListener("submit", recordInteraction, { capture: true, passive: true });

      window.addEventListener("error", (event) => {
        const msg = event && event.message ? String(event.message) : "";
        if (!msg || msg === "Script error.") return;
        if (Date.now() - lastInteractionAt > INTERACTION_ERROR_WINDOW_MS) return;
        const errName = classifyJsErrorName(event.error || msg, "RuntimeError");
        showErrorNudge("js_error", errName);
      });

      window.addEventListener("unhandledrejection", (event) => {
        if (Date.now() - lastInteractionAt > INTERACTION_ERROR_WINDOW_MS) return;
        const reason = event ? event.reason : null;
        const errName = classifyJsErrorName(reason, "UnhandledRejection");
        showErrorNudge("js_error", errName);
      });
    }

    if (enabledTriggers.has("htmx_error")) {
      document.addEventListener("htmx:responseError", (event) => {
        const xhr = event && event.detail ? event.detail.xhr : null;
        const status = xhr && typeof xhr.status === "number" ? xhr.status : 0;
        if (status !== 0 && status < 500) return;
        showErrorNudge("htmx_error", status ? `HTTP ${status}` : "Network error");
      });

      document.addEventListener("htmx:sendError", () => {
        showErrorNudge("htmx_error", "Network error");
      });
    }

    // Declarative page nudge (404 / empty search results): via tag arg or [data-fpill-nudge].
    function tryShowDeclarativeNudge() {
      const liveMarker = document.querySelector("[data-fpill-nudge]");
      const msg =
        nudgeCfg.pageMessage ||
        (liveMarker
          ? liveMarker.getAttribute("data-fpill-nudge") ||
            i18n.nudgeEmpty ||
            "Didn't find what you needed?"
          : "");
      if (!msg) return;
      const cat =
        nudgeCfg.pageCategory ||
        (liveMarker ? liveMarker.getAttribute("data-fpill-category") : "") ||
        "idea";
      if (isEditableOutsideRoot(document.activeElement, root)) {
        const focused = document.activeElement;
        if (focused && typeof focused.addEventListener === "function") {
          focused.addEventListener(
            "blur",
            () => {
              window.setTimeout(tryShowDeclarativeNudge, 150);
            },
            { once: true }
          );
        }
        return;
      }
      showNudge(msg, {
        category: cat,
        trigger: "empty_state",
      });
    }

    function scheduleDeclarativeNudge() {
      if (pageNudgeTimer !== null) {
        window.clearTimeout(pageNudgeTimer);
        pageNudgeTimer = null;
      }
      const marker = document.querySelector("[data-fpill-nudge]");
      if (!nudgeCfg.pageMessage && !marker) {
        if (activeNudge && activeNudge.trigger === "empty_state") {
          hideNudge();
        }
        return;
      }

      const remainingGrace = Math.max(0, graceMs - (Date.now() - pageLoadedAt));
      pageNudgeTimer = window.setTimeout(() => {
        pageNudgeTimer = null;
        tryShowDeclarativeNudge();
      }, remainingGrace + 50);
    }

    // Auto-avoid overlapping fixed bottom bars and sheets.
    const pillSide = root.classList.contains("fpill-root--bottom-left") ? "left" : "right";
    let avoidanceRaf = null;
    let avoidanceTrailTimer = null;
    let hasInlineBottomLift = false;
    let cachedBaseBottom = null;

    function readBaseBottom(vw) {
      const fallback = vw <= 600 ? 14 : 20;
      if (!hasInlineBottomLift) {
        const parsed = parseFloat(window.getComputedStyle(root).bottom);
        if (Number.isFinite(parsed) && parsed >= 0) {
          cachedBaseBottom = parsed;
          return parsed;
        }
      }
      return cachedBaseBottom !== null ? cachedBaseBottom : fallback;
    }

    function collectBottomObstacles(vw, vh, pillWidth, sideOffset) {
      const candidates = new Set();
      const marked = document.querySelectorAll("[data-fpill-avoid]");
      for (let i = 0; i < marked.length; i += 1) {
        const el = marked[i];
        if (!root.contains(el)) {
          candidates.add(el);
        }
      }

      if (typeof document.elementsFromPoint === "function") {
        const zoneLeft = pillSide === "left" ? sideOffset : vw - sideOffset - pillWidth;
        const zoneRight = pillSide === "left" ? sideOffset + pillWidth : vw - sideOffset;
        const clampX = (x) => Math.max(1, Math.min(vw - 2, Math.round(x)));
        const xs = [clampX(zoneLeft + 10), clampX((zoneLeft + zoneRight) / 2), clampX(zoneRight - 10)];
        const ys = [Math.max(1, vh - 8), Math.max(1, vh - 28), Math.max(1, vh - 44)];
        for (let yi = 0; yi < ys.length; yi += 1) {
          for (let xi = 0; xi < xs.length; xi += 1) {
            const stack = document.elementsFromPoint(xs[xi], ys[yi]);
            for (let si = 0; si < stack.length; si += 1) {
              let node = stack[si];
              while (node && node !== document.body && node !== document.documentElement) {
                if (root.contains(node) || node.hasAttribute("data-fpill-ignore")) break;
                if (!candidates.has(node)) {
                  const cs = window.getComputedStyle(node);
                  if (
                    cs.position === "fixed" ||
                    (cs.position === "sticky" && cs.bottom !== "auto")
                  ) {
                    candidates.add(node);
                    break;
                  }
                }
                node = node.parentElement;
              }
            }
          }
        }
      }

      const obstacles = [];
      candidates.forEach((el) => {
        const cs = window.getComputedStyle(el);
        if (
          cs.display === "none" ||
          cs.visibility === "hidden" ||
          parseFloat(cs.opacity) < 0.05
        ) {
          return;
        }
        const hasExplicitAttr = el.hasAttribute("data-fpill-avoid");
        if (!hasExplicitAttr) {
          const z = parseInt(cs.zIndex, 10);
          if (cs.pointerEvents === "none" || (Number.isFinite(z) && z < 0)) {
            return;
          }
        }
        const rect = el.getBoundingClientRect();
        const attrVal = hasExplicitAttr ? (el.getAttribute("data-fpill-avoid") || "auto").trim() : "auto";
        obstacles.push({
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          mode: attrVal || "auto",
        });
      });
      return obstacles;
    }

    function updateAvoidance() {
      if (isCapturing) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (!vw || !vh) return;
      const pillWidth = Math.max(80, triggerBtn.offsetWidth || 110);
      const sideOffset = vw <= 600 ? 14 : 20;
      const baseBottom = readBaseBottom(vw);
      const obstacles = collectBottomObstacles(vw, vh, pillWidth, sideOffset);
      const decision = resolveBottomAvoidance(obstacles, {
        viewportWidth: vw,
        viewportHeight: vh,
        pillSide,
        pillSideOffset: sideOffset,
        pillBaseBottom: baseBottom,
        pillWidth,
        isOpen,
      });

      if (decision.action === "duck") {
        root.classList.add("fpill-root--ducked");
        if (hasInlineBottomLift) {
          root.style.removeProperty("--fpill-bottom");
          hasInlineBottomLift = false;
        }
        hideNudge();
      } else if (decision.action === "lift" && decision.bottomPx !== null) {
        root.classList.remove("fpill-root--ducked");
        root.style.setProperty("--fpill-bottom", `${decision.bottomPx}px`);
        hasInlineBottomLift = true;
      } else {
        root.classList.remove("fpill-root--ducked");
        if (hasInlineBottomLift) {
          root.style.removeProperty("--fpill-bottom");
          hasInlineBottomLift = false;
        }
      }
    }

    function scheduleAvoidanceCheck(withTrailing) {
      if (avoidanceRaf === null) {
        avoidanceRaf = window.requestAnimationFrame(() => {
          avoidanceRaf = null;
          updateAvoidance();
        });
      }
      if (withTrailing) {
        if (avoidanceTrailTimer !== null) {
          window.clearTimeout(avoidanceTrailTimer);
        }
        avoidanceTrailTimer = window.setTimeout(() => {
          avoidanceTrailTimer = null;
          updateAvoidance();
        }, 360);
      }
    }

    window.addEventListener("resize", () => {
      cachedBaseBottom = null;
      scheduleAvoidanceCheck(false);
    }, { passive: true });
    window.addEventListener("scroll", () => {
      scheduleAvoidanceCheck(false);
    }, { passive: true });
    window.addEventListener("orientationchange", () => {
      cachedBaseBottom = null;
      scheduleAvoidanceCheck(true);
    }, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => scheduleAvoidanceCheck(false), {
        passive: true,
      });
    }
    document.addEventListener("transitionend", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && root.contains(target)) return;
      scheduleAvoidanceCheck(false);
    }, { passive: true });
    if (typeof MutationObserver === "function" && document.body) {
      const avoidanceObserver = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i += 1) {
          const target = mutations[i].target;
          if (target instanceof Node && !root.contains(target)) {
            scheduleAvoidanceCheck(true);
            return;
          }
        }
      });
      avoidanceObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "data-fpill-avoid"],
      });
    }
    scheduleAvoidanceCheck(true);

    scheduleDeclarativeNudge();
    document.addEventListener("htmx:afterSettle", () => {
      scheduleDeclarativeNudge();
      scheduleAvoidanceCheck(true);
    });

    window.feedbackPill = Object.freeze({
      open(opts) {
        const options = opts && typeof opts === "object" ? opts : {};
        openPanel({
          category: options.category || "",
          metadata: Object.prototype.hasOwnProperty.call(options, "metadata")
            ? options.metadata
            : null,
        });
      },
      close() {
        if (!overlay.hidden) {
          dragState = null;
          overlay.hidden = true;
          overlay.classList.remove("fpill-overlay--selecting");
          selectionBox.hidden = true;
        }
        closePanel(false);
      },
      nudge(message, opts) {
        return showNudge(message, opts);
      },
      dismissNudge() {
        markNudgeCooldown();
        hideNudge();
      },
      refreshPosition() {
        updateAvoidance();
      },
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initWidget, { once: true });
  } else {
    initWidget();
  }
})();
