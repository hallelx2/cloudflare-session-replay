"use client";

import { JOURNEY_STAGE_LABELS, type JourneyMoment, type JourneyStage, type UserJourney } from "@app/shared";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { setStored, useStored } from "@/lib/stored";
import type { Designed } from "./designed";

const Z_MIN = 0.4;
const Z_MAX = 1.3;
/** The map's grid: a column per moment, a lane per stage, a band of days on top, the lane names on the left. */
const COL = 178;
const NODE_W = 152;
const NODE_H = 78;
const LANE = 104;
const TOP = 46;
const LEFT = 150;
/** The lane names never get narrower than this on screen, whatever the zoom. */
const NAMES_MIN = 116;
/** A gap longer than this between two moments gets its own space and a label on the arrow. */
const AWAY_MS = 2 * 86_400_000;
const AWAY_W = 70;

const STAGE_ICON: Record<JourneyStage, string> = {
  arrived: "door-open:fill",
  signup: "user-plus:fill",
  onboarding: "list-checks:fill",
  plan: "currency-ngn:fill",
  study: "books:fill",
  ai: "sparkle:fill",
  together: "users-three:fill",
  voice: "chat-circle-text:fill",
  account: "user-gear:fill",
  messages: "envelope-simple:fill",
  signals: "warning:fill",
};

/** Lane names short enough for the left edge at any zoom. */
const LANE_NAME: Record<JourneyStage, string> = {
  arrived: "Arrived",
  signup: "Signed up",
  onboarding: "Onboarding",
  plan: "Paying",
  study: "Studying",
  ai: "Assistant, Roleplay",
  together: "Groups",
  voice: "Their voice",
  account: "Account",
  messages: "We sent",
  signals: "Errors",
};

const WAT = "UTC";
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: WAT });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: WAT });
const fmtFull = (iso: string) => new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: WAT });
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: WAT });
const span = (ms: number) => {
  const d = Math.floor(ms / 86_400_000);
  if (d >= 1) return `${d} ${d === 1 ? "day" : "days"}`;
  const h = Math.floor(ms / 3_600_000);
  if (h >= 1) return `${h} h`;
  return `${Math.max(1, Math.round(ms / 60_000))} min`;
};

const REF: Record<NonNullable<JourneyMoment["ref"]>["type"], (id: string) => [string, string]> = {
  checkout: (id) => [`/payments?q=${encodeURIComponent(id)}&c=${encodeURIComponent(id)}`, "Open the payment"],
  thread: (id) => [`/assistant/chats?id=${encodeURIComponent(id)}`, "Read the Assistant chat"],
  roleplay: (id) => [`/roleplay/sessions?s=${encodeURIComponent(id)}`, "Open the Roleplay session"],
  group: (id) => [`/groups?g=${encodeURIComponent(id)}`, "Open the group"],
  report: (id) => [`/reports?status=all&id=${encodeURIComponent(id)}`, "Open the report"],
  review: (id) => [`/reviews?sel=${encodeURIComponent(id)}`, "Open the review"],
  submission: (id) => [`/submissions/${encodeURIComponent(id)}`, "Open the submission"],
};

type Placed = { m: JourneyMoment; i: number; x: number; y: number; away: number | null };

/**
 * One user's journey as a map, drawn like the designed flows: every moment a node in its stage's lane,
 * in the order it happened, joined by arrows; the path up to the moment you're on is lit, and the last one says
 * "Stopped here". Click a node (or use ← →) to read it beside the map, with the screen the design drew for it.
 */
