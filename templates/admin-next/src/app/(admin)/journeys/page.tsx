import type { Metadata } from "next";
import { journeyCount, journeyGroups, listOf } from "@/module/journeys/data";
import { JourneysView } from "@/module/journeys/JourneysView";
import { requireAdmin } from "@/server/session";

export const metadata: Metadata = { title: "Journeys" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function Page({ searchParams }: PageProps<"/journeys">) {
  await requireAdmin();
  const side = one((await searchParams).side) === "user" ? "user" : "admin";
  const groups = journeyGroups.filter((g) => g.side === side).map((g) => ({ ...g, items: listOf(g.journeys) }));
  return <JourneysView side={side} groups={groups} counts={{ admin: journeyCount("admin"), user: journeyCount("user") }} />;
}
