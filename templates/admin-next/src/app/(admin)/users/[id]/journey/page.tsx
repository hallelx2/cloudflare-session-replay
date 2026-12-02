import type { UserJourney } from "@app/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Banner, BtnLink, PageHead, Partial, TLink } from "@/components/ui";
import { ago } from "@/lib/format";
import { designedFor } from "@/module/journeys/designed";
import { UserJourneyMap } from "@/module/journeys/UserJourneyMap";
import { api } from "@/server/api";
import { requestNow } from "@/server/clock";
import { requireAdmin } from "@/server/session";

export const metadata: Metadata = { title: "Journey" };

const DAYS = [7, 30, 90] as const;

/** One user's journey, full screen: everything they did, in order, as a map. */
export default async function Page({ params, searchParams }: PageProps<"/users/[id]/journey">) {
  const s = await requireAdmin();
  const { id } = await params;
  const sp = await searchParams;
  const days = DAYS.find((d) => String(d) === sp.days) ?? 90;
  const a = api(s.token);
  // their recorded visits (R4) beside the journey: each plays back the visit as they saw it
  const [r, rec] = await Promise.all([a.admin.users({ id }).journey.get({ query: { days } }), a.admin.replay.get({ query: { user: id, limit: 50 } })]);
  const visits = ((rec.data as { sessions?: unknown[] } | null)?.sessions ?? []).length;
  if (r.status === 404 || r.status === 400) notFound();
  const j = r.data as UserJourney | null;
  const back = `/users?u=${encodeURIComponent(id)}`;
  if (!j) {
    return (
      <>
        <PageHead crumb={<TLink href={back}>Users</TLink>} title="Their journey" />
        <Partial errors={["this user's journey"]} />
      </>
    );
  }
  const now = requestNow();
  const u = j.user;
  const member = u.member.active ? `member until ${new Date(u.member.until ?? "").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}` : u.member.status === "paused" ? "paused" : "not a member";
  const last = j.last ? `last: ${j.last.title.toLowerCase()}, ${ago(j.last.at, now)} ago` : "nothing yet";
  return (
    <>
      <PageHead crumb={<TLink href={back}>Users</TLink>} title={`${u.name ?? u.email}'s journey`} sub={`${[u.school, u.exam].filter(Boolean).join(" · ") || "No school yet"} · ${member} · ${last}`}>
        <BtnLink href={back} icon="user">
          Their account
        </BtnLink>
        <BtnLink href={`/replay?user=${encodeURIComponent(id)}`} icon="video">
          {visits ? `${visits} recorded ${visits === 1 ? "visit" : "visits"}` : "Recorded visits"}
        </BtnLink>
      </PageHead>
      {!j.events.ok ? <Banner bad>Couldn&apos;t read the event log ({j.events.reason}). This shows their records only: no visits, onboarding steps, notes or errors.</Banner> : null}
      {j.truncated ? <Banner>Only the newest {j.moments.length} moments fit. Pick a shorter window to see the start.</Banner> : null}
      <UserJourneyMap key={`${id}-${days}`} j={j} designed={designedFor(j.moments)} days={days} back={back} />
    </>
  );
}
