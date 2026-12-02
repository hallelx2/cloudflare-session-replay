/*
 * The replay player without React (R4, R7): the same player as admin-next's ReplayPlayer and AppVisit, for a plain HTML
 * admin page. Bundle it with the shared timeline (`Bun.build({ entrypoints: ["admin/replay-player.ts"], format: "iife" })`)
 * into a script the page loads, and test that the bundle is current.
 *
 * A web visit plays in a frame on replay.example.com: the frame's driver plays each step on the real page and says what
 * it found, and every API call the page makes is answered from the visit's recording. A phone visit (R7) has no page:
 * it is drawn, screen by screen, with each tap as a ring. Beside either: the steps, the API calls, and a call's
 * waterfall from its trace.
 */
import { awayAt, clock, describe, frameScale, frameUrl, firstPath, isPlayed, type PlayStep, placeOf, screenAt, SPEEDS, type Speed, tapsNear, type Timeline, traceDays, waitBefore } from "../shared/replay-timeline";

import { REPLAY_ORIGIN } from "../shared/replay";

/** The frame is served from REPLAY_ORIGIN; messages from anywhere else are ignored. */
export { REPLAY_ORIGIN };
/** A step the page has not answered in this long is marked and passed, so one dead step never stalls the play. */
const STEP_TIMEOUT_MS = 5_000;

type Note = { ok: boolean; note?: string; url?: string };
type FrameMsg = { type?: string; i?: number; ok?: boolean; note?: string; url?: string; navigating?: boolean; message?: string };
type TraceSpan = { kind: string; name: string; at: number; ms: number; rowsRead?: number; error?: string };
type Trace = { route: string; status: number; ms: number; error?: { message: string }; spans: TraceSpan[]; dropped: number };
type Got = { ok: boolean; status: number; data: unknown; message: string };
type Live = { get(path: string): Promise<Got> };
type Kit = { esc(s: unknown): string; I(name: string): string };

export type VisitPage = { session: string; timeline: Timeline; play: { url: string; until: number } | null; playError?: string | null };

const net = (s: PlayStep): s is Extract<PlayStep, { k: "net" }> => s.k === "net";

/** One call's waterfall, as HTML: every D1 statement and outbound call on the request's own clock. */
export function waterfallHtml(kit: Kit, step: PlayStep, trace: Trace | null, err: string | null): string {
  const { esc, I } = kit;
  const head = net(step) ? `${step.method} ${step.path}` : "";
  let body = "";
  if (err) body = `<p class="rp-wf-sub">${esc(err)}</p>`;
  else if (!trace) body = `<p class="rp-wf-sub">Loading the trace…</p>`;
  else {
    const total = Math.max(1, trace.ms);
    const rows = trace.spans
      .map((s) => {
        const left = (s.at / total) * 100;
        const width = (s.ms / total) * 100;
        const kind = s.error ? "err" : ["d1", "fetch", "r2"].includes(s.kind) ? s.kind : "";
        const label = `${s.kind} ${s.name}${s.rowsRead != null ? ` · ${s.rowsRead} rows` : ""}`;
        return `<div class="rp-wf-row" title="${esc(s.name)}"><div class="rp-wf-lane"><i class="${kind}" style="left:${left.toFixed(2)}%;width:max(2px, ${width.toFixed(2)}%)"></i><span>${esc(label)}</span></div><span class="ms">${esc(s.ms)} ms</span></div>`;
      })
      .join("");
    body = `<p class="rp-wf-sub">${esc(trace.route)} · HTTP ${esc(trace.status)} · ${esc(trace.ms)} ms · ${trace.spans.length} spans${trace.dropped ? ` (+${trace.dropped} not kept)` : ""}</p>${trace.error ? `<pre>${esc(trace.error.message)}</pre>` : ""}<div class="rp-wf-rows">${rows}</div>`;
  }
  return `<div class="rp-wf"><div class="rp-wf-head"><b>${esc(head)}</b><button type="button" class="btn ghost sm" data-act="close-trace" aria-label="Close the waterfall">${I("x")}</button></div>${body}</div>`;
}

