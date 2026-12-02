import type { ReplayChunk } from "@app/shared/replay";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Banner, PageHead, TLink } from "@/components/ui";
import { AppVisit } from "@/module/replay/AppVisit";
import { ReplayPlayer } from "@/module/replay/ReplayPlayer";
import { isAppVisit, timelineOf } from "@/module/replay/timeline";
import { api, failure } from "@/server/api";
import { requireAdmin } from "@/server/session";

export const metadata: Metadata = { title: "Replay" };

const SESSION = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * One recorded visit, played (R4). Opening it is audited twice by the API: `replay.view` for the
 * recording and `replay.play` for the two-hour play the frame runs on.
 */
export default async function Page({ params }: PageProps<"/replay/[session]">) {
  const s = await requireAdmin();
  const { session } = await params;
  if (!SESSION.test(session)) notFound();
  const a = api(s.token);
  const got = await a.admin.replay({ session }).get();
  if (got.status === 404) notFound();
  const rec = got.data as { session: { user_id: string | null; site: string }; chunks: ReplayChunk[] } | null;
  const back = <TLink href={rec?.session.user_id ? `/replay?user=${encodeURIComponent(rec.session.user_id)}` : "/replay"}>Recorded visits</TLink>;
  if (!rec) {
    return (
      <>
        <PageHead crumb={back} title="Replay" />
        <Banner bad icon="warning">
          This recording could not be read: {failure(got.error).message}
        </Banner>
      </>
    );
  }
  const timeline = timelineOf(rec.chunks);
  const who = rec.session.user_id ? <TLink href={`/users/${encodeURIComponent(rec.session.user_id)}/journey`}>their journey</TLink> : "signed out";
  // a phone visit (R7) has no page to play: it is drawn from the recording, and no play is minted
  if (isAppVisit(timeline)) {
    return (
      <>
        <PageHead crumb={back} title="Replay" sub={`Phone app · ${timeline.steps.length} steps, ${timeline.errors} errors · ${session}`}>
          {who}
        </PageHead>
        {timeline.steps.length ? <AppVisit session={session} timeline={timeline} /> : <Banner icon="video">This visit sent no steps.</Banner>}
      </>
    );
  }
  const play = await a.admin.replay({ session }).play.post();
  const p = play.data as { url: string; until: number } | null;
  return (
    <>
      <PageHead crumb={back} title="Replay" sub={`${timeline.steps.length} steps, ${timeline.errors} errors · ${session}`}>
        {who}
      </PageHead>
      {p ? (
        timeline.steps.length ? (
          <ReplayPlayer session={session} timeline={timeline} playUrl={p.url} until={p.until} />
        ) : (
          <Banner icon="video">This visit sent no steps.</Banner>
        )
      ) : (
        <Banner bad icon="warning">
          The play could not start: {failure(play.error).message}
        </Banner>
      )}
    </>
  );
}
