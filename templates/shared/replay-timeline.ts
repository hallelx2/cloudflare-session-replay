/*
 * A recorded visit as a timeline the player walks (R4). Pure: both admins' players
 * (admin-next, the admin), their tests and the MCP read the same rules for which steps the page plays, how long to wait between them, and where the play starts.
 */
import type { ReplayChunk, ReplayStep } from "./replay";

/** A step in play order: its place, and its moment on the user's clock (epoch ms). */
export type PlayStep = ReplayStep & { i: number; at: number };

export type Timeline = {
  steps: PlayStep[];
  started: number;
  seed: number;
  viewport: { w: number; h: number; dpr: number } | null;
  site: string | null;
  build: string | null;
  /** Steps the page itself performs: route, tap, input, scroll, focus, key. The rest are shown beside the frame. */
  playable: number;
  errors: number;
};

/** The kinds the replay driver plays on the page. */
export const PLAYED = new Set(["route", "tap", "input", "scroll", "focus", "key"]);
export const isPlayed = (s: Pick<ReplayStep, "k">) => PLAYED.has(s.k);

/** A long pause in the visit (the user reading) is shortened to this at 1×, so a play never sits idle. */
export const IDLE_CAP_MS = 2_500;
export const SPEEDS = [1, 2, 4, 8] as const;
export type Speed = (typeof SPEEDS)[number];

/**
 * The visit's steps from its chunks, in order. A ring sent on an error and a full recording's sends can carry the same
 * step twice (the ring holds the last minutes); each step is kept once.
 */
export function timelineOf(chunks: readonly ReplayChunk[]): Timeline {
  const sorted = [...chunks].sort((a, b) => a.seq - b.seq);
  const first = sorted[0];
  const started = first?.started ?? 0;
  const seen = new Set<string>();
  const raw: ReplayStep[] = [];
  for (const c of sorted) {
    // a chunk that restarted its clock (a page reload in the same visit) is moved onto the first chunk's clock
    const shift = (c.started ?? started) - started;
    for (const s of c.steps ?? []) {
      const step = shift ? ({ ...s, t: s.t + shift } as ReplayStep) : s;
      const key = JSON.stringify(step);
      if (seen.has(key)) continue;
      seen.add(key);
      raw.push(step);
    }
  }
  raw.sort((a, b) => a.t - b.t);
  const steps = raw.map((s, i) => ({ ...s, i, at: started + s.t }) as PlayStep);
  const vp = sorted.find((c) => c.viewport)?.viewport ?? null;
  return {
    steps,
    started,
    seed: first?.seed ?? 0,
    viewport: vp && vp.w > 0 && vp.h > 0 ? vp : null,
    site: first?.site ?? null,
    build: sorted.find((c) => c.build)?.build ?? null,
    playable: steps.filter(isPlayed).length,
    errors: steps.filter((s) => s.k === "error").length,
  };
}

/** The page a play opens first: the visit's first route, else home. */
export function firstPath(steps: readonly PlayStep[]): string {
  const r = steps.find((s) => s.k === "route") as Extract<PlayStep, { k: "route" }> | undefined;
  return r?.path && r.path.startsWith("/") ? r.path : "/";
}

/** How long to wait before step `next`, after `prev`, at `speed`. Seeking plays with no wait. */
export function waitBefore(prev: PlayStep | undefined, next: PlayStep, speed: Speed, seeking = false): number {
  if (seeking || !prev) return 0;
  return Math.max(0, Math.min((next.t - prev.t) / speed, IDLE_CAP_MS / speed));
}

/** The frame's address for a play: the API's play url, with the seed and the first page. */
export function frameUrl(playUrl: string, seed: number, path: string): string {
  const u = new URL(playUrl);
  u.searchParams.set("seed", String(seed >>> 0));
  u.searchParams.set("path", path);
  return u.toString();
}

/** The frame shown at the user's size, scaled down to fit `box` (never up). */
export function frameScale(vp: { w: number; h: number } | null, box: { w: number; h: number }): { w: number; h: number; scale: number } {
  const w = vp?.w ?? 390;
  const h = vp?.h ?? 844;
  const scale = Math.min(1, box.w / w, box.h / h);
  return { w, h, scale: Math.max(0.2, Math.round(scale * 1000) / 1000) };
}

/** A step in words, for the list beside the frame. Never shows typed text: only its length was kept. */
export function describe(s: ReplayStep, site?: string | null): string {
  const app = site === "app";
  switch (s.k) {
    case "route":
      return `Opened ${s.path}`;
    case "tap":
      return s.sel ? `Tapped ${s.sel}` : `Tapped at ${s.x ?? "?"}, ${s.y ?? "?"}`;
    case "input":
      return s.checked !== undefined ? `${s.checked ? "Ticked" : "Unticked"} ${s.sel}` : s.value !== undefined ? `Chose ${s.value} in ${s.sel}` : `Typed ${s.len ?? 0} characters in ${s.sel}`;
    case "scroll":
      return `Scrolled to ${s.y}`;
    case "focus":
      return `Focused ${s.sel}`;
    case "key":
      return `Pressed ${s.key}`;
    case "resize":
      return `Screen ${s.w}×${s.h}`;
    case "visible":
      return app ? (s.on ? "Came back to the app" : "Left the app") : s.on ? "Came back to the tab" : "Left the tab";
    case "net":
      return `${s.method} ${s.path} → ${s.status || "failed"} in ${s.ms} ms`;
    case "error":
      return `Error: ${s.message}`;
  }
}

/** Where on the bar (0–1) a step sits. */
export const placeOf = (s: PlayStep, tl: Pick<Timeline, "steps" | "started">) => {
  const end = tl.steps.at(-1)?.t ?? 0;
  return end > 0 ? s.t / end : 0;
};

/** A clock reading as m:ss from the visit's start. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The UTC days a request's trace may be kept under: its own, then the day either side (a request near midnight). */
export function traceDays(at: number): string[] {
  const d = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return [...new Set([d(at), d(at - 60_000), d(at + 60_000)])];
}

/** A phone visit (R7): it has no page to play in a frame, so the admin draws its screens and taps instead. */
export const isAppVisit = (tl: Pick<Timeline, "site">) => tl.site === "app";

/** The screen the visit was on after its first `upto` steps ("/" before any). */
export function screenAt(steps: readonly PlayStep[], upto: number): string {
  for (let i = Math.min(upto, steps.length) - 1; i >= 0; i--) {
    const s = steps[i];
    if (s?.k === "route") return s.path;
  }
  return "/";
}

/** Whether the app was in the background after the first `upto` steps. */
export function awayAt(steps: readonly PlayStep[], upto: number): boolean {
  for (let i = Math.min(upto, steps.length) - 1; i >= 0; i--) {
    const s = steps[i];
    if (s?.k === "visible") return !s.on;
  }
  return false;
}

/** The taps at a point within `ms` before the step reached, newest last: drawn on the phone as fading rings. */
export function tapsNear(steps: readonly PlayStep[], upto: number, ms = 1_500): { x: number; y: number; age: number; i: number }[] {
  const last = steps[Math.min(upto, steps.length) - 1];
  if (!last) return [];
  const out: { x: number; y: number; age: number; i: number }[] = [];
  for (let i = Math.min(upto, steps.length) - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s || last.t - s.t > ms) break;
    if (s.k === "tap" && typeof s.x === "number" && typeof s.y === "number") out.unshift({ x: s.x, y: s.y, age: last.t - s.t, i: s.i });
  }
  return out;
}
