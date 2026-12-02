import "server-only";
import raw from "./journeys.json";
import type { Journey, JourneyData } from "./types";

/** Every journey map, generated from the canvas (journeys_ts.py). Read on the server; a page sends only the one it shows. */
const data = raw as unknown as JourneyData;

export const journeyGroups = data.groups;
export const journey = (id: string): Journey | null => data.journeys[id] ?? null;
export const journeyCount = (side: "admin" | "user") => Object.values(data.journeys).filter((j) => j.side === side).length;
export const listOf = (ids: string[]) => ids.map((id) => data.journeys[id]).filter((j): j is Journey => !!j).map(({ id, title, sub, iconSvg, states, kind }) => ({ id, title, sub, iconSvg, kind, count: states.length }));
