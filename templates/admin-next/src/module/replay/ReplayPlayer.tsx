"use client";

/*
 * The replay player (R4): a user's recorded visit played through our own site, at their screen
 * size, inside a frame on replay.example.com. The frame's driver plays each step on the real page and says what it
 * found; every API call the page makes is answered from the visit's recording, so nothing live is read or written.
 * Beside the frame: the steps, the API calls with their status and time, and a call's waterfall from its trace.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { traceAction, type Trace } from "@/server/actions/replay";
import { clock, describe, frameScale, frameUrl, firstPath, isPlayed, type PlayStep, placeOf, SPEEDS, type Speed, type Timeline, waitBefore } from "./timeline";

/** The origin the frame is served from; messages from anywhere else are ignored. */
export const REPLAY_ORIGIN = "https://replay.example.com";
/** A step the page has not answered in this long is marked and passed, so one dead step never stalls the play. */
const STEP_TIMEOUT_MS = 5_000;

type Note = { ok: boolean; note?: string; url?: string };
type FrameMsg = { type: "replay:ready" | "replay:done" | "replay:error"; i?: number; ok?: boolean; note?: string; url?: string; navigating?: boolean; message?: string; title?: string };

export function ReplayPlayer({ session, timeline, playUrl, until }: { session: string; timeline: Timeline; playUrl: string; until: number }) {
  const { steps } = timeline;
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [ready, setReady] = useState(false);
  const [seekTo, setSeekTo] = useState<number | null>(null);
  const [reload, setReload] = useState(0);
  const [notes, setNotes] = useState<Record<number, Note>>({});
  const [frameErrors, setFrameErrors] = useState<{ at: number; message: string; url: string }[]>([]);
  const [url, setUrl] = useState<string>("");
  const [trace, setTrace] = useState<{ step: PlayStep; t?: Trace; err?: string } | null>(null);
  const [box, setBox] = useState({ w: 420, h: 760 });
  const frame = useRef<HTMLIFrameElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const waiting = useRef<{ i: number; timer: ReturnType<typeof setTimeout> } | null>(null);

  const src = useMemo(() => frameUrl(playUrl, timeline.seed, firstPath(steps)), [playUrl, timeline.seed, steps]);
  const size = frameScale(timeline.viewport, box);
  const ended = Date.now() > until;

  // the frame's box: the column's width, the window's height
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: Math.max(420, window.innerHeight - 220) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const advance = useCallback((i: number, note: Note) => {
    if (waiting.current?.i === i) {
      clearTimeout(waiting.current.timer);
      waiting.current = null;
    }
    setNotes((n) => ({ ...n, [i]: note }));
    setIdx((x) => (x === i ? i + 1 : x));
  }, []);

  // what the frame says
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== REPLAY_ORIGIN || e.source !== frame.current?.contentWindow) return;
      const m = e.data as FrameMsg | null;
      if (!m || typeof m.type !== "string") return;
      if (m.type === "replay:ready") {
        setReady(true);
        if (m.url) setUrl(m.url);
      } else if (m.type === "replay:error") {
        setFrameErrors((x) => [...x.slice(-49), { at: Date.now(), message: String(m.message ?? ""), url: String(m.url ?? "") }]);
      } else if (m.type === "replay:done" && typeof m.i === "number") {
        if (m.url) setUrl(m.url);
        if (m.navigating) setReady(false);
        advance(m.i, { ok: !!m.ok, note: m.note, url: m.url });
      }
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [advance]);

  // the play: one step at a time, each after the visit's own pause (shortened when long), none while the page loads
  useEffect(() => {
    const active = playing || seekTo !== null;
    if (!active || !ready || waiting.current || idx >= steps.length) {
      if (idx >= steps.length) setPlaying(false);
      return;
    }
    if (seekTo !== null && idx >= seekTo) {
      setSeekTo(null);
      return;
    }
    const step = steps[idx] as PlayStep;
    const seeking = seekTo !== null;
    const delay = waitBefore(steps[idx - 1], step, speed, seeking);
    const timer = setTimeout(() => {
      if (!isPlayed(step)) {
        // calls, errors and screen changes are shown, not played: the page makes its own calls
        advance(step.i, { ok: true });
        return;
      }
      const win = frame.current?.contentWindow;
      if (!win) return;
      waiting.current = { i: step.i, timer: setTimeout(() => advance(step.i, { ok: false, note: "the page did not answer this step" }), STEP_TIMEOUT_MS) };
      win.postMessage({ type: "replay:step", i: step.i, step, at: step.at }, REPLAY_ORIGIN);
    }, delay);
    return () => clearTimeout(timer);
  }, [playing, seekTo, ready, idx, steps, speed, advance]);

  /** Go to step `to`: forward plays the steps between at once; back starts the visit again and plays up to it. */
  const seek = (to: number) => {
    const target = Math.max(0, Math.min(steps.length, to));
    setPlaying(false);
    if (waiting.current) {
      clearTimeout(waiting.current.timer);
      waiting.current = null;
    }
    if (target >= idx) {
      setSeekTo(target);
      return;
    }
    setNotes({});
    setFrameErrors([]);
    setReady(false);
    setIdx(0);
    setReload((r) => r + 1);
    setSeekTo(target > 0 ? target : null);
  };

  const showTrace = async (step: PlayStep) => {
    if (step.k !== "net" || !step.request) return;
    setTrace({ step });
    const r = await traceAction(step.request, session, step.at);
    setTrace(r.ok ? { step, t: r.trace } : { step, err: r.message });
  };

  const current = steps[Math.max(0, idx - 1)];
  const end = steps.at(-1)?.t ?? 0;
  const failed = Object.values(notes).filter((n) => !n.ok).length;
  const calls = steps.filter((s) => s.k === "net") as Extract<PlayStep, { k: "net" }>[];

  return (
    <div className="split ws">
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="row" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" className="btn sm lime" onClick={() => setPlaying((p) => !p)} disabled={ended || idx >= steps.length} aria-label={playing ? "Pause" : "Play"}>
            <Icon name={playing ? "pause:fill" : "play:fill"} size={14} />
            {playing ? "Pause" : idx === 0 ? "Play" : "Resume"}
          </button>
          <button type="button" className="btn sm line" onClick={() => seek(idx + 1)} disabled={ended || idx >= steps.length} aria-label="Next step">
            <Icon name="skip-forward" size={14} />
            Step
          </button>
          <button type="button" className="btn sm line" onClick={() => seek(0)} disabled={ended} aria-label="Start again">
            <Icon name="arrow-counter-clockwise" size={14} />
            Again
          </button>
          <div className="seg" role="group" aria-label="Speed">
            {SPEEDS.map((s) => (
              <button key={s} type="button" className={speed === s ? "on" : ""} onClick={() => setSpeed(s)}>
                {s}×
              </button>
            ))}
          </div>
          <span className="mono mut grow" style={{ textAlign: "right", fontSize: 12 }}>
            {clock(current?.t ?? 0)} / {clock(end)} · step {Math.min(idx, steps.length)} of {steps.length}
            {ready ? "" : " · loading"}
          </span>
        </div>
        <Bar timeline={timeline} idx={idx} notes={notes} onSeek={seek} />
        {ended ? <p className="mut">This play has ended (plays last two hours). Open the visit again to play it.</p> : null}
        <div ref={holder} style={{ display: "flex", justifyContent: "center" }}>
          <div style={{ width: size.w * size.scale, height: size.h * size.scale, overflow: "hidden", borderRadius: 18, border: "1px solid var(--line)", background: "var(--soft)" }}>
            <iframe
              key={reload}
              ref={frame}
              src={src}
              title={`Replay of visit ${session}`}
              width={size.w}
              height={size.h}
              sandbox="allow-scripts allow-same-origin allow-forms"
              referrerPolicy="no-referrer"
              style={{ border: 0, transform: `scale(${size.scale})`, transformOrigin: "0 0", display: "block" }}
            />
          </div>
        </div>
        <p className="mono mut ell" style={{ fontSize: 11.5 }}>
          {url || firstPath(steps)} · {size.w}×{size.h}
          {size.scale < 1 ? ` at ${Math.round(size.scale * 100)}%` : ""} · recorded on {timeline.site ?? "?"} build {timeline.build ?? "?"}
          {" · plays on today's build of the site"}
        </p>
      </div>
      <div className="col" style={{ gap: 12, minWidth: 0 }}>
        <div className="card">
          <span className="k">
            Steps · {timeline.playable} played on the page{failed ? ` · ${failed} not found on this build` : ""}
          </span>
          <ol className="col" style={{ gap: 2, listStyle: "none", padding: 0, margin: "8px 0 0", maxHeight: 360, overflow: "auto" }}>
            {steps.map((s) => {
              const n = notes[s.i];
              const tone = s.k === "error" || (n && !n.ok) ? "var(--bad)" : s.k === "net" && s.status >= 400 ? "var(--amb)" : undefined;
              return (
                <li key={s.i}>
                  <button
                    type="button"
                    className={`alrow${s.i === idx - 1 ? " sel" : ""}`}
                    style={{ gridTemplateColumns: "44px minmax(0,1fr) auto", padding: "6px 8px", opacity: s.i < idx ? 1 : 0.6 }}
                    onClick={() => (s.k === "net" && s.request ? showTrace(s) : seek(s.i + 1))}
                  >
                    <span className="mono mut" style={{ fontSize: 11.5 }}>
                      {clock(s.t)}
                    </span>
                    <span className="ell" style={{ color: tone }}>
                      {describe(s)}
                      {n?.note ? <small style={{ display: "block" }}>{n.note}</small> : null}
                    </span>
                    {s.k === "net" && s.request ? <Icon name="chart-bar-horizontal" size={14} /> : null}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
        <div className="card">
          <span className="k">
            API calls · {calls.length} · {calls.filter((c) => c.status >= 500 || c.status === 0).length} failed
          </span>
          {trace ? <Waterfall step={trace.step} trace={trace.t} err={trace.err} onClose={() => setTrace(null)} /> : <p className="mut">Pick a call in the steps to see what the API did for it.</p>}
        </div>
        {frameErrors.length ? (
          <div className="card">
            <span className="k">Errors on this play</span>
            {frameErrors.map((e) => (
              <p key={`${e.at}${e.message}`} className="mono" style={{ fontSize: 11.5, color: "var(--bad)", margin: "4px 0" }}>
                {e.url}: {e.message}
              </p>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The visit as a bar: where each step sits, routes and errors marked, what has played filled. Click to seek. */
export function Bar({ timeline, idx, notes, onSeek }: { timeline: Timeline; idx: number; notes: Record<number, Note>; onSeek: (i: number) => void }) {
  const { steps } = timeline;
  const done = idx > 0 ? placeOf(steps[Math.min(idx, steps.length) - 1] as PlayStep, timeline) : 0;
  const pick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    const end = steps.at(-1)?.t ?? 0;
    const i = steps.findIndex((s) => s.t >= f * end);
    onSeek(i < 0 ? steps.length : i + 1);
  };
  return (
    <div role="slider" aria-label="Where in the visit" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={idx} tabIndex={0} onClick={pick} onKeyDown={(e) => (e.key === "ArrowRight" ? onSeek(idx + 1) : e.key === "ArrowLeft" ? onSeek(idx - 1) : undefined)} style={{ position: "relative", height: 22, cursor: "pointer" }}>
      <div style={{ position: "absolute", left: 0, right: 0, top: 9, height: 4, borderRadius: 2, background: "var(--soft)" }} />
      <div style={{ position: "absolute", left: 0, width: `${done * 100}%`, top: 9, height: 4, borderRadius: 2, background: "var(--lime)" }} />
      {steps
        .filter((s) => s.k === "route" || s.k === "error" || notes[s.i]?.ok === false)
        .map((s) => (
          <span key={s.i} title={describe(s)} style={{ position: "absolute", left: `calc(${placeOf(s, timeline) * 100}% - 3px)`, top: s.k === "route" ? 5 : 3, width: 6, height: s.k === "route" ? 12 : 16, borderRadius: 3, background: s.k === "route" ? "var(--indigo-s)" : "var(--bad)" }} />
        ))}
    </div>
  );
}

const KIND_TONE: Record<string, string> = { d1: "var(--lime)", fetch: "var(--amb)", r2: "var(--indigo-s)", do: "var(--muted)", service: "var(--fg)" };

/** One call's waterfall: every D1 statement and outbound call on the request's own clock. */
export function Waterfall({ step, trace, err, onClose }: { step: PlayStep; trace?: Trace; err?: string; onClose: () => void }) {
  const head = step.k === "net" ? `${step.method} ${step.path}` : "";
  return (
    <div className="col" style={{ gap: 6, marginTop: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <b className="ell grow">{head}</b>
        <button type="button" className="btn xs ghost" onClick={onClose} aria-label="Close the waterfall">
          <Icon name="x" size={12} />
        </button>
      </div>
      {err ? <p className="mut">{err}</p> : null}
      {!trace && !err ? <p className="mut">Loading the trace…</p> : null}
      {trace ? (
        <>
          <p className="mono mut" style={{ fontSize: 11.5 }}>
            {trace.route} · HTTP {trace.status} · {trace.ms} ms · {trace.spans.length} spans
            {trace.dropped ? ` (+${trace.dropped} not kept)` : ""}
          </p>
          {trace.error ? (
            <pre className="mono" style={{ fontSize: 11, whiteSpace: "pre-wrap", color: "var(--bad)", margin: 0 }}>
              {trace.error.message}
            </pre>
          ) : null}
          <div className="col" style={{ gap: 3, maxHeight: 320, overflow: "auto" }}>
            {trace.spans.map((s, i) => {
              const total = Math.max(1, trace.ms);
              return (
                <div key={`${i}${s.at}`} title={s.name} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 54px", gap: 6, alignItems: "center", fontSize: 11.5 }}>
                  <div style={{ position: "relative", height: 18 }}>
                    <span style={{ position: "absolute", left: `${(s.at / total) * 100}%`, width: `max(2px, ${(s.ms / total) * 100}%)`, top: 3, height: 12, borderRadius: 3, background: s.error ? "var(--bad)" : KIND_TONE[s.kind] }} />
                    <span className="ell mono" style={{ position: "absolute", left: 4, right: 0, top: 1, mixBlendMode: "difference", color: "var(--bg)" }}>
                      {s.kind} {s.name}
                      {s.rowsRead != null ? ` · ${s.rowsRead} rows` : ""}
                    </span>
                  </div>
                  <span className="mono mut" style={{ textAlign: "right" }}>
                    {s.ms} ms
                  </span>
                </div>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
