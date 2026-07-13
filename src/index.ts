export interface AutoCaptureConfig {
  /** Fire page_view on load and on SPA navigation. Default: true */
  pageViews: boolean;
  /** Capture uncaught errors and unhandled promise rejections. Default: true */
  errors: boolean;
  /** Capture button_click for <button> elements and [data-eventlens] targets. Default: true */
  buttons: boolean;
  /** Capture link_click for <a> elements. Default: true */
  links: boolean;
  /** Capture form_submit for <form> elements. Default: true */
  forms: boolean;
  /** Capture page_leave via visibilitychange. Default: true */
  pageLeave: boolean;
}

const DEFAULT_ENDPOINT = "https://api.eventlens.ankitydv.in";

export interface EventLensConfig {
  /** API key for your EventLens project. */
  apiKey: string;
  /** Base URL of your EventLens server. Defaults to https://api.eventlens.ankitydv.in. */
  endpoint?: string;
  /**
   * Auto-capture settings. Pass `false` to disable all auto-capture,
   * or an object to enable/disable individual categories.
   * All categories default to true.
   */
  autoCapture?: Partial<AutoCaptureConfig> | false;
}

interface EventPayload {
  api_key: string;
  event_name: string;
  user_id: string | null;
  session_id: string;
  timestamp: string;
  metadata: Record<string, unknown>;
}

const DEFAULT_AUTO_CAPTURE: AutoCaptureConfig = {
  pageViews: true,
  errors: true,
  buttons: true,
  links: true,
  forms: true,
  pageLeave: true,
};

function uuid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// Mask sensitive patterns in a string — use this before passing form field values to track().
export function maskSensitive(value: string): string {
  return value
    .replace(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, "[email]")
    .replace(/\b\d{4}[\s\-]?\d{4}[\s\-]?\d{4}[\s\-]?\d{4}\b/g, "[card]")
    .replace(/(\+?1[\s.\-]?)?\(?\d{3}\)?[\s.\-]?\d{3}[\s.\-]?\d{4}\b/g, "[phone]")
    .replace(/\b\d{3}[\s\-]?\d{2}[\s\-]?\d{4}\b/g, "[ssn]");
}

// Read visible label text from an element (buttons, links) — no masking needed.
function elementText(el: HTMLElement, maxLen = 100): string | null {
  const t = (el.innerText ?? el.textContent ?? "").trim().slice(0, maxLen);
  return t || null;
}

