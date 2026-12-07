(function (globalScope) {
  "use strict";

  const MIN_SELECTION_PX = 12;
  const MAX_OUTPUT_DIMENSION = 1920;
  const PNG_SIZE_THRESHOLD = 1800 * 1024;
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

  function computeCropBox(sourceWidth, sourceHeight, viewportWidth, viewportHeight, rect) {
    const safeVw = Math.max(1, viewportWidth);
    const safeVh = Math.max(1, viewportHeight);
    const scaleX = sourceWidth / safeVw;
    const scaleY = sourceHeight / safeVh;
    const region = rect || { x: 0, y: 0, width: safeVw, height: safeVh };

    const sx = Math.max(0, Math.min(sourceWidth - 1, Math.round(region.x * scaleX)));
    const sy = Math.max(0, Math.min(sourceHeight - 1, Math.round(region.y * scaleY)));
    const sw = Math.max(1, Math.min(sourceWidth - sx, Math.round(region.width * scaleX)));
    const sh = Math.max(1, Math.min(sourceHeight - sy, Math.round(region.height * scaleY)));

    const largest = Math.max(sw, sh);
    const downscale = largest > MAX_OUTPUT_DIMENSION ? MAX_OUTPUT_DIMENSION / largest : 1;
    const dw = Math.max(1, Math.round(sw * downscale));
    const dh = Math.max(1, Math.round(sh * downscale));
    return { sx, sy, sw, sh, dw, dh };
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

  const helpers = {
    MIN_SELECTION_PX,
    MAX_OUTPUT_DIMENSION,
    normalizeSelectionRect,
    computeCropBox,
    matchesShortcut,
    getCookie,
    formatBytes,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = helpers;
  }
  if (globalScope) {
    globalScope.__feedbackPillHelpers = helpers;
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
      if (!existing) {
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
    const panel = root.querySelector("[data-fpill-panel]");
    const closeBtn = root.querySelector("[data-fpill-close]");
    const formView = root.querySelector("[data-fpill-form-view]");
    const successView = root.querySelector("[data-fpill-success-view]");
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
    let screenshotBlob = null;
    let screenshotFilename = "screenshot.png";
    let screenshotCaptureMode = "";
    let screenshotObjectUrl = "";

    let turnstileWidgetId = null;
    let turnstileToken = "";

    let dragState = null;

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
    }

    function resetFormState() {
      messageInput.value = "";
      clearScreenshot();
      setError("");
      setStatus("");
      showFormView();
      if (turnstileWidgetId !== null && window.turnstile) {
        try {
          window.turnstile.reset(turnstileWidgetId);
        } catch (_err) {
          // Ignore reset errors if widget was unmounted.
        }
        turnstileToken = "";
      }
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
          // Cloudflare Turnstile may initialize asynchronously right after load.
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

    function openPanel() {
      isOpen = true;
      panel.hidden = false;
      triggerBtn.setAttribute("aria-expanded", "true");
      ensureTurnstileReady();
      if (!formView.hidden) {
        window.setTimeout(() => messageInput.focus(), 20);
      }
    }

    function closePanel() {
      isOpen = false;
      panel.hidden = true;
      triggerBtn.setAttribute("aria-expanded", "false");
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
      if (isCapturing) return;
      isCapturing = true;
      setError("");
      setStatus(i18n.capturing || "Capturing screenshot...");
      captureAreaBtn.disabled = true;
      captureFullBtn.disabled = true;

      const prevDisplay = root.style.display;
      try {
        const html2canvas = await ensureScreenshotLib();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const scrollX = window.scrollX || window.pageXOffset || 0;
        const scrollY = window.scrollY || window.pageYOffset || 0;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const region = cropRect || { x: 0, y: 0, width: vw, height: vh };

        // Hide the entire widget root so neither the pill nor overlay appears in the screenshot.
        overlay.hidden = true;
        root.style.display = "none";
        await waitNextFrames();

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
          },
          ignoreElements: (el) =>
            Boolean(
              el &&
                (el.hasAttribute?.("data-fpill-ignore") ||
                  el.classList?.contains("fpill-root"))
            ),
        });

        const box = computeCropBox(
          sourceCanvas.width,
          sourceCanvas.height,
          region.width,
          region.height,
          null
        );

        let finalCanvas = sourceCanvas;
        if (box.dw !== sourceCanvas.width || box.dh !== sourceCanvas.height) {
          const resized = document.createElement("canvas");
          resized.width = box.dw;
          resized.height = box.dh;
          const ctx = resized.getContext("2d");
          ctx.drawImage(sourceCanvas, 0, 0, box.dw, box.dh);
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

        root.style.display = prevDisplay;
        openPanel();
        setScreenshot(
          blob,
          `feedback-capture${ext}`,
          `${modeLabel} ${finalCanvas.width}x${finalCanvas.height}`,
          captureMode
        );
      } catch (_err) {
        root.style.display = prevDisplay;
        openPanel();
        setError(
          i18n.captureFailed ||
            "Could not capture the page automatically. Paste or upload an image instead."
        );
      } finally {
        root.style.display = prevDisplay;
        isCapturing = false;
        setStatus("");
        captureAreaBtn.disabled = false;
        captureFullBtn.disabled = false;
      }
    }

    function startAreaSelection() {
      setError("");
      panel.hidden = true;
      triggerBtn.setAttribute("aria-expanded", "false");
      overlay.hidden = false;
      overlay.classList.remove("fpill-overlay--selecting");
      selectionBox.hidden = true;
      // Preload capture library while the user drags.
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
      if (!file) return;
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
        closePanel();
      } else {
        openPanel();
      }
    });

    closeBtn.addEventListener("click", closePanel);
    doneBtn.addEventListener("click", () => {
      resetFormState();
      closePanel();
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
      fileInput.click();
    });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      if (file) {
        handleImageFile(file, "upload");
      }
    });
    removeScreenshotBtn.addEventListener("click", clearScreenshot);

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

    // Clipboard paste support when the panel is open.
    document.addEventListener("paste", (event) => {
      if (!isOpen || formView.hidden) return;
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

    // Global keyboard handling: Escape + optional open shortcut + Cmd/Ctrl+Enter submit.
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (!overlay.hidden) {
          event.preventDefault();
          cancelOverlay();
          return;
        }
        if (isOpen) {
          event.preventDefault();
          closePanel();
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
          closePanel();
        } else {
          openPanel();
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
      if (isSubmitting) return;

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
      submitBtn.disabled = true;
      submitBtn.textContent = i18n.sending || "Sending...";

      try {
        const formData = new FormData(form);
        formData.set("message", message);
        formData.set("page_url", window.location.href);
        formData.set("page_title", document.title || "");
        formData.set("viewport", `${window.innerWidth}x${window.innerHeight}`);
        if (config.language) {
          formData.set("language", config.language);
        }
        if (screenshotCaptureMode) {
          formData.set("capture_mode", screenshotCaptureMode);
        }
        if (config.extraMetadata && Object.keys(config.extraMetadata).length) {
          formData.set("metadata", JSON.stringify(config.extraMetadata));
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
          if (payload.turnstile_reset && turnstileWidgetId !== null && window.turnstile) {
            try {
              window.turnstile.reset(turnstileWidgetId);
            } catch (_err) {
              // Ignore reset errors.
            }
            turnstileToken = "";
          }
          setError(payload.error || i18n.networkError || "Could not send feedback.");
          return;
        }

        clearScreenshot();
        messageInput.value = "";
        if (emailInput) {
          emailInput.value = "";
        }
        if (turnstileWidgetId !== null && window.turnstile) {
          try {
            window.turnstile.reset(turnstileWidgetId);
          } catch (_err) {
            // Ignore reset errors.
          }
          turnstileToken = "";
        }
        showSuccessView();
      } catch (_err) {
        setError(i18n.networkError || "Could not send feedback right now.");
      } finally {
        isSubmitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = i18n.send || "Send feedback";
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initWidget, { once: true });
  } else {
    initWidget();
  }
})(typeof window !== "undefined" ? window : globalThis);
