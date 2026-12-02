"use client";

/*
 * A phone visit (R7). The app has no page to play in a frame, so its recording is drawn: the phone
 * at the user's screen size, the screen they were on, each tap as a ring where it landed, the app leaving and
 * coming back, and beside it the same steps, API calls and waterfalls as a web play. Nothing live is read: it is the
 * recording, step by step.
 */
import { useEffect, useState } from "react";
import { Icon } from "@/components/ui";
import { traceAction, type Trace } from "@/server/actions/replay";
import { Bar, Waterfall } from "./ReplayPlayer";
import { awayAt, clock, describe, frameScale, type PlayStep, screenAt, SPEEDS, type Speed, tapsNear, type Timeline, waitBefore } from "./timeline";

export function AppVisit({ session, timeline }: { session: string; timeline: Timeline }) {
  const { steps } = timeline;
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [trace, setTrace] = useState<{ step: PlayStep; t?: Trace; err?: string } | null>(null);

  // playing moves through the recording on its own clock (long pauses shortened, as in a web play)
  useEffect(() => {
    if (!playing) return;
    if (idx >= steps.length) {
      setPlaying(false);
      return;
    }
    const next = steps[idx] as PlayStep;
    const timer = setTimeout(() => setIdx((i) => i + 1), waitBefore(steps[idx - 1], next, speed));
    return () => clearTimeout(timer);
  }, [playing, idx, steps, speed]);

  const seek = (i: number) => setIdx(Math.max(0, Math.min(i, steps.length)));
  const showTrace = async (step: PlayStep) => {
    if (step.k !== "net" || !step.request) return;
    setTrace({ step });
    const r = await traceAction(step.request, session, step.at);
    setTrace(r.ok ? { step, t: r.trace } : { step, err: r.message });
  };

  const size = frameScale(timeline.viewport, { w: 300, h: 600 });
  const screen = screenAt(steps, idx);
  const away = awayAt(steps, idx);
  const taps = tapsNear(steps, idx);
  const current = steps[Math.max(0, idx - 1)];
  const latestError = [...steps.slice(0, idx)].reverse().find((s) => s.k === "error");
  const end = steps.at(-1)?.t ?? 0;
  const calls = steps.filter((s) => s.k === "net") as Extract<PlayStep, { k: "net" }>[];

  return (
    <div className="split ws">
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="row" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" className="btn sm lime" onClick={() => (idx >= steps.length ? (seek(0), setPlaying(true)) : setPlaying((p) => !p))} aria-label={playing ? "Pause" : "Play"}>
            <Icon name={playing ? "pause:fill" : "play:fill"} size={14} />
            {playing ? "Pause" : idx === 0 ? "Play" : idx >= steps.length ? "Again" : "Resume"}
          </button>
          <button type="button" className="btn sm line" onClick={() => seek(idx + 1)} disabled={idx >= steps.length} aria-label="Next step">
            <Icon name="skip-forward" size={14} />
            Step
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
          </span>
        </div>
        <Bar timeline={timeline} idx={idx} notes={{}} onSeek={seek} />
        <div style={{ display: "flex", justifyContent: "center" }}>
          <div
            role="img"
            aria-label={`The phone on ${screen}${away ? ", in the background" : ""}`}
            style={{ position: "relative", width: size.w * size.scale, height: size.h * size.scale, borderRadius: 28, border: "6px solid var(--fg)", background: away ? "var(--soft)" : "var(--bg)", overflow: "hidden" }}
          >
            <div className="mono" style={{ padding: "14px 14px 8px", fontSize: 12, borderBottom: "1px solid var(--line)" }}>
              <span className="mut">app</span> {screen}
            </div>
            {away ? (
              <p className="mut" style={{ textAlign: "center", marginTop: "40%" }}>
                In the background
              </p>
            ) : null}
            {latestError && latestError.k === "error" ? (
              <p className="mono" style={{ position: "absolute", left: 10, right: 10, bottom: 10, fontSize: 11, color: "var(--bad)", margin: 0 }}>
                {latestError.message}
              </p>
            ) : null}
            {taps.map((t) => (
              <span
                key={t.i}
                aria-hidden
                style={{ position: "absolute", left: t.x * size.scale - 14, top: t.y * size.scale - 14, width: 28, height: 28, borderRadius: 999, border: "3px solid var(--lime)", opacity: Math.max(0.15, 1 - t.age / 1_500) }}
              />
            ))}
          </div>
        </div>
        <p className="mono mut ell" style={{ fontSize: 11.5 }}>
          {size.w}×{size.h}
          {size.scale < 1 ? ` at ${Math.round(size.scale * 100)}%` : ""} · phone app build {timeline.build ?? "?"} · drawn from the recording (the app has no page to play)
        </p>
      </div>
      <div className="col" style={{ gap: 12, minWidth: 0 }}>
        <div className="card">
          <span className="k">Steps · {steps.length}</span>
          <ol className="col" style={{ gap: 2, listStyle: "none", padding: 0, margin: "8px 0 0", maxHeight: 360, overflow: "auto" }}>
            {steps.map((s) => {
              const tone = s.k === "error" ? "var(--bad)" : s.k === "net" && (s.status >= 400 || s.status === 0) ? "var(--amb)" : undefined;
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
                      {describe(s, timeline.site)}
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
      </div>
    </div>
  );
}
