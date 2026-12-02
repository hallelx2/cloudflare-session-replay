import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BtnLink, PageHead, TLink } from "@/components/ui";
import { journey } from "@/module/journeys/data";
import { FlowMap } from "@/module/journeys/FlowMap";
import { requireAdmin } from "@/server/session";

export const metadata: Metadata = { title: "Journey" };

export default async function Page({ params, searchParams }: PageProps<"/journeys/[id]">) {
  await requireAdmin();
  const j = journey((await params).id);
  if (!j) notFound();
  const sp = await searchParams;
  const at = sp.s;
  const reached = typeof sp.reached === "string" ? sp.reached.split(",").filter((x) => /^[a-z0-9]{1,40}$/.test(x)) : undefined;
  const who = typeof sp.who === "string" ? sp.who.slice(0, 80) : undefined;
  return (
    <>
      <PageHead crumb={<TLink href={j.side === "user" ? "/journeys?side=user" : "/journeys"}>{j.side === "user" ? "User journeys" : "Admin journeys"}</TLink>} title={j.title} sub={`${j.states.length} states. ${j.sub}`}>
        <BtnLink href={j.side === "user" ? "/journeys?side=user" : "/journeys"} icon="squares-four">
          All journeys
        </BtnLink>
      </PageHead>
      <FlowMap key={`${j.id}-${typeof at === "string" ? at : ""}`} j={j} at={typeof at === "string" ? at : undefined} reached={reached} who={who} />
    </>
  );
}