/** The trace for a call, trying each day it may be filed under. */
export async function traceFor(live: Live, request: string, session: string, at: number): Promise<{ trace: Trace } | { message: string }> {
  for (const day of traceDays(at)) {
    const r = await live.get(`/admin/traces/${encodeURIComponent(request)}?day=${encodeURIComponent(day)}&session=${encodeURIComponent(session)}`);
    if (r.ok && r.data) return { trace: r.data as Trace };
    if (r.status !== 404) return { message: r.message || "The trace could not be read." };
  }
  return { message: "No trace kept for this request: it was quick and fine, so only its summary was logged." };
}

/** The step list's rows. */
export function stepsHtml(kit: Kit, tl: Timeline, idx: number, notes: Record<number, Note>): string {
  const { esc, I } = kit;
  return tl.steps
    .map((s) => {
      const n = notes[s.i];
      const tone = s.k === "error" || (n && !n.ok) ? " bad" : net(s) && (s.status >= 400 || s.status === 0) ? " warn" : "";
      const later = s.i >= idx ? " later" : "";
      const trace = net(s) && s.request ? I("chart-bar") : "";
      return `<li><button type="button" class="rp-step${tone}${later}" data-step="${s.i}" aria-current="${s.i === idx - 1}"><span class="t">${clock(s.t)}</span><span>${esc(describe(s, tl.site))}${n?.note ? `<small>${esc(n.note)}</small>` : ""}</span>${trace}</button></li>`;
    })
    .join("");
}

/** The bar: where each step sits, routes and errors marked, what has played filled. */
export function barHtml(tl: Timeline, idx: number, notes: Record<number, Note>): string {
  const { steps } = tl;
  const done = idx > 0 ? placeOf(steps[Math.min(idx, steps.length) - 1] as PlayStep, tl) : 0;
  const marks = steps
    .filter((s) => s.k === "route" || s.k === "error" || notes[s.i]?.ok === false)
    .map((s) => `<span class="mark${s.k === "route" ? "" : " err"}" style="left:calc(${(placeOf(s, tl) * 100).toFixed(2)}% - 3px)"></span>`)
    .join("");
  return `<div class="track"></div><div class="done" style="width:${(done * 100).toFixed(2)}%"></div>${marks}`;
}