function getOrCreateSessionId(): string {
  const KEY = "__el_sid";
  try {
    let id = sessionStorage.getItem(KEY);
    if (!id) {
      id = uuid();
      sessionStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    // sessionStorage unavailable (e.g. private browsing on some browsers)
    return uuid();
  }
}

export class EventLens {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private userId: string | null = null;
  private readonly sessionId: string;
  private readonly ac: AutoCaptureConfig;
  private readonly cleanups: (() => void)[] = [];
  private pageLoadTime = Date.now();

  // Keep references to patched history methods so destroy() can restore them
  private readonly _origPushState: typeof history.pushState;
  private readonly _origReplaceState: typeof history.replaceState;

  constructor(config: EventLensConfig) {
    this.apiKey = config.apiKey;
    this.endpoint = (config.endpoint ?? DEFAULT_ENDPOINT).replace(/\/$/, "");
    this.sessionId = getOrCreateSessionId();

    if (config.autoCapture === false) {
      this.ac = { pageViews: false, errors: false, buttons: false, links: false, forms: false, pageLeave: false };
    } else {
      this.ac = { ...DEFAULT_AUTO_CAPTURE, ...config.autoCapture };
    }

    this._origPushState = history.pushState.bind(history);
    this._origReplaceState = history.replaceState.bind(history);

    this._init();
  }

  /** Associate a user identity with all subsequent events. */
  identify(userId: string): void {
    this.userId = userId;
  }

  /** Manually track a business event. */
  track(eventName: string, metadata: Record<string, unknown> = {}): void {
    this._send(this._buildPayload(eventName, metadata));
  }

  /** Remove all auto-capture listeners and restore history methods. */
  destroy(): void {
    this.cleanups.forEach((fn) => fn());
    this.cleanups.length = 0;
    history.pushState = this._origPushState;
    history.replaceState = this._origReplaceState;
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private _send(payload: EventPayload): void {
    const url = `${this.endpoint}/event`;
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }

  /** Used for page_leave — fires reliably even during page unload. */
  private _beacon(payload: EventPayload): void {
    const url = `${this.endpoint}/event`;
    const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
    if (!navigator.sendBeacon(url, blob)) {
      // Fallback: synchronous XHR (last resort — kept short intentionally)
      try {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url, false);
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.send(JSON.stringify(payload));
      } catch { /* ignore */ }
    }
  }

  private _buildPayload(eventName: string, metadata: Record<string, unknown> = {}): EventPayload {
    return {
      api_key: this.apiKey,
      event_name: eventName,
      user_id: this.userId,
      session_id: this.sessionId,
      timestamp: new Date().toISOString(),
      metadata,
    };
  }

  private _init(): void {
    this.track("session_start", {
      user_agent: navigator.userAgent,
      language: navigator.language,
    });

    if (this.ac.pageViews)  this._setupPageViews();
    if (this.ac.errors)     this._setupErrors();
    if (this.ac.buttons || this.ac.links) this._setupClicks();
    if (this.ac.forms)      this._setupForms();
    if (this.ac.pageLeave)  this._setupPageLeave();
  }

  private _setupPageViews(): void {
    // Initial page view
    this.track("page_view", {
      path: location.pathname,
      referrer: document.referrer || null,
      title: document.title,
    });

    // SPA: patch pushState / replaceState
    const trackNav = () => {
      this.pageLoadTime = Date.now();
      this.track("page_view", { path: location.pathname, title: document.title });
    };

    history.pushState = (...args: Parameters<typeof history.pushState>) => {
      this._origPushState(...args);
      trackNav();
    };
    history.replaceState = (...args: Parameters<typeof history.replaceState>) => {
      this._origReplaceState(...args);
      trackNav();
    };

    const onPopState = () => trackNav();
    window.addEventListener("popstate", onPopState);
    this.cleanups.push(() => window.removeEventListener("popstate", onPopState));
  }

  private _setupErrors(): void {
    const onError = (e: ErrorEvent) => {
      this.track("error", {
        message: e.message,
        source: e.filename || null,
        line: e.lineno,
        column: e.colno,
      });
    };
    const onUnhandledRejection = (e: PromiseRejectionEvent) => {
      this.track("error", {
        message: String(e.reason),
        type: "unhandled_rejection",
      });
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    this.cleanups.push(() => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    });
  }

  private _setupClicks(): void {
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target) return;

      // data-eventlens="name" — explicit capture on any element (highest priority)
      const marked = target.closest("[data-eventlens]") as HTMLElement | null;
      if (marked) {
        this.track("click", {
          element_type: marked.tagName.toLowerCase(),
          element_id: marked.getAttribute("data-eventlens"),
          text: elementText(marked),
        });
        return;
      }

      if (this.ac.buttons) {
        const btn = target.closest("button") as HTMLButtonElement | null;
        if (btn) {
          this.track("button_click", {
            element_type: "button",
            element_id: btn.id || null,
            text: elementText(btn),
          });
          return;
        }
      }

      if (this.ac.links) {
        const link = target.closest("a") as HTMLAnchorElement | null;
        if (link) {
          this.track("link_click", {
            element_type: "a",
            element_id: link.id || null,
            text: elementText(link),
            href: link.getAttribute("href"),
          });
        }
      }
    };

    document.addEventListener("click", onClick);
    this.cleanups.push(() => document.removeEventListener("click", onClick));
  }

  private _setupForms(): void {
    const onSubmit = (e: Event) => {
      const form = e.target as HTMLFormElement | null;
      if (!form) return;
      this.track("form_submit", {
        element_type: "form",
        element_id: form.id || null,
        action: form.action || null,
      });
    };
    document.addEventListener("submit", onSubmit);
    this.cleanups.push(() => document.removeEventListener("submit", onSubmit));
  }

  private _setupPageLeave(): void {
    let fired = false;

    const sendLeave = () => {
      if (fired) return;
      fired = true;
      this._beacon(this._buildPayload("page_leave", {
        path: location.pathname,
        duration_ms: Date.now() - this.pageLoadTime,
      }));
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        sendLeave();
      } else {
        // Tab came back to foreground — reset for next leave
        fired = false;
        this.pageLoadTime = Date.now();
      }
    };

    // pagehide covers iOS Safari which doesn't reliably fire visibilitychange
    const onPageHide = () => sendLeave();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    this.cleanups.push(() => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    });
  }
}

export default EventLens;
