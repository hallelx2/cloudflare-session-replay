/*
 * A user's own journey: everything one user did, in order, from the event log (the app Insights) and
 * the database, as the admin's Journey page draws it. Read only; admins only.
 */

/** The stages a moment belongs to, left to right on the map. */
export const JOURNEY_STAGES = ["arrived", "signup", "onboarding", "plan", "study", "ai", "together", "voice", "account", "messages", "signals"] as const;
export type JourneyStage = (typeof JOURNEY_STAGES)[number];

export const JOURNEY_STAGE_LABELS: Record<JourneyStage, string> = {
  arrived: "Arrived",
  signup: "Signed up",
  onboarding: "Onboarding",
  plan: "Plan and payment",
  study: "Studying",
  ai: "Assistant and roleplay",
  together: "Groups",
  voice: "Their voice",
  account: "Account",
  messages: "What we sent",
  signals: "Errors and slowness",
};

export type JourneyMoment = {
  /** Stable within one response: the source and its row or event id. */
  id: string;
  /** ISO time it happened (the device's clock for events, the row's time for records). */
  at: string;
  /** For a folded moment (a visit, a practice session): when it ended. */
  until: string | null;
  stage: JourneyStage;
  /** The event or record it comes from: "page.viewed", "payments", "answers"… */
  kind: string;
  title: string;
  /** One line under the title. */
  detail: string | null;
  /** Everything else worth reading, as label → value. */
  facts: [string, string][];
  /** How many raw events or rows it folds. */
  count: number;
  /** A first time: first question, first payment, first Assistant question. */
  milestone: boolean;
  /** A moment that went wrong: a failed payment, an error, an abandoned checkout. */
  bad: boolean;
  channel: string | null;
  device: string | null;
  session: string | null;
  source: "events" | "records";
  /** A record it links to in the admin. */
  ref: { type: "checkout" | "thread" | "roleplay" | "group" | "report" | "review" | "submission"; id: string } | null;
};

export type UserJourney = {
  user: { id: string; email: string; name: string | null; school: string | null; exam: string | null; createdAt: string | null; member: { active: boolean; plan: string | null; until: string | null; status: string | null } };
  days: number;
  since: string;
  /** Whether the event log could be read; when it can't, the moments are the records only, and it says so. */
  events: { ok: true; count: number; anon: number } | { ok: false; reason: string };
  stages: { stage: JourneyStage; label: string; moments: number }[];
  moments: JourneyMoment[];
  /** True when there were more moments than the response carries (the newest are kept). */
  truncated: boolean;
  /** The last thing they did, and how long ago. */
  last: { at: string; stage: JourneyStage; title: string } | null;
};

export const JOURNEY_DAYS = [7, 30, 90] as const;
export const JOURNEY_MAX_MOMENTS = 600;