export function UserJourneyMap({ j, designed, days, back }: { j: UserJourney; designed: { at: Record<string, string>; states: Record<string, Designed> }; days: number; back: string }) {
  const [hidden, setHidden] = useState<Set<JourneyStage>>(new Set());
  const shown = useMemo(() => j.moments.filter((m) => !hidden.has(m.stage)), [j.moments, hidden]);
  const [cur, setCur] = useState<string | null>(j.moments[j.moments.length - 1]?.id ?? null);
  const [z, setZ] = useState(0.85);
  const [top, setTop] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  // Full screen covers the admin's own sidebar too; on by default, kept per browser, Esc leaves it.
  const full = useStored("ad.jfull", "1") === "1";

  const lanes = useMemo(() => {
    const used = new Set(shown.map((m) => m.stage));
    return j.stages.filter((s) => used.has(s.stage));
  }, [j.stages, shown]);
  const laneOf = useMemo(() => Object.fromEntries(lanes.map((l, i) => [l.stage, i])), [lanes]);

  const placed = useMemo(() => {
    const out: Placed[] = [];
    // The first moment starts clear of the lane names at any zoom.
    const left = Math.max(LEFT, NAMES_MIN / z);
    let x = left + 18;
    shown.forEach((m, i) => {
      const prev = shown[i - 1];
      const gap = prev ? Date.parse(m.at) - Date.parse(prev.until ?? prev.at) : 0;
      const away = gap > AWAY_MS ? gap : null;
      if (away) x += AWAY_W;
      out.push({ m, i, x, y: TOP + (laneOf[m.stage] ?? 0) * LANE + (LANE - NODE_H) / 2, away });
      x += COL;
    });
    return out;
  }, [shown, laneOf, z]);
  const W = (placed[placed.length - 1]?.x ?? LEFT) + COL + 40;
  const H = TOP + lanes.length * LANE + 24;
  const idx = placed.findIndex((p) => p.m.id === cur);
  const at = idx >= 0 ? placed[idx] : placed[placed.length - 1];
  const lastId = j.moments[j.moments.length - 1]?.id;

  // The days along the top: a marker where each new day (WAT) starts.
  const dayMarks = useMemo(() => {
    const out: { x: number; label: string }[] = [];
    let last = "";
    for (const p of placed) {
      const k = dayKey(p.m.at);
      if (k !== last) out.push({ x: p.x, label: fmtDay(p.m.at) });
      last = k;
    }
    return out;
  }, [placed]);

  // Bring the moment you're on into view: on opening, after each step, and when the zoom changes.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !at) return;
    const x = at.x * z;
    const y = at.y * z;
    const w = NODE_W * z;
    const h = NODE_H * z;
    const pad = 60;
    const left = x < el.scrollLeft + LEFT * z + pad || x + w > el.scrollLeft + el.clientWidth - pad ? Math.max(0, x - el.clientWidth / 2 + w / 2) : el.scrollLeft;
    const t = y < el.scrollTop + TOP * z || y + h > el.scrollTop + el.clientHeight - pad ? Math.max(0, y - el.clientHeight / 2 + h / 2) : el.scrollTop;
    el.scrollTo({ left, top: t, behavior: "smooth" });
  }, [at, z]);

  const step = useCallback(
    (d: number) => {
      const n = placed[Math.min(placed.length - 1, Math.max(0, (idx < 0 ? placed.length - 1 : idx) + d))];
      if (n) setCur(n.m.id);
    },
    [placed, idx],
  );
  const nextBad = () => {
    const from = idx < 0 ? -1 : idx;
    const n = placed.slice(from + 1).find((p) => p.m.bad) ?? placed.find((p) => p.m.bad);
    if (n) setCur(n.m.id);
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        step(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        step(-1);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [step]);
  const toggleFull = useCallback(() => setStored("ad.jfull", full ? "0" : "1"), [full]);
  useEffect(() => {
    if (!full) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".dw, .pal")) setStored("ad.jfull", "0");
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [full]);
  const toggle = (s: JourneyStage) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(s)) n.delete(s);
      else n.add(s);
      return n;
    });

  const m = at?.m ?? null;
  const d = m ? designed.states[designed.at[m.id] ?? ""] : undefined;
  const ref = m?.ref ? REF[m.ref.type](m.ref.id) : null;
  const badN = shown.filter((x) => x.bad).length;

  return (
    <div className={`fw-g sj${full ? " full" : ""}`}>
      {full ? (
        <header className="sj-h">
          <Link className="ib sm line" href={back} aria-label="Back to the user" title="Back to the user">
            <Icon name="arrow-left:bold" size={15} />
          </Link>
          <span className="grow" style={{ minWidth: 0 }}>
            <b className="ell">{j.user.name ?? j.user.email}</b>
            <span className="k ell">
              {[j.user.school, j.user.exam].filter(Boolean).join(" · ") || "No school yet"} · {shown.length} {shown.length === 1 ? "moment" : "moments"} in {days} days
            </span>
          </span>
          <button type="button" className="btn sm line sj-exit" onClick={toggleFull} aria-label="Leave full screen" title="Leave full screen (Esc)">
            <Icon name="corners-in:bold" size={14} />
            <span>Leave full screen</span>
          </button>
        </header>
      ) : null}
      <section className="fmap" aria-label="Their journey">
        <div className="fmap-bar">
          <div className="sj-days" role="group" aria-label="How far back">
            {[7, 30, 90].map((n) => (
              <Link key={n} href={`?days=${n}`} className={`fchip${n === days ? " on" : ""}`} aria-current={n === days ? "page" : undefined} scroll={false}>
                {n} days
              </Link>
            ))}
          </div>
          <span className="grow" />
          {badN ? (
            <button type="button" className="btn xs line" onClick={nextBad} title="Jump to the next moment that went wrong">
              <Icon name="warning:fill" size={13} />
              {badN} {badN === 1 ? "problem" : "problems"}
            </button>
          ) : null}
          <button type="button" className="ib sm line" aria-label="Zoom out" onClick={() => setZ((x) => Math.max(Z_MIN, Math.round((x - 0.1) * 100) / 100))}>
            <Icon name="minus:bold" size={14} />
          </button>
          <span className="mono" style={{ minWidth: 44, flex: "none", textAlign: "center" }}>
            {Math.round(z * 100)}%
          </span>
          <button type="button" className="ib sm line" aria-label="Zoom in" onClick={() => setZ((x) => Math.min(Z_MAX, Math.round((x + 0.1) * 100) / 100))}>
            <Icon name="plus:bold" size={14} />
          </button>
          {full ? null : (
            <button type="button" className="ib sm line" aria-label="Full screen" title="Full screen" onClick={toggleFull}>
              <Icon name="corners-out:bold" size={14} />
            </button>
          )}
        </div>
        <div className="sj-stages" role="group" aria-label="Stages">
          {j.stages
            .filter((s) => s.moments)
            .map((s) => (
              <button key={s.stage} type="button" className={`sj-st${hidden.has(s.stage) ? "" : " on"}`} data-stage={s.stage} aria-pressed={!hidden.has(s.stage)} onClick={() => toggle(s.stage)}>
                <i />
                {s.label}
                <span className="mono">{s.moments}</span>
              </button>
            ))}
        </div>
        <div className="sj-wrap">
        <div className="fmap-s sj-s" ref={scroller} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
          {placed.length ? (
            <div className="fmap-z" style={{ transform: `scale(${z})`, transformOrigin: "0 0", width: W * z, height: H * z }}>
              <div className="fmap-in sj-in" style={{ width: W, height: H }}>
                {lanes.map((l, i) => (
                  <div key={l.stage} className="sj-lane" data-stage={l.stage} style={{ top: TOP + i * LANE, height: LANE, width: W }} />
                ))}
                {dayMarks.map((dm) => (
                  <div key={dm.x} className="sj-day" style={{ left: dm.x - 10, height: H }}>
                    <span>{dm.label}</span>
                  </div>
                ))}
                <svg className="fsvg" width={W} height={H} aria-hidden="true">
                  <defs>
                    <marker id="sj-ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                      <path d="M0,0 L10,5 L0,10 z" fill="var(--muted)" />
                    </marker>
                    <marker id="sj-al" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                      <path d="M0,0 L10,5 L0,10 z" fill="var(--lime-t)" />
                    </marker>
                  </defs>
                  {placed.slice(1).map((p, k) => {
                    const a = placed[k] as Placed;
                    const x1 = a.x + NODE_W;
                    const y1 = a.y + NODE_H / 2;
                    const x2 = p.x - 4;
                    const y2 = p.y + NODE_H / 2;
                    const c = Math.max(24, (x2 - x1) / 2);
                    const on = idx >= 0 && p.i <= idx;
                    return (
                      <g key={p.m.id}>
                        <path d={`M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`} className={`fe${on ? " on" : ""}${p.away ? " away" : ""}`} markerEnd={`url(#${on ? "sj-al" : "sj-ah"})`} />
                        {p.away ? (
                          <text x={(x1 + x2) / 2} y={Math.min(y1, y2) - 8} textAnchor="middle" className="sj-away">
                            {span(p.away)} away
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </svg>
                {placed.map((p) => (
                  <button
                    key={p.m.id}
                    type="button"
                    className={`sj-n${p.m.id === m?.id ? " cur" : idx >= 0 && p.i < idx ? " path" : ""}${p.m.bad ? " bad" : ""}${p.m.milestone ? " ms" : ""}`}
                    data-stage={p.m.stage}
                    style={{ left: p.x, top: p.y, width: NODE_W, height: NODE_H }}
                    onClick={() => setCur(p.m.id)}
                    aria-pressed={p.m.id === m?.id}
                    title={p.m.title}
                  >
                    <span className="sj-nt">
                      <Icon name={p.m.bad ? "warning:fill" : p.m.milestone ? "flag-pennant:fill" : STAGE_ICON[p.m.stage]} size={12} />
                      <b className="ell">{p.m.title}</b>
                    </span>
                    <span className="sj-ns ell">{p.m.detail ?? JOURNEY_STAGE_LABELS[p.m.stage]}</span>
                    <span className="sj-nf">
                      <span className="mono">{fmtTime(p.m.at)}</span>
                      {p.m.count > 1 ? <span className="mono">×{p.m.count}</span> : null}
                      {p.m.id === lastId ? <span className="sj-stop">Stopped here</span> : null}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="sj-empty">
              <Icon name="path:fill" size={22} />
              <b>Nothing in the last {days} days</b>
              <span className="k">Try a longer window, or turn a stage back on.</span>
            </div>
          )}
        </div>
          {placed.length ? (
            <div className="sj-names" style={{ width: Math.max(LEFT * z, NAMES_MIN), transform: `translateY(${-top}px)` }} aria-hidden="true">
              {lanes.map((l, i) => (
                <span key={l.stage} data-stage={l.stage} style={{ top: (TOP + i * LANE) * z, height: LANE * z }}>
                  <Icon name={STAGE_ICON[l.stage]} size={13} />
                  <b className="ell">{LANE_NAME[l.stage]}</b>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </section>
      <aside className="fview" aria-label="The moment">
        {m ? (
          <>
            <div className="row">
              <span className="sj-k" data-stage={m.stage}>
                <i />
                {JOURNEY_STAGE_LABELS[m.stage]}
              </span>
              <span className="k grow" style={{ textAlign: "right" }}>
                {idx + 1} of {placed.length}
              </span>
            </div>
            <div className="fv-h">
              <h2>{m.title}</h2>
            </div>
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
              {m.id === lastId ? (
                <span className="st need">
                  <i />
                  Stopped here
                </span>
              ) : null}
              {m.milestone ? (
                <span className="st ok">
                  <i />
                  Milestone
                </span>
              ) : null}
              {m.bad ? (
                <span className="st fail">
                  <i />
                  Went wrong
                </span>
              ) : null}
              <span className="badge">{m.source === "events" ? "From the event log" : "From the records"}</span>
            </div>
            <p className="fv-d">
              {fmtFull(m.at)} WAT
              {m.until ? ` · for ${span(Date.parse(m.until) - Date.parse(m.at))}` : ""}
            </p>
            {m.detail ? <p className="sj-detail">{m.detail}</p> : null}
            {m.facts.length || m.channel || m.device ? (
              <dl className="sj-facts">
                {m.facts.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
                {m.channel ? (
                  <div>
                    <dt>Where</dt>
                    <dd>
                      {m.channel}
                      {m.device ? ` · ${m.device}` : ""}
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            {ref ? (
              <Link className="btn sm line" href={ref[0]} style={{ alignSelf: "flex-start" }}>
                <Icon name="arrow-square-out:bold" size={14} />
                {ref[1]}
              </Link>
            ) : null}
            {d ? (
              <div className="sj-design">
                <div className="row">
                  <span className="k grow ell">
                    As designed: {d.journeyTitle} → {d.title}
                  </span>
                  <Link className="btn xs line" href={`/journeys/${d.journey}?s=${d.state}&reached=${d.reached.join(",")}&who=${encodeURIComponent(j.user.name ?? j.user.email)}`}>
                    Open the flow
                  </Link>
                </div>
                <span className={`sj-mini${d.kind === "phone" ? " phone" : ""}`}>
                  {/* biome-ignore lint/security/noDangerouslySetInnerHtml: generated from the canvas (journeys_ts.py), no user input */}
                  <span className="fn-mi" dangerouslySetInnerHTML={{ __html: d.mini }} />
                </span>
              </div>
            ) : null}
            <div className="row sj-step">
              <button type="button" className="btn sm line" onClick={() => step(-1)} disabled={idx <= 0}>
                <Icon name="arrow-left:bold" size={14} />
                Before
              </button>
              <span className="grow" />
              <button type="button" className="btn sm line" onClick={() => step(1)} disabled={idx >= placed.length - 1}>
                After
                <Icon name="arrow-right:bold" size={14} />
              </button>
            </div>
          </>
        ) : (
          <div className="sj-empty">
            <Icon name="cursor-click:fill" size={22} />
            <b>Pick a moment on the map</b>
          </div>
        )}
      </aside>
    </div>
  );
}
