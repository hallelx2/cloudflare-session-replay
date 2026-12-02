import Link from "next/link";
import { Card, Empty, Icon, Kpi, Kpis, PageHead, Partial, TabLinks } from "@/components/ui";
import { ago } from "@/lib/format";
import { ReasonAction } from "@/module/common/ReasonAction";
import { setErrorStatusAction } from "@/server/actions/errors";

export type ErrorTab = "open" | "resolved" | "ignored" | "all";
export type ErrorKind = "client" | "api";
type Status = "open" | "resolved" | "ignored";
export type ErrorGroup = {
  fingerprint: string;
  kind: ErrorKind;
  message: string;
  where: string;
  firstAt: string;
  lastAt: string;
  hits: number;
  status: Status;
  statusAt: string | null;
  statusBy: string | null;
  note: string | null;
  lastBuild: string | null;
  reopened: number;
  users: number;
  sessions: number;
};
export type ErrorHit = {
  id: string;
  at: string;
  userId: string | null;
  email: string | null;
  session: string | null;
  request: string | null;
  channel: string | null;
  build: string | null;
  device: string | null;
  path: string | null;
  status: number | null;
  ms: number | null;
};
export type ErrorDetail = ErrorGroup & { lastStack: string | null; recent: ErrorHit[] };
export type ErrorList = { groups: ErrorGroup[]; next: string | null; totals: Record<Status, number> };

const KIND: Record<ErrorKind, [string, string]> = { client: ["globe", "On a page"], api: ["cloud-slash", "In the API"] };
const STATUS_WORD: Record<Status, string> = { open: "Open", resolved: "Resolved", ignored: "Ignored" };

/**
 * Errors (R1): every fault users hit, grouped by fingerprint. Browsers' uncaught errors and the
 * API's own 5xx answers, most recently hit first, with the one you pick beside the list: its stack, who hit it, in
 * which session and request, and resolving or ignoring it with a reason. `list` null draws the skeleton.
 */
