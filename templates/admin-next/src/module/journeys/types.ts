/* The journey maps' data, exported from the canvas by design/redesign-canvas/admin/journeys_ts.py. */

export type JState = {
  id: string;
  title: string;
  sub: string;
  desc: string;
  /** A measured figure for this state, and what it counts. */
  n: string | null;
  nd: string | null;
  /** The panel's head and body, as the canvas draws them (generated markup), and the inert copy on the map. */
  head: string;
  body: string;
  mini: string;
  next: { label: string; to: string }[];
  x: number;
  y: number;
  /** The main line from the journey's start to this state. */
  path: string[];
};

export type Journey = {
  id: string;
  title: string;
  sub: string;
  kind: "drawer" | "phone";
  start: string;
  note: string;
  w: number;
  h: number;
  /** A state's full panel size, and its scale on the map. */
  panel: { w: number; h: number; scale: number };
  icon: string;
  /** The journey's icon, drawn (generated markup). */
  iconSvg: string;
  side: "admin" | "user";
  section: string;
  states: JState[];
  edges: { from: string; to: string; d: string }[];
};

export type JourneyGroup = { side: "admin" | "user"; section: string; journeys: string[] };
export type JourneyData = { groups: JourneyGroup[]; journeys: Record<string, Journey> };
