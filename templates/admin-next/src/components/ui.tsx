import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { ICONS } from "./icons";

/**
 * The admin redesign's building blocks as server components: the markup and classes of the canvas boards
 * (page "Admin", generator design/redesign-canvas/admin), styled by public/admin.css. Lime is success and the next
 * action, indigo is data, amber needs you, red failed; every state carries a word as well as a colour.
 */

/** A Phosphor icon (MIT). `name` for regular, `name:fill` or `name:bold` for the other weights. */
export function Icon({ name, size = 16, className }: { name: string; size?: number; className?: string }) {
  const d = ICONS[name] ?? ICONS[name.split(":")[0] as string] ?? "";
  return (
    <svg className={className} viewBox="0 0 256 256" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export type StatusKind = "run" | "ok" | "need" | "queue" | "warn" | "fail" | "cancel" | "lock";
const ST_CLS: Record<StatusKind, string> = { run: "run", ok: "ok", need: "need", queue: "cancel", warn: "need", fail: "fail", cancel: "cancel", lock: "cancel" };
const ST_WORD: Record<StatusKind, string> = { run: "Running", ok: "Done", need: "Needs you", queue: "Queued", warn: "Paused", fail: "Failed", cancel: "Cancelled", lock: "Locked" };

/** A status: a dot and a word, never colour alone. */
export function Status({ kind, label }: { kind: StatusKind; label?: string }) {
  return (
    <span className={`st ${ST_CLS[kind]}`}>
      <i />
      {label ?? ST_WORD[kind]}
    </span>
  );
}

/** The page header: crumb, title, one line under it, actions on the right. */
export function PageHead({ crumb, title, sub, children }: { crumb: ReactNode; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="ph">
      <div className="grow">
        <div className="crumb">{crumb}</div>
        <h1>{title}</h1>
        {sub ? <p className="sub">{sub}</p> : null}
      </div>
      {children ? <div className="acts">{children}</div> : null}
    </header>
  );
}

/** A card. `span` places it on the 12-column grid (inside `.g12`). */
export function Card({ span, className = "", label, children, style }: { span?: 3 | 4 | 5 | 6 | 7 | 8 | 9 | 12; className?: string; label?: string; children: ReactNode; style?: CSSProperties }) {
  return (
    <section className={`card${span ? ` s${span}` : ""}${className ? ` ${className}` : ""}`} aria-label={label} style={style}>
      {children}
    </section>
  );
}

/** A card head: title, a short kicker, then whatever goes on the right. */
export function CH({ title, kicker, children }: { title?: ReactNode; kicker?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ch">
      {title ? <h2>{title}</h2> : null}
      {kicker ? <span className="k">{kicker}</span> : null}
      <span className="sp" />
      {children}
    </div>
  );
}

export function Kpis({ children }: { children: ReactNode }) {
  return <div className="kpis">{children}</div>;
}

/** A KPI tile: an icon, the label, a big figure, a small note, and optional content under it. */
export function Kpi({ k, v, small, icon, tone, children }: { k: ReactNode; v: ReactNode; small?: ReactNode; icon?: string; tone?: "lime" | "hero"; children?: ReactNode }) {
  return (
    <div className={`kpi${tone ? ` ${tone}` : ""}`}>
      <span className="k row">
        {icon ? (
          <span className="kic">
            <Icon name={`${icon}:fill`} size={15} />
          </span>
        ) : null}
        {k}
      </span>
      <div className="v">
        <b>{v}</b>
        {small != null ? <small>{small}</small> : null}
      </div>
      {children}
    </div>
  );
}

type LinkItem = { href: string; label: ReactNode; n?: ReactNode; on?: boolean };

/** A segmented control of links (a page's filters live in its URL, so they survive a refresh and a share). */
export function SegLinks({ items, label }: { items: LinkItem[]; label?: string }) {
  return (
    <nav className="seg" aria-label={label}>
      {items.map((it) => (
        <Link key={it.href} href={it.href} className={it.on ? "on" : undefined} aria-current={it.on ? "page" : undefined} scroll={false}>
          {it.label}
          {it.n != null ? <span className="n">{it.n}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

/** Underlined tabs of links. */
export function TabLinks({ items, label }: { items: LinkItem[]; label?: string }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((it) => (
        <Link key={it.href} href={it.href} className={it.on ? "on" : undefined} aria-current={it.on ? "page" : undefined} scroll={false}>
          {it.label}
          {it.n != null ? <span className="n">{it.n}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

/** A meter: share of a whole (0–100), amber from 80% and red when full unless a tone is given. */
export function Meter({ pct, label, tone, className }: { pct: number; label?: string; tone?: "warn" | "bad" | "ind"; className?: string }) {
  const p = Number.isFinite(pct) ? Math.max(0, pct) : 0;
  const t = tone ?? (p >= 98 ? "bad" : p >= 80 ? "warn" : undefined);
  return (
    <span className={`meter${className ? ` ${className}` : ""}`} role="meter" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={label ?? `${Math.round(p)}%`}>
      <i className={t} style={{ width: `${Math.max(2, Math.min(p, 100))}%` }} />
    </span>
  );
}

export type StackPart = { v: number; c: string; k: string };

/** A stacked bar; zero parts are left out. */
export function Stack({ parts, lg, label }: { parts: StackPart[]; lg?: boolean; label?: string }) {
  const t = parts.reduce((s, p) => s + p.v, 0) || 1;
  return (
    <span className={`stack${lg ? " lg" : ""}`} role="img" aria-label={label ?? parts.map((p) => `${p.k} ${p.v}`).join(", ")}>
      {parts
        .filter((p) => p.v > 0)
        .map((p) => (
          <i key={p.k} style={{ width: `${(p.v / t) * 100}%`, background: p.c }} title={`${p.k} ${p.v.toLocaleString("en-GB")}`} />
        ))}
    </span>
  );
}

/** The legend under a stack. */
export function Legend({ parts, fmt }: { parts: StackPart[]; fmt?: (v: number) => string }) {
  return (
    <div className="lgd">
      {parts
        .filter((p) => p.v > 0)
        .map((p) => (
          <span key={p.k}>
            <i className="sw" style={{ background: p.c }} />
            {p.k} <b>{fmt ? fmt(p.v) : p.v.toLocaleString("en-GB")}</b>
          </span>
        ))}
    </div>
  );
}

/** Mini bars, each with a title; zeros draw as a hairline. */
export function Bars({ values, titles, tone, tall, label }: { values: number[]; titles?: string[]; tone?: "bad" | "ind" | "lime"; tall?: boolean; label?: string }) {
  const mx = Math.max(...values, 1e-9);
  return (
    <div className={`bars${tall ? " tall" : ""}`} role="img" aria-label={label ?? "bars"}>
      {values.map((v, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a positional series
        <i key={i} className={v ? tone : "z"} style={{ height: `${Math.max(4, Math.round((v / mx) * 100))}%` }} title={titles?.[i] ?? String(v)} />
      ))}
    </div>
  );
}

/** A horizontal bar row: label, track, value. */
export function HBar({ label, v, max, value, lime }: { label: ReactNode; v: number; max: number; value: ReactNode; lime?: boolean }) {
  return (
    <div className="hbar">
      <span className="ell">{label}</span>
      <span className="t">
        <i className={lime ? "lime" : undefined} style={{ width: `${Math.max(0.5, (v / (max || 1)) * 100)}%` }} />
      </span>
      <span>{value}</span>
    </div>
  );
}

/** A ring gauge with its figure inside (`pct` 0–100). */
export function Ring({ pct, size = 64, stroke = 7, label, colour = "var(--lime)" }: { pct: number; size?: number; stroke?: number; label?: ReactNode; colour?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.min(Math.max(Number.isFinite(pct) ? pct : 0, 0), 100);
  return (
    <span className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--soft2)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={colour} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${((c * p) / 100).toFixed(1)} ${c.toFixed(1)}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <b>{label ?? `${Math.round(p)}%`}</b>
    </span>
  );
}

/** An empty state: an icon, a line, a reason, and an action if there is one. */
export function Empty({ icon = "check:bold", title, children }: { icon?: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="ico">
        <Icon name={icon} size={20} />
      </span>
      <b>{title}</b>
      {children}
    </div>
  );
}

/** A banner across the page: amber by default, red with `bad`. */
export function Banner({ bad, icon, children }: { bad?: boolean; icon?: string; children: ReactNode }) {
  return (
    <div className={`banner${bad ? " bad" : ""}`} role={bad ? "alert" : "status"}>
      <span className={`ico-t ${bad ? "bad" : "warn"}`}>
        <Icon name={icon ?? (bad ? "warning:fill" : "pause:fill")} size={16} />
      </span>
      <span className="grow">{children}</span>
    </div>
  );
}

/** What a page couldn't read from the API, so its figures say they leave it out. */
export function Partial({ errors }: { errors: string[] }) {
  if (!errors.length) return null;
  return (
    <Banner bad>
      Couldn&apos;t read {errors.join(", ")} from the the app API. The page leaves {errors.length === 1 ? "it" : "them"} out.
    </Banner>
  );
}

/**
 * A drawer opened by the URL (the page renders it when its search param is set), so it needs no client code, survives a
 * refresh and can be linked to. `close` is the same URL without the param.
 */
export function Drawer({ close, icon, tone = "ind", kicker, title, children, foot, width = 560 }: { close: string; icon: string; tone?: "ind" | "lime" | "warn" | "bad"; kicker: ReactNode; title: ReactNode; children: ReactNode; foot?: ReactNode; width?: number }) {
  return (
    <>
      <Link href={close} className="scrim" aria-label="Close" scroll={false} data-dw="close" />
      <aside className="dw" aria-label={typeof title === "string" ? title : "Details"} style={{ width: `min(${width}px, calc(100% - 32px))` }}>
        <div className="dw-h">
          <span className={`ico-t ${tone}`}>
            <Icon name={icon} size={18} />
          </span>
          <div className="grow">
            <span className="k">{kicker}</span>
            <h2>{title}</h2>
          </div>
          <Link href={close} className="ib line" aria-label="Close" scroll={false} data-dw="close">
            <Icon name="x:bold" size={16} />
          </Link>
        </div>
        <div className="dw-b">{children}</div>
        {foot ? <div className="dw-f">{foot}</div> : null}
      </aside>
    </>
  );
}

/** A key–value grid of tiles. */
export function KV({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <div className="kv">
      {items.map(([k, v], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
        <div key={i}>
          <span className="k">{k}</span>
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
}

/** A grid table: header labels (none for a short list) and rows. Columns come from `cols` (and `md`/`sm` when a narrow card drops some: the cells carry the matching class). */
export function DT({ cols, md, sm, head = [], children, label }: { cols: string; md?: string; sm?: string; head?: { t: ReactNode; cls?: string }[]; children: ReactNode; label?: string }) {
  return (
    <div className="tw">
      <div className="dt" role="table" aria-label={label} style={{ "--cols": cols, ...(md ? { "--cols-md": md } : null), ...(sm ? { "--cols-sm": sm } : null) } as CSSProperties}>
        {head.length ? (
          <div className="dr dh" role="row">
            {head.map((h, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed headers
              <span key={i} className={h.cls} role="columnheader">
                {h.t}
              </span>
            ))}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/** A row in a grid table; a link when it opens something. */
/** What a link opens, so the drawer's frame shows the moment it's clicked (common/drawerNav). */
export type DrawerHint = { title: string; kicker?: string; width?: number };
export const dwAttrs = (d?: DrawerHint) => (d ? { "data-dw": "open", "data-dw-title": d.title, "data-dw-kicker": d.kicker, "data-dw-w": d.width } : {});

export function DR({ href, children, sel, drawer }: { href?: string; children: ReactNode; sel?: boolean; drawer?: DrawerHint }) {
  const cls = `dr${href ? " click" : ""}${sel ? " sel" : ""}`;
  return href ? (
    <Link href={href} className={cls} role="row" scroll={false} {...dwAttrs(drawer)}>
      {children}
    </Link>
  ) : (
    <div className={cls} role="row">
      {children}
    </div>
  );
}

/** A name cell: bold line and a small line under it. */
export function NM({ b, small, title }: { b: ReactNode; small?: ReactNode; title?: string }) {
  return (
    <span className="nm" title={title}>
      <b>{b}</b>
      {small != null ? <small>{small}</small> : null}
    </span>
  );
}

/** A link styled as a button. */
export function BtnLink({ href, children, kind = "line", size = "sm", icon, drawer }: { href: string; children: ReactNode; kind?: "lime" | "ink" | "line" | "ghost" | "bad"; size?: "sm" | "xs" | ""; icon?: string; drawer?: DrawerHint }) {
  return (
    <Link href={href} className={`btn ${kind} ${size}`} scroll={drawer ? false : undefined} {...dwAttrs(drawer)}>
      {icon ? <Icon name={icon} size={size === "xs" ? 13 : 15} /> : null}
      {children}
    </Link>
  );
}

/** A short text link with an arrow. */
export function TLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="tlink">
      {children}
      <Icon name="arrow-right:bold" size={14} />
    </Link>
  );
}

/** A chip, a soft badge. */
export const Chip = ({ children, mono, title }: { children: ReactNode; mono?: boolean; title?: string }) => (
  <span className={`chip${mono ? " mono" : ""}`} title={title}>
    {children}
  </span>
);
export const Badge = ({ children, tone = "soft" }: { children: ReactNode; tone?: "soft" | "lime" | "ind" | "warn" | "bad" | "dash" }) => <span className={`badge ${tone}`}>{children}</span>;

/** A small tile: a label, a figure, a note. A link when it goes somewhere. */
export function Tile({ k, v, small, href, style }: { k: ReactNode; v: ReactNode; small?: ReactNode; href?: string; style?: CSSProperties }) {
  const inner = (
    <>
      <span className="k row">{k}</span>
      <b>{v}</b>
      {small != null ? <small>{small}</small> : null}
    </>
  );
  return href ? (
    <Link href={href} className="tile" style={style}>
      {inner}
    </Link>
  ) : (
    <div className="tile" style={style}>
      {inner}
    </div>
  );
}

/** A health line: a tinted icon, what was checked, and a short figure on the right. */
export function Check({ tone, icon, children, figure }: { tone: "ok" | "warn" | "bad"; icon: string; children: ReactNode; figure: ReactNode }) {
  return (
    <div className="chk">
      <span className={`ci ${tone}`}>
        <Icon name={icon} size={13} />
      </span>
      <span className="ell">{children}</span>
      <span className="mono mut">{figure}</span>
    </div>
  );
}

/** A row that leads to the page that deals with something: a tinted icon, two lines, when, and a caret. */
export function AlertRow({ href, icon, tone, title, sub, when }: { href: string; icon: string; tone: "ind" | "warn" | "lime" | "bad"; title: ReactNode; sub: ReactNode; when: ReactNode }) {
  return (
    <Link href={href} className="alrow">
      <span className={`ico-t ${tone}`}>
        <Icon name={`${icon}:fill`} size={16} />
      </span>
      <span className="grow" style={{ minWidth: 0 }}>
        <b>{title}</b>
        <small>{sub}</small>
      </span>
      <span className="row">
        <span className="mono mut">{when}</span>
        <Icon name="caret-right:bold" size={14} />
      </span>
    </Link>
  );
}