export function ErrorsView({ list, detail, tab, kind, q, sel, cursor, now, failed }: { list: ErrorList | null; detail: ErrorDetail | null; tab: ErrorTab; kind?: ErrorKind; q?: string; sel?: string; cursor?: string; now: number; failed?: boolean }) {
  const href = (o: { tab?: ErrorTab; kind?: ErrorKind | null; sel?: string; cursor?: string | null }) => {
    const s = new URLSearchParams();
    const t = o.tab ?? tab;
    if (t !== "open") s.set("tab", t);
    const k = o.kind === null ? undefined : (o.kind ?? kind);
    if (k) s.set("kind", k);
    if (q) s.set("q", q);
    const c = o.cursor === null ? undefined : (o.cursor ?? cursor);
    if (c) s.set("cursor", c);
    if (o.sel) s.set("sel", o.sel);
    const x = s.toString();
    return x ? `/errors?${x}` : "/errors";
  };
  const groups = list?.groups ?? [];
  const totals = list?.totals;
  const regressions = groups.filter((g) => g.reopened > 0 && g.status === "open").length;
  const reach = groups.reduce((n, g) => n + g.users, 0);
  return (
    <>
      <PageHead crumb="System" title="Errors" sub="What broke on users' screens and in the API, grouped; each links to the sessions it reached">
        <TabLinks
          label="Which errors"
          items={(["open", "resolved", "ignored", "all"] as const).map((t) => ({ href: href({ tab: t, cursor: null }), label: t === "all" ? "All" : STATUS_WORD[t], n: totals && t !== "all" ? totals[t] : undefined, on: tab === t }))}
        />
      </PageHead>
      {failed ? <Partial errors={["the errors"]} /> : null}
      <Kpis>
        <Kpi tone="lime" icon="warning-octagon" k="Open groups" v={totals ? totals.open : "—"} small={totals ? `${totals.resolved} resolved · ${totals.ignored} ignored` : "—"} />
        <Kpi icon="warning" k="Came back" v={list ? regressions : "—"} small="resolved, then hit again" />
        <Kpi icon="users" k="Users reached" v={list ? reach : "—"} small="on this page, last 30 days" />
        <Kpi icon="cloud-slash" k="From the API" v={list ? groups.filter((g) => g.kind === "api").length : "—"} small="5xx answers, every client" />
      </Kpis>
      <div className="split ws">
        <Card label="Groups">
          <div className="fchips">
            {(["client", "api"] as const).map((k) => (
              <Link key={k} href={href({ kind: kind === k ? null : k, cursor: null })} className={`fchip${kind === k ? " on" : ""}`} scroll={false}>
                {KIND[k][1]}
              </Link>
            ))}
            <form action="/errors" className="grow" style={{ display: "flex", justifyContent: "flex-end" }}>
              {tab !== "open" ? <input type="hidden" name="tab" value={tab} /> : null}
              {kind ? <input type="hidden" name="kind" value={kind} /> : null}
              <input className="inp sm" name="q" defaultValue={q ?? ""} placeholder="Search message or page" aria-label="Search errors" maxLength={80} />
            </form>
          </div>
          <div className="col" style={{ gap: 2 }}>
            {groups.map((g) => (
              <Link key={g.fingerprint} href={href({ sel: g.fingerprint })} className={`alrow${g.fingerprint === detail?.fingerprint ? " sel" : ""}`} scroll={false}>
                <span className={`ico-t ${g.status === "open" ? (g.reopened ? "bad" : "warn") : "ind"}`}>
                  <Icon name={KIND[g.kind][0]} size={16} />
                </span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <b className="ell" style={{ display: "block" }}>{g.message}</b>
                  <small className="ell" style={{ display: "block" }}>
                    {g.where} · {g.hits} {g.hits === 1 ? "hit" : "hits"} · {g.users} {g.users === 1 ? "user" : "users"}
                    {g.reopened ? ` · came back ${g.reopened}×` : ""}
                  </small>
                </span>
                <span className="mono mut">{ago(g.lastAt, now)}</span>
              </Link>
            ))}
            {!list
              ? [0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="alrow">
                    <span className="ico-t" />
                    <span className="grow">
                      <b>An error users hit</b>
                      <small>where it broke · hits · users</small>
                    </span>
                    <span className="mono">0d</span>
                  </div>
                ))
              : null}
            {list && !groups.length ? (
              <Empty icon="check-circle:fill" title={tab === "open" ? "Nothing open" : "No errors here"}>
                <span>Pages report their errors as they happen; the API records its own</span>
              </Empty>
            ) : null}
            {list?.next || cursor ? (
              <div className="row" style={{ justifyContent: "space-between", paddingTop: 8 }}>
                {cursor ? (
                  <Link href={href({ cursor: null })} className="btn sm line">
                    Newest
                  </Link>
                ) : (
                  <span />
                )}
                {list?.next ? (
                  <Link href={href({ cursor: list.next })} className="btn sm line">
                    Older
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
        </Card>
        {detail ? <ErrorCard g={detail} now={now} /> : list ? <Card label="Error"><Empty icon="warning-octagon" title={groups.length ? "Pick an error" : "Nothing to show"} /></Card> : null}
      </div>
    </>
  );
}

function ErrorCard({ g, now }: { g: ErrorDetail; now: number }) {
  const moves: { to: Status; label: string; icon: string; kind: "lime" | "line" | "bad"; placeholder: string; done: string }[] = [];
  if (g.status !== "resolved") moves.push({ to: "resolved", label: "Mark resolved", icon: "check:bold", kind: "lime", placeholder: "What fixed it (the PR)", done: "Resolved. A new hit opens it again as a regression." });
  if (g.status !== "ignored") moves.push({ to: "ignored", label: "Ignore", icon: "eye-slash", kind: "line", placeholder: "Why it isn't ours to fix", done: "Ignored. It stays ignored however often it is hit." });
  if (g.status !== "open") moves.push({ to: "open", label: "Open again", icon: "warning", kind: "line", placeholder: "Why it needs looking at", done: "Open again." });
  return (
    <Card label="Error">
      <div className="ch">
        <span className={`ico-t ${g.status === "open" ? "warn" : "ind"}`}>
          <Icon name={KIND[g.kind][0]} size={16} />
        </span>
        <div className="grow" style={{ minWidth: 0 }}>
          <span className="k">
            {STATUS_WORD[g.status]} · {KIND[g.kind][1]} · first {ago(g.firstAt, now)} ago, last {ago(g.lastAt, now)} ago
          </span>
          <h2 style={{ whiteSpace: "normal", fontSize: 20, lineHeight: 1.2, overflowWrap: "anywhere" }}>{g.message}</h2>
        </div>
      </div>
      <div className="kv">
        <div>
          <span className="k">Where</span>
          <b className="mono" style={{ whiteSpace: "normal", fontSize: 12.5, overflowWrap: "anywhere" }}>{g.where}</b>
        </div>
        <div>
          <span className="k">Hits</span>
          <b>{g.hits}</b>
        </div>
        <div>
          <span className="k">Users · sessions</span>
          <b>
            {g.users} · {g.sessions}
          </b>
        </div>
        <div>
          <span className="k">Last build</span>
          <b className="mono">{g.lastBuild ?? "—"}</b>
        </div>
      </div>
      {g.note || g.statusBy ? (
        <p className="mut" style={{ whiteSpace: "normal" }}>
          {g.statusBy === "regression" ? "Came back after being resolved" : g.statusBy ? `${STATUS_WORD[g.status]} by ${g.statusBy}` : ""}
          {g.statusAt ? ` ${ago(g.statusAt, now)} ago` : ""}
          {g.note ? `: ${g.note}` : ""}
        </p>
      ) : null}
      {g.lastStack ? (
        <pre className="mono" style={{ fontSize: 11.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 200, overflow: "auto", margin: 0 }}>
          {g.lastStack}
        </pre>
      ) : null}
      <div className="col" style={{ gap: 2 }}>
        <span className="k">Who hit it</span>
        {g.recent.length ? (
          g.recent.slice(0, 20).map((h) => (
            <div key={h.id} className="alrow">
              <span className="grow" style={{ minWidth: 0 }}>
                <b className="ell" style={{ display: "block" }}>
                  {h.userId ? <Link href={`/users/${encodeURIComponent(h.userId)}/journey`}>{h.email ?? h.userId}</Link> : "Signed out"}
                </b>
                <small className="ell mono" style={{ display: "block" }} title={`session ${h.session ?? "—"} · request ${h.request ?? "—"}`}>
                  {[h.path, h.channel, h.build, h.device, h.status ? `HTTP ${h.status}` : null, h.ms != null ? `${h.ms} ms` : null].filter(Boolean).join(" · ")}
                </small>
                <small className="ell mono mut" style={{ display: "block" }}>
                  session {h.session ?? "—"} · request {h.request ?? "—"}
                </small>
              </span>
              <span className="col" style={{ alignItems: "flex-end", gap: 2 }}>
                <span className="mono mut">{ago(h.at, now)}</span>
                {h.session ? (
                  <Link href={`/replay/${encodeURIComponent(h.session)}`} className="chip line" title="Play this visit, if it sent its recording">
                    <Icon name="play" size={12} />
                    Replay
                  </Link>
                ) : null}
              </span>
            </div>
          ))
        ) : (
          <span className="mut">No hits kept (they go after 30 days)</span>
        )}
      </div>
      {moves.map((m) => (
        <ReasonAction key={m.to} act={setErrorStatusAction.bind(null, g.fingerprint, m.to)} label={m.label} icon={m.icon} kind={m.kind} placeholder={m.placeholder} done={m.done} />
      ))}
      <p className="mono mut ell" style={{ fontSize: 11.5, display: "block" }}>
        {g.fingerprint}
      </p>
    </Card>
  );
}
