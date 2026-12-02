import Link from "next/link";
import { Card, Empty, Icon, Kpi, Kpis, PageHead, Partial } from "@/components/ui";
import { ago } from "@/lib/format";
import { ReasonAction } from "@/module/common/ReasonAction";
import { unwatchAction, watchAction } from "@/server/actions/replay";

export type ReplaySession = {
  session: string;
  user_id: string | null;
  site: string;
  build: string | null;
  viewport: { w: number; h: number; dpr: number } | null;
  reason: string;
  day: string;
  started_at: number;
  last_at: number;
  chunks: number;
  bytes: number;
  errors: number;
  responses: number;
};
export type Watch = { user_id: string; until_at: number; reason: string; by_email: string; created_at: number };

const WHY: Record<string, string> = { error: "an error on screen", full: "recorded in full", end: "recorded in full" };
const SITE: Record<string, string> = { web: "classic", newweb: "new web", v3: "web v3", app: "phone app" };

/**
 * Recorded visits (R3/R4): every visit that sent its recording, newest first, each opening in the
 * player. A visit is kept 30 days. With `user`, one user's visits and following them: every visit of theirs is then
 * recorded in full for a week, audited with the reason.
 */
export function ReplayListView({ sessions, watching, user, now, failed }: { sessions: ReplaySession[] | null; watching: Watch[]; user?: string; now: number; failed: boolean }) {
  const list = sessions ?? [];
  const followed = user ? watching.find((w) => w.user_id === user) : undefined;
  return (
    <>
      <PageHead crumb="System" title={user ? "This user's recorded visits" : "Recorded visits"} sub="Web visits played back through our own site, phone visits drawn step by step, all answered from what the API sent them; kept 30 days" />
      {failed ? <Partial errors={["the recorded visits"]} /> : null}
      <Kpis>
        <Kpi tone="lime" icon="video" k="Visits" v={sessions ? list.length : "—"} small={user ? "this user's, newest first" : "last 30 days, newest 100"} />
        <Kpi icon="warning-octagon" k="With an error" v={sessions ? list.filter((s) => s.errors > 0).length : "—"} small="sent because something broke" />
        <Kpi icon="eye" k="Users followed" v={watching.length} small="every visit recorded in full" />
      </Kpis>
      <div className="split ws">
        <Card label="Visits">
          {list.length ? (
            <div className="col" style={{ gap: 2 }}>
              {list.map((s) => (
                <Link key={s.session} href={`/replay/${encodeURIComponent(s.session)}`} className="alrow">
                  <span className={`ico-t ${s.errors ? "bad" : "ind"}`}>
                    <Icon name={s.errors ? "warning-octagon" : "video"} size={16} />
                  </span>
                  <span className="grow" style={{ minWidth: 0 }}>
                    <b className="ell" style={{ display: "block" }}>
                      {SITE[s.site] ?? s.site} · {WHY[s.reason] ?? s.reason}
                      {s.errors ? ` · ${s.errors} ${s.errors === 1 ? "error" : "errors"}` : ""}
                    </b>
                    <small className="ell mono" style={{ display: "block" }}>
                      {[s.user_id ?? "signed out", s.viewport ? `${s.viewport.w}×${s.viewport.h}` : null, `${s.chunks} chunks`, `${s.responses} answers kept`, s.build ? `build ${s.build}` : null].filter(Boolean).join(" · ")}
                    </small>
                  </span>
                  <span className="mono mut">{ago(new Date(s.last_at).toISOString(), now)}</span>
                </Link>
              ))}
            </div>
          ) : (
            <Empty icon="video" title="No recorded visits">
              {user ? "This user sent no recording in the last 30 days. Follow them to record their next visits in full." : "A visit sends its recording when something breaks on screen, or when its user is followed."}
            </Empty>
          )}
        </Card>
        <Card label="Followed">
          {user ? (
            followed ? (
              <>
                <p className="mut" style={{ whiteSpace: "normal" }}>
                  Followed until {new Date(followed.until_at).toLocaleString("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} by {followed.by_email}: {followed.reason}
                </p>
                <ReasonAction act={unwatchAction.bind(null, user)} label="Stop following" icon="eye-slash" kind="line" placeholder="Why (case closed…)" done="No longer followed" />
              </>
            ) : (
              <ReasonAction act={watchAction.bind(null, user, 7)} label="Follow for 7 days" icon="eye" placeholder="The support case, e.g. answers vanish on submit" done="Followed: their next visits are recorded in full" />
            )
          ) : null}
          <div className="col" style={{ gap: 2 }}>
            {watching.map((w) => (
              <Link key={w.user_id} href={`/replay?user=${encodeURIComponent(w.user_id)}`} className="alrow">
                <span className="ico-t lime">
                  <Icon name="eye" size={16} />
                </span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <b className="ell" style={{ display: "block" }}>
                    {w.user_id}
                  </b>
                  <small className="ell" style={{ display: "block" }}>
                    {w.reason} · by {w.by_email}
                  </small>
                </span>
                <span className="mono mut">until {new Date(w.until_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}</span>
              </Link>
            ))}
            {!watching.length ? <span className="mut">Nobody is followed. Open a user's visits to follow them.</span> : null}
          </div>
        </Card>
      </div>
    </>
  );
}
