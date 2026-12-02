"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import type { Journey } from "./types";

const Z_MIN = 0.45;
const Z_MAX = 1.3;

/**
 * One journey as the canvas draws it (flowkit): every state a mini screen on a map you scroll in any direction, joined
 * by arrows, with the path to the state you're on lit; click a state (or a button in the preview) to open it full size
 * beside the map, go back, or follow a branch. The markup of each screen is the canvas's own, generated.
 */
export function FlowMap({ j, at, reached, who }: { j: Journey; at?: string; reached?: string[]; who?: string }) {
  // `reached`: the states one user actually got to (from their journey page), lit on the map.
  const got = new Set(reached ?? []);
  // `at` opens on that state (a user's journey links to where their moment sits in the design).
  const [cur, setCur] = useState(at && j.states.some((s) => s.id === at) ? at : j.start);
  const [hist, setHist] = useState<string[]>([]);
  const [z, setZ] = useState(0.85);
  const scroller = useRef<HTMLDivElement>(null);
  // Bring the state you're on into view on the map: on opening, after each step, and when the zoom changes.
  useEffect(() => {
    const el = scroller.current;
    const s = j.states.find((x) => x.id === cur);
    if (!el || !s) return;
    const w = j.panel.w * j.panel.scale * z;
    const h = (j.panel.h * j.panel.scale + 44) * z;
    const x = s.x * z;
    const y = s.y * z;
    const pad = 40;
    const left = x < el.scrollLeft + pad || x + w > el.scrollLeft + el.clientWidth - pad ? Math.max(0, x - pad) : el.scrollLeft;
    const top = y < el.scrollTop + pad || y + h > el.scrollTop + el.clientHeight - pad ? Math.max(0, y - pad) : el.scrollTop;
    el.scrollTo({ left, top, behavior: "smooth" });
  }, [cur, z, j]);
  const S = Object.fromEntries(j.states.map((s) => [s.id, s]));
  const st = S[cur] ?? j.states[0];
  if (!st) return null;
  const onPath = new Set(st.path);
  const lit = new Set(st.path.slice(1).map((id, i) => `${st.path[i]}>${id}`));
  const go = (id: string) => {
    if (id === cur || !S[id]) return;
    setHist(id === j.start ? [] : [...hist, cur]);
    setCur(id);
  };
  const back = () => {
    const h = hist.slice();
    const p = h.pop();
    if (p) {
      setHist(h);
      setCur(p);
    }
  };
  const phone = j.kind === "phone";
  return (
    <div className="fw-g">
      <section className="fmap" aria-label="The map">
        <div className="fmap-bar">
          <span className="k grow ell" style={{ minWidth: 0 }}>
            {who && got.size ? `Ringed: the ${got.size} ${got.size === 1 ? "state" : "states"} ${who} reached` : "Click a state to open it"}
          </span>
          <button type="button" className="ib sm line" aria-label="Zoom out" onClick={() => setZ((x) => Math.max(Z_MIN, Math.round((x - 0.1) * 100) / 100))}>
            <Icon name="minus:bold" size={14} />
          </button>
          <span className="mono" style={{ minWidth: 44, textAlign: "center" }}>
            {Math.round(z * 100)}%
          </span>
          <button type="button" className="ib sm line" aria-label="Zoom in" onClick={() => setZ((x) => Math.min(Z_MAX, Math.round((x + 0.1) * 100) / 100))}>
            <Icon name="plus:bold" size={14} />
          </button>
        </div>
        <div className="fmap-s" ref={scroller}>
          <div className="fmap-z" style={{ transform: `scale(${z})`, transformOrigin: "0 0", width: j.w * z, height: j.h * z }}>
            <div className={`fmap-in ${j.kind}`} style={{ width: j.w, height: j.h }}>
              <svg className="fsvg" width={j.w} height={j.h} aria-hidden="true">
                <defs>
                  <marker id={`ah-${j.id}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M0,0 L10,5 L0,10 z" fill="var(--muted)" />
                  </marker>
                  <marker id={`al-${j.id}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M0,0 L10,5 L0,10 z" fill="var(--lime-t)" />
                  </marker>
                </defs>
                {j.edges.map((e) => (
                  <path key={`${e.from}>${e.to}`} d={e.d} className={`fe${lit.has(`${e.from}>${e.to}`) ? " on" : ""}`} markerEnd={`url(#${lit.has(`${e.from}>${e.to}`) ? "al" : "ah"}-${j.id})`} />
                ))}
              </svg>
              {j.states.map((s) => (
                <button key={s.id} type="button" className={`fn${s.id === cur ? " cur" : onPath.has(s.id) ? " path" : ""}${got.has(s.id) ? " got" : ""}`} style={{ left: s.x, top: s.y }} onClick={() => go(s.id)} aria-label={s.title} aria-pressed={s.id === cur}>
                  <span className="fn-t">
                    <b className="ell">{s.title}</b>
                    {s.n ? <span className="fn-n">{s.n}</span> : <span className="fn-c" />}
                  </span>
                  <span className="fn-s ell">{s.sub}</span>
                  <span className="fn-m">
                    {/* biome-ignore lint/security/noDangerouslySetInnerHtml: generated from the canvas (journeys_ts.py), no user input */}
                    <span className="fn-mi" dangerouslySetInnerHTML={{ __html: s.mini }} />
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
      <aside className="fview" aria-label="The state, full size">
        <div className="row">
          <span className="k grow">Interactive preview</span>
          <button type="button" className="btn xs line" onClick={() => go(j.start)}>
            Start again
          </button>
        </div>
        <div className="fv-h">
          <h2>{st.title}</h2>
          <span className="fv-ck" />
        </div>
        {st.desc ? <p className="fv-d">{st.desc}</p> : null}
        {st.n ? (
          <div className="fv-m">
            <span className="ico-t lime">
              <Icon name="chart-bar:fill" size={14} />
            </span>
            <span className="grow ell" title={`${st.n} ${st.nd ?? ""}`}>
              <b>{st.n}</b> {st.nd ?? ""}
            </span>
            <span className="k">measured 24 Oct</span>
          </div>
        ) : null}
        <div className={phone ? "fp phs" : "fp"}>
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: generated from the canvas (journeys_ts.py), no user input */}
          <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: st.head }} />
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: generated from the canvas (journeys_ts.py), no user input */}
          <div className="fp-b" dangerouslySetInnerHTML={{ __html: st.body }} />
          <div className={phone ? "fp-f ph-f" : "fp-f"}>
            {st.next.length ? (
              st.next.map((n, i) => (
                <button key={n.to + n.label} type="button" className={`btn ${phone ? "" : "sm "}${i === 0 ? "lime" : "line"}`} onClick={() => go(n.to)}>
                  {n.label}
                </button>
              ))
            ) : (
              <span className="st ok">
                <i />
                {phone ? "Done" : "Journey ends here"}
              </span>
            )}
          </div>
        </div>
        {hist.length ? (
          <button type="button" className="btn sm ghost" style={{ alignSelf: "flex-start" }} onClick={back}>
            <Icon name="arrow-left:bold" size={14} />
            Previous state
          </button>
        ) : null}
        {st.next.length ? (
          <>
            <span className="k">Follow this flow</span>
            <div className="row" style={{ flexWrap: "wrap" }}>
              {st.next.map((n) => (
                <button key={`f-${n.to}-${n.label}`} type="button" className="btn sm line fv-n" onClick={() => go(n.to)}>
                  {n.label}
                  <Icon name="arrow-right:bold" size={14} />
                </button>
              ))}
            </div>
          </>
        ) : null}
        <p className="k" style={{ fontWeight: 500, whiteSpace: "normal" }}>
          Scenario walkthrough: names and figures show the flow; {j.note}.
        </p>
      </aside>
    </div>
  );
}