/** Mount the player in `root`. Returns a stop function (used by tests). */
export function mount(root: HTMLElement, page: VisitPage, live: Live, kit: Kit): () => void {
  const { esc, I } = kit;
  const tl = page.timeline;
  const { steps } = tl;
  const app = tl.site === "app";
  const st = {
    idx: 0,
    playing: false,
    speed: 1 as Speed,
    ready: app,
    seekTo: null as number | null,
    notes: {} as Record<number, Note>,
    frameErrors: [] as { at: number; message: string; url: string }[],
    url: "",
    trace: null as { step: PlayStep; t: Trace | null; err: string | null } | null,
    waiting: null as { i: number; timer: ReturnType<typeof setTimeout> } | null,
    tick: null as ReturnType<typeof setTimeout> | null,
  };
  const ended = () => !app && (!page.play || Date.now() > page.play.until);
  const calls = steps.filter(net);
  const failedCalls = calls.filter((c) => c.status >= 500 || c.status === 0).length;
  const end = steps.at(-1)?.t ?? 0;

  root.innerHTML = `<div class="rp-play">
    <section class="rp-stage" aria-label="The visit">
      <div class="rp-ctl">
        <button type="button" class="btn pri sm" data-act="play"></button>
        <button type="button" class="btn line sm" data-act="step" aria-label="Next step">${I("caret-right")}Step</button>
        <button type="button" class="btn line sm" data-act="again" aria-label="Start again">${I("arrow-clockwise")}Again</button>
        <div class="seg" role="group" aria-label="Speed">${SPEEDS.map((s) => `<button type="button" data-speed="${s}">${s}×</button>`).join("")}</div>
        <span class="rp-clock" data-el="clock"></span>
      </div>
      <div class="rp-bar" role="slider" aria-label="Where in the visit" aria-valuemin="0" aria-valuemax="${steps.length}" tabindex="0" data-el="bar"></div>
      <p class="rp-note" data-el="ended" hidden>This play has ended (plays last two hours). Open the visit again to play it.</p>
      <div class="rp-frame-box" data-el="holder"></div>
      <p class="rp-foot" data-el="foot"></p>
    </section>
    <div class="rp-side-col">
      <section class="rp-card" aria-label="Steps"><h3>Steps</h3><span class="k" data-el="steps-k"></span><ol class="rp-steps" data-el="steps"></ol></section>
      <section class="rp-card" aria-label="API calls"><h3>API calls</h3><span class="k">${calls.length} · ${failedCalls} failed</span><div data-el="trace"><p class="rp-wf-sub">Pick a call in the steps to see what the API did for it.</p></div></section>
      <section class="rp-card rp-errs" aria-label="Errors on this play" data-el="errs" hidden><h3>Errors on this play</h3><div data-el="errs-list"></div></section>
    </div>
  </div>`;
  const $ = (sel: string) => root.querySelector(sel) as HTMLElement;
  const el = (name: string) => $(`[data-el="${name}"]`);

  // the stage: a frame for a web visit, a drawn phone for an app visit
  let frame: HTMLIFrameElement | null = null;
  let phone: HTMLElement | null = null;
  const holder = el("holder");
  const boxOf = () => (app ? { w: 300, h: 600 } : { w: Math.max(280, holder.clientWidth), h: Math.max(420, window.innerHeight - 260) });
  const size = () => frameScale(tl.viewport, boxOf());
  const src = page.play ? frameUrl(page.play.url, tl.seed, firstPath(steps)) : "";
  const buildStage = () => {
    const z = size();
    if (app) {
      holder.innerHTML = `<div class="rp-phone" role="img" style="width:${z.w * z.scale}px;height:${z.h * z.scale}px"></div>`;
      phone = holder.firstElementChild as HTMLElement;
      return;
    }
    holder.innerHTML = `<div class="rp-frame" style="width:${z.w * z.scale}px;height:${z.h * z.scale}px"><iframe title="${esc(`Replay of visit ${page.session}`)}" width="${z.w}" height="${z.h}" sandbox="allow-scripts allow-same-origin allow-forms" referrerpolicy="no-referrer" style="transform:scale(${z.scale})"></iframe></div>`;
    frame = holder.querySelector("iframe");
    if (frame && src && !ended()) frame.src = src;
  };
  buildStage();

  const draw = () => {
    const current = steps[Math.max(0, st.idx - 1)];
    const playBtn = $('[data-act="play"]') as HTMLButtonElement;
    const atEnd = st.idx >= steps.length;
    playBtn.innerHTML = `${I(st.playing ? "pause-fill" : "play-fill")}${st.playing ? "Pause" : st.idx === 0 || atEnd ? "Play" : "Resume"}`;
    playBtn.setAttribute("aria-label", st.playing ? "Pause" : "Play");
    playBtn.disabled = ended() || (!app && atEnd);
    ($('[data-act="step"]') as HTMLButtonElement).disabled = ended() || atEnd;
    ($('[data-act="again"]') as HTMLButtonElement).disabled = ended();
    for (const b of root.querySelectorAll<HTMLButtonElement>("[data-speed]")) b.classList.toggle("on", Number(b.dataset.speed) === st.speed);
    el("clock").textContent = `${clock(current?.t ?? 0)} / ${clock(end)} · step ${Math.min(st.idx, steps.length)} of ${steps.length}${st.ready ? "" : " · loading"}`;
    const bar = el("bar");
    bar.innerHTML = barHtml(tl, st.idx, st.notes);
    bar.setAttribute("aria-valuenow", String(st.idx));
    el("ended").hidden = !ended();
    const failed = Object.values(st.notes).filter((n) => !n.ok).length;
    el("steps-k").textContent = app ? `${steps.length} from the recording` : `${tl.playable} played on the page${failed ? ` · ${failed} not found on this build` : ""}`;
    const list = el("steps");
    const top = list.scrollTop;
    list.innerHTML = stepsHtml(kit, tl, st.idx, st.notes);
    list.scrollTop = top;
    list.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
    const z = size();
    const pct = z.scale < 1 ? ` at ${Math.round(z.scale * 100)}%` : "";
    el("foot").textContent = app
      ? `${z.w}×${z.h}${pct} · phone app build ${tl.build ?? "?"} · drawn from the recording (the app has no page to play)`
      : `${st.url || firstPath(steps)} · ${z.w}×${z.h}${pct} · recorded on ${tl.site ?? "?"} build ${tl.build ?? "?"} · plays on today's build of the site`;
    if (phone) {
      const away = awayAt(steps, st.idx);
      const screen = screenAt(steps, st.idx);
      const err = [...steps.slice(0, st.idx)].reverse().find((s) => s.k === "error");
      phone.classList.toggle("away", away);
      phone.setAttribute("aria-label", `The phone on ${screen}${away ? ", in the background" : ""}`);
      phone.innerHTML =
        `<div class="bar"><span>app</span> ${esc(screen)}</div>` +
        (away ? `<p class="bg">In the background</p>` : "") +
        (err && err.k === "error" ? `<p class="err">${esc(err.message)}</p>` : "") +
        tapsNear(steps, st.idx)
          .map((t) => `<span class="tap" aria-hidden="true" style="left:${t.x * z.scale - 14}px;top:${t.y * z.scale - 14}px;opacity:${Math.max(0.15, 1 - t.age / 1_500)}"></span>`)
          .join("");
    }
    const errs = el("errs");
    errs.hidden = !st.frameErrors.length;
    el("errs-list").innerHTML = st.frameErrors.map((e) => `<p>${esc(e.url)}: ${esc(e.message)}</p>`).join("");
    el("trace").innerHTML = st.trace ? waterfallHtml(kit, st.trace.step, st.trace.t, st.trace.err) : `<p class="rp-wf-sub">Pick a call in the steps to see what the API did for it.</p>`;
  };

  const advance = (i: number, note: Note) => {
    if (st.waiting?.i === i) {
      clearTimeout(st.waiting.timer);
      st.waiting = null;
    }
    st.notes[i] = note;
    if (st.idx === i) st.idx = i + 1;
    schedule();
  };

  /** The play: one step at a time, each after the visit's own pause (shortened when long), none while the page loads. */
  function schedule() {
    if (st.tick) clearTimeout(st.tick);
    st.tick = null;
    const active = st.playing || st.seekTo !== null;
    if (st.idx >= steps.length) st.playing = false;
    if (st.seekTo !== null && st.idx >= st.seekTo) st.seekTo = null;
    draw();
    if (!active || !st.ready || st.waiting || st.idx >= steps.length || (!st.playing && st.seekTo === null)) return;
    const step = steps[st.idx] as PlayStep;
    const seeking = st.seekTo !== null;
    st.tick = setTimeout(() => {
      st.tick = null;
      if (app || !isPlayed(step)) {
        // a phone visit is drawn; calls, errors and screen changes are shown, not played (the page makes its own calls)
        st.idx = Math.max(st.idx, step.i + 1);
        if (!app) st.notes[step.i] = { ok: true };
        schedule();
        return;
      }
      const win = frame?.contentWindow;
      if (!win) return;
      st.waiting = { i: step.i, timer: setTimeout(() => advance(step.i, { ok: false, note: "the page did not answer this step" }), STEP_TIMEOUT_MS) };
      win.postMessage({ type: "replay:step", i: step.i, step, at: step.at }, REPLAY_ORIGIN);
    }, waitBefore(steps[st.idx - 1], step, st.speed, seeking));
  }

  /** Go to step `to`: forward plays the steps between at once; back starts the visit again and plays up to it. */
  const seek = (to: number) => {
    const target = Math.max(0, Math.min(steps.length, to));
    st.playing = false;
    if (st.waiting) {
      clearTimeout(st.waiting.timer);
      st.waiting = null;
    }
    if (app) {
      st.idx = target;
      st.seekTo = null;
      schedule();
      return;
    }
    if (target >= st.idx) {
      st.seekTo = target;
      schedule();
      return;
    }
    st.notes = {};
    st.frameErrors = [];
    st.ready = false;
    st.idx = 0;
    st.seekTo = target > 0 ? target : null;
    buildStage();
    schedule();
  };

  const showTrace = async (step: PlayStep) => {
    if (!net(step) || !step.request) return;
    st.trace = { step, t: null, err: null };
    draw();
    const r = await traceFor(live, step.request, page.session, step.at);
    if (st.trace?.step !== step) return;
    st.trace = "trace" in r ? { step, t: r.trace, err: null } : { step, t: null, err: r.message };
    draw();
  };

  const onMessage = (e: MessageEvent) => {
    if (e.origin !== REPLAY_ORIGIN || !frame || e.source !== frame.contentWindow) return;
    const m = e.data as FrameMsg | null;
    if (!m || typeof m.type !== "string") return;
    if (m.type === "replay:ready") {
      st.ready = true;
      if (m.url) st.url = m.url;
      schedule();
    } else if (m.type === "replay:error") {
      st.frameErrors = [...st.frameErrors.slice(-49), { at: Date.now(), message: String(m.message ?? ""), url: String(m.url ?? "") }];
      draw();
    } else if (m.type === "replay:done" && typeof m.i === "number") {
      if (m.url) st.url = m.url;
      if (m.navigating) st.ready = false;
      advance(m.i, { ok: !!m.ok, note: m.note, url: m.url });
    }
  };
  window.addEventListener("message", onMessage);

  const onClick = (e: Event) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-act],[data-speed],[data-step]");
    if (!t) return;
    if (t.dataset.speed) {
      st.speed = Number(t.dataset.speed) as Speed;
      schedule();
    } else if (t.dataset.step) {
      const s = steps[Number(t.dataset.step)];
      if (s && net(s) && s.request) void showTrace(s);
      else if (s) seek(s.i + 1);
    } else if (t.dataset.act === "play") {
      if (app && st.idx >= steps.length) st.idx = 0;
      st.playing = !st.playing;
      schedule();
    } else if (t.dataset.act === "step") seek(st.idx + 1);
    else if (t.dataset.act === "again") seek(0);
    else if (t.dataset.act === "close-trace") {
      st.trace = null;
      draw();
    }
  };
  root.addEventListener("click", onClick);

  const bar = el("bar");
  const onBar = (e: MouseEvent) => {
    const r = bar.getBoundingClientRect();
    const f = (e.clientX - r.left) / Math.max(1, r.width);
    const i = steps.findIndex((s) => s.t >= f * end);
    seek(i < 0 ? steps.length : i + 1);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight") seek(st.idx + 1);
    else if (e.key === "ArrowLeft") seek(st.idx - 1);
  };
  bar.addEventListener("click", onBar);
  bar.addEventListener("keydown", onKey);

  // the frame follows the column's width
  let ro: ResizeObserver | null = null;
  if (!app && typeof ResizeObserver !== "undefined") {
    let last = holder.clientWidth;
    ro = new ResizeObserver(() => {
      if (Math.abs(holder.clientWidth - last) < 24) return;
      last = holder.clientWidth;
      const z = size();
      const box = holder.firstElementChild as HTMLElement | null;
      if (box && frame) {
        box.style.width = `${z.w * z.scale}px`;
        box.style.height = `${z.h * z.scale}px`;
        frame.style.transform = `scale(${z.scale})`;
      }
    });
    ro.observe(holder);
  }

  draw();
  return () => {
    window.removeEventListener("message", onMessage);
    root.removeEventListener("click", onClick);
    bar.removeEventListener("click", onBar);
    bar.removeEventListener("keydown", onKey);
    ro?.disconnect();
    if (st.tick) clearTimeout(st.tick);
    if (st.waiting) clearTimeout(st.waiting.timer);
  };
}

declare global {
  interface Window {
    ReplayVisit?: { mount: typeof mount };
  }
}
if (typeof window !== "undefined") window.ReplayVisit = { mount };
