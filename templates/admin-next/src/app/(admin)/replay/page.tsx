import type { Metadata } from "next";
import { type ReplaySession, ReplayListView, type Watch } from "@/module/replay/ReplayListView";
import { api } from "@/server/api";
import { requestNow } from "@/server/clock";
import { requireAdmin } from "@/server/session";

export const metadata: Metadata = { title: "Recorded visits" };

/** Recorded visits, all or one user's (R4). */
export default async function Page({ searchParams }: PageProps<"/replay">) {
  const s = await requireAdmin();
  const p = await searchParams;
  const user = typeof p.user === "string" && p.user.length <= 80 ? p.user : undefined;
  const { data } = await api(s.token).admin.replay.get({ query: { ...(user ? { user } : {}), limit: 100 } });
  const d = data as { sessions: ReplaySession[]; watching: Watch[] } | null;
  return <ReplayListView sessions={d?.sessions ?? null} watching={d?.watching ?? []} user={user} now={requestNow()} failed={!d} />;
}
