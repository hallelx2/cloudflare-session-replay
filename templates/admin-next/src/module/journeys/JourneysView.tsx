import Link from "next/link";
import { Card, CH, Icon, PageHead, SegLinks } from "@/components/ui";
import type { JourneyGroup } from "./types";

type Item = { id: string; title: string; sub: string; iconSvg: string; kind: string; count: number };

/**
 * Journeys: every job, as the canvas pages "Admin journeys" and "User journeys" map it. The admin's side
 * (each operation, from what starts it to the end, branches included) and the user's side (each job on the phone),
 * grouped as the canvas groups them. A card opens the map.
 */
export function JourneysView({ side, groups, counts }: { side: "admin" | "user"; groups: (JourneyGroup & { items: Item[] })[]; counts: { admin: number; user: number } }) {
  return (
    <>
      <PageHead crumb="System" title="Journeys" sub={side === "admin" ? "Every admin job as a map of its states: follow a branch, try each screen" : "Every job a user does, as a map of phone screens"}>
        <SegLinks
          label="Side"
          items={[
            { href: "/journeys", label: "Admin", n: String(counts.admin), on: side === "admin" },
            { href: "/journeys?side=user", label: "Users", n: String(counts.user), on: side === "user" },
          ]}
        />
      </PageHead>
      {groups.map((g) => (
        <Card key={g.section} label={g.section}>
          <CH title={g.section} kicker={`${g.items.length} ${g.items.length === 1 ? "journey" : "journeys"}`} />
          <div className="cgrid jgrid">
            {g.items.map((j) => (
              <Link key={j.id} href={`/journeys/${j.id}`} className="ccard">
                {/* biome-ignore lint/security/noDangerouslySetInnerHtml: generated icon markup (journeys_ts.py) */}
                <span className="lg-t lime" dangerouslySetInnerHTML={{ __html: j.iconSvg }} />
                <span className="col" style={{ gap: 2, minWidth: 0 }}>
                  <b className="ell">{j.title}</b>
                  <small className="ell">{j.sub}</small>
                </span>
                <span className="row mono mut" style={{ gap: 6 }}>
                  {j.count}
                  <Icon name="arrow-right:bold" size={14} />
                </span>
              </Link>
            ))}
          </div>
        </Card>
      ))}
    </>
  );
}
