/*
 * The replay driver (R4): the script a replayed page runs, inside admin's frame on
 * replay.example.com. The site router injects it as text, `(${replayDriver})(config)`, at the top of every page it
 * serves on that host, so it must stay self-contained: no imports, nothing from the module around it.
 *
 * It does three things:
 *  - seeds Math.random from the visit's seed before the page's own scripts run, so shuffles come out as they did;
 *  - keeps the replay clock in a cookie (`app_replay_at`), so the page's server asks the API for what the visit got at
 *    that step;
 *  - plays the steps admin's player posts to it (tap, input, scroll, focus, key, route) on the real page, and answers
 *    each with what it found, so the player can say "the user tapped X, which is not on this build".
 * Messages are taken only from the admin origins the router names, and answered only to them.
 */

export type DriverConfig = { origins: string[]; seed: number; at: number | null };
export type DriverStep = { t: number; k: string; [key: string]: unknown };
export type DriverAnswer = { type: "replay:done"; i: number; ok: boolean; note?: string; url: string; navigating?: boolean };

export function replayDriver(cfg: DriverConfig): void {
  const w = window as Window & { __appReplay?: boolean };
  if (w.__appReplay) return;
  w.__appReplay = true;

  // the same random numbers as the visit (mulberry32, as the recorder's replayRandom)
  let a = cfg.seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const setClock = (at: number) => {
    document.cookie = `app_replay_at=${Math.round(at)}; Path=/; Secure; SameSite=Lax`;
  };
  if (cfg.at) setClock(cfg.at);

  const post = (msg: Record<string, unknown>) => {
    for (const o of cfg.origins) {
      try {
        window.parent.postMessage(msg, o);
      } catch {
        // a parent on another origin simply doesn't receive it
      }
    }
  };

  const find = (step: DriverStep): Element | null => {
    const sel = typeof step.sel === "string" ? step.sel : null;
    if (sel) {
      try {
        const el = document.querySelector(sel);
        if (el) return el;
      } catch {
        // a selector this build cannot parse: fall back to the point
      }
    }
    if (typeof step.x === "number" && typeof step.y === "number") return document.elementFromPoint(step.x, step.y);
    return null;
  };

  // a mark where the user tapped, so a reviewer sees the tap land
  const ripple = (el: Element | null, step: DriverStep) => {
    const r = el?.getBoundingClientRect();
    const x = typeof step.x === "number" ? step.x : r ? r.left + r.width / 2 : null;
    const y = typeof step.y === "number" ? step.y : r ? r.top + r.height / 2 : null;
    if (x == null || y == null) return;
    const d = document.createElement("div");
    d.setAttribute("data-mbp-replay", "tap");
    d.style.cssText = `position:fixed;left:${x - 14}px;top:${y - 14}px;width:28px;height:28px;border-radius:50%;border:3px solid #a3e635;background:rgba(163,230,53,.25);pointer-events:none;z-index:2147483647;transition:opacity .6s,transform .6s`;
    document.body.appendChild(d);
    requestAnimationFrame(() => {
      d.style.opacity = "0";
      d.style.transform = "scale(1.8)";
    });
    setTimeout(() => d.remove(), 700);
  };

  const setValue = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const play = (step: DriverStep, at: number): Omit<DriverAnswer, "type" | "i" | "url"> => {
    setClock(at);
    switch (step.k) {
      case "route": {
        const path = String(step.path ?? "/");
        if (location.pathname + location.search === path) return { ok: true };
        location.assign(path);
        return { ok: true, navigating: true };
      }
      case "tap": {
        const el = find(step);
        ripple(el, step);
        if (!el) return { ok: false, note: `nothing at ${String(step.sel ?? `${step.x},${step.y}`)} on this build` };
        (el as HTMLElement).click();
        return { ok: true };
      }
      case "input": {
        const el = find(step) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
        if (!el) return { ok: false, note: `no field ${String(step.sel)} on this build` };
        if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
          if (el.checked !== Boolean(step.checked ?? true)) el.click();
          return { ok: true };
        }
        // typed text was never kept, only its length: the field gets that many dots
        setValue(el, typeof step.value === "string" ? step.value : "•".repeat(Math.max(0, Number(step.len) || 0)));
        return { ok: true };
      }
      case "scroll": {
        const x = Number(step.x) || 0;
        const y = Number(step.y) || 0;
        const el = typeof step.sel === "string" ? find(step) : null;
        if (el) el.scrollTo(x, y);
        else window.scrollTo(x, y);
        return { ok: true };
      }
      case "focus": {
        const el = find(step) as HTMLElement | null;
        el?.focus();
        return el ? { ok: true } : { ok: false, note: `no ${String(step.sel)} to focus` };
      }
      case "key": {
        const target = (document.activeElement as HTMLElement | null) ?? document.body;
        for (const type of ["keydown", "keyup"]) target.dispatchEvent(new KeyboardEvent(type, { key: String(step.key ?? ""), bubbles: true }));
        return { ok: true };
      }
      default:
        // net, error, resize, visible: the page makes its own calls; the player shows these beside the frame
        return { ok: true };
    }
  };

  window.addEventListener("message", (e: MessageEvent) => {
    if (!cfg.origins.includes(e.origin)) return;
    const m = e.data as { type?: string; i?: number; step?: DriverStep; at?: number } | null;
    if (!m || m.type !== "replay:step" || !m.step || typeof m.i !== "number") return;
    let out: Omit<DriverAnswer, "type" | "i" | "url">;
    try {
      out = play(m.step, typeof m.at === "number" ? m.at : Date.now());
    } catch (err) {
      out = { ok: false, note: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200) };
    }
    post({ type: "replay:done", i: m.i, url: location.pathname + location.search, ...out });
  });

  const ready = () => post({ type: "replay:ready", url: location.pathname + location.search, title: document.title });
  if (document.readyState === "complete") ready();
  else window.addEventListener("load", ready, { once: true });
  // the page's own failures, so the player can show where the replay broke as the visit did
  window.addEventListener("error", (e) => post({ type: "replay:error", message: String(e.message ?? "").slice(0, 300), url: location.pathname }));
}
