import type { EventName } from "./events";

/**
 * The admin Journeys page: for each mapped user flow, how many users started it, how many reached each
 * screen, where they stopped, how long a step took, what went wrong. This file is the data behind it: each flow's
 * screens (the ids of the design's journeys-data.js, in its order) and what counts as reaching one.
 *
 * A screen is measured by one or more matches, any of which counts:
 * - an `event` of the event log (Analytics Engine), optionally with a prop's exact value;
 * - a `page`: a `page.viewed` of a web path (`/x` is that page only, `/x/*` anything below it);
 * - a `d1` record, which is the more reliable source for anything a user did that leaves a row (an account made, a
 *   payment taken, a mock handed in). Where a screen has a D1 match the record is the source, and events are not mixed in.
 * A screen with no match is NOT MEASURED: `why` says so, the API returns null for it and the page says "not measured".
 * Never a zero and never a guess.
 *
 * What is measurable depends on what the apps emit, not on what the event list allows: on 13 Nov 2026 the API never calls
 * `events.track` (no signup.*, payment.*, checkout.*, site.landed), and no client sends assistant.asked or feature.opened. So
 * those events are not used here; when an app starts sending one, add a match and the screen becomes measured.
 */

/** The report for a window is kept this long (admin_snapshots), as Insights is. */
export const JOURNEYS_CACHE_MIN = 15;
/** The most users one /people page returns. */
export const JOURNEY_PEOPLE_MAX = 200;
/** The most rows read from the event log for one report: past it the report says it is cut short. */
export const JOURNEY_EVENT_ROWS = 50_000;

export type D1Source =
  | "users.created"
  | "profiles.completed"
  | "payments.opened"
  | "payments.paid"
  | "mocks.started"
  | "mocks.submitted"
  | "assistant.thread"
  | "roleplay.started"
  | "roleplay.finished"
  | "groups.joined"
  | "reports.sent"
  | "submissions.sent"
  | "chatbot.linked"
  | "pauses.started";

export type StepMatch =
  | { event: EventName; props?: Record<string, string> }
  | { page: string }
  | { d1: D1Source };

export type FlowStepDef = {
  id: string;
  /** Empty = not measured. */
  match: StepMatch[];
  /** Why a screen is not measured, in a sentence the page can show. */
  why?: string;
};

export type FlowDef = {
  id: string;
  title: string;
  /** The screens most people walk in order, measured ones only; drop-off and time are read along it. */
  path: string[];
  steps: FlowStepDef[];
  /** Said on the flow when it cannot be measured at all. */
  why?: string;
};

const ev = (event: EventName, props?: Record<string, string>): StepMatch => ({ event, ...(props ? { props } : {}) });
const pg = (page: string): StepMatch => ({ page });
const d1 = (source: D1Source): StepMatch => ({ d1: source });
const no = (id: string, why: string): FlowStepDef => ({ id, match: [], why });
const at = (id: string, ...match: StepMatch[]): FlowStepDef => ({ id, match });

const NO_EVENT = "No event is sent for this screen.";
const NO_SERVER_EVENTS = "The API does not record signup, checkout or payment events yet.";

export const JOURNEY_FLOWS: FlowDef[] = [
  {
    id: "ujsign",
    title: "Sign up and sign in",
    path: ["land", "email", "new", "next"],
    steps: [
      at("land", pg("/")),
      at("email", pg("/auth")),
      no("bademail", NO_EVENT),
      no("code", "The code is asked on the sign-in page: no separate screen event."),
      no("wrong", NO_EVENT),
      no("expired", NO_EVENT),
      at("new", d1("users.created")),
      at("next", ev("onboarding.viewed", { step: "name" })),
    ],
  },
  {
    id: "ujonb",
    title: "Onboarding",
    path: ["name", "school", "exam", "start", "date", "habit", "try", "plan", "checkout", "done"],
    steps: [
      at("name", ev("onboarding.viewed", { step: "name" })),
      at("school", ev("onboarding.viewed", { step: "school" })),
      at("exam", ev("onboarding.viewed", { step: "exam" })),
      at("start", ev("onboarding.viewed", { step: "start" })),
      at("date", ev("onboarding.viewed", { step: "date" })),
      at("habit", ev("onboarding.viewed", { step: "habits" })),
      at("try", ev("onboarding.viewed", { step: "try" })),
      at("plan", ev("onboarding.viewed", { step: "plan" })),
      at("sup", ev("supporter.check", { stage: "opened" })),
      at("found", ev("supporter.check", { stage: "found" })),
      at("none", ev("supporter.check", { stage: "none" })),
      at("checkout", ev("onboarding.viewed", { step: "checkout" })),
      at("done", d1("profiles.completed")),
    ],
  },
  {
    id: "ujpay",
    title: "Pay for a plan",
    path: ["months", "method", "paid", "today"],
    steps: [
      at("months", ev("pricing.viewed")),
      no("code", "Entering a code sends no event."),
      no("badcode", NO_EVENT),
      at("method", d1("payments.opened")),
      no("transfer", "A payment row does not say yet whether the user chose card or transfer."),
      no("stuck", "A transfer that never arrives leaves no record of its own, only an alert."),
      at("paid", d1("payments.paid")),
      at("today", pg("/today")),
    ],
  },
  {
    id: "ujpre",
    title: "Pre-sale: a school that isn't open",
    path: [],
    why: NO_EVENT,
    steps: [no("closed", NO_EVENT), no("wait", "The waitlist is not read here yet."), no("early", NO_SERVER_EVENTS), no("waiting", NO_SERVER_EVENTS), no("open", NO_EVENT)],
  },
  {
    id: "ujdaily",
    title: "The daily loop",
    path: ["today", "q1", "chosen", "marked", "tf"],
    steps: [
      at("today", pg("/today"), pg("/dashboard")),
      at("q1", ev("question.shown")),
      at("chosen", ev("answer.changed")),
      at("marked", ev("answer.submitted")),
      at("tf", ev("answer.submitted", { modality: "true_false" })),
      at("report", d1("reports.sent")),
      no("end", "The end of a Quest sends no event."),
      at("rev", pg("/review"), pg("/revision")),
    ],
  },
  {
    id: "ujprac",
    title: "Build a practice set",
    path: ["builder", "session", "end"],
    steps: [
      at("builder", pg("/practice/new"), pg("/practice/build")),
      no("formats", NO_EVENT),
      no("count", NO_EVENT),
      no("zero", NO_EVENT),
      at("session", pg("/practice/s/*"), pg("/practice/go")),
      at("end", pg("/practice/done")),
    ],
  },
  {
    id: "ujmock",
    title: "Sit a mock exam",
    path: ["pick", "sit", "marked"],
    steps: [
      at("pick", pg("/mocks"), pg("/mocks/new"), pg("/mocks/papers")),
      at("sit", d1("mocks.started")),
      no("confirm", NO_EVENT),
      no("auto", "A mock that ran out of time is not told apart from one handed in."),
      at("marked", d1("mocks.submitted")),
      at("review", pg("/mocks/handed")),
    ],
  },
  {
    id: "ujrev",
    title: "Revision",
    path: ["due", "card"],
    steps: [at("due", pg("/review"), pg("/revision")), at("card", ev("answer.submitted", { activity: "review" })), no("done", NO_EVENT)],
  },
  {
    id: "ujlearn",
    title: "Learn a topic",
    path: ["list", "cover", "case"],
    steps: [
      at("list", pg("/learn"), pg("/lessons")),
      at("cover", pg("/learn/*"), pg("/lessons/*")),
      at("case", pg("/learn/*/*")),
      no("practise", NO_EVENT),
      no("done", NO_EVENT),
    ],
  },
  {
    id: "ujrep",
    title: "Report a mistake",
    path: ["sent"],
    steps: [no("q", NO_EVENT), no("why", NO_EVENT), at("sent", d1("reports.sent")), no("fixed", "The answer to a report is not read here yet."), no("stands", "The answer to a report is not read here yet.")],
  },
  {
    id: "ujsub",
    title: "Add a missing question",
    path: ["lib", "upload", "reading"],
    steps: [
      at("lib", pg("/library")),
      at("upload", pg("/library/add"), pg("/add")),
      at("reading", d1("submissions.sent")),
      no("live", "The result of a submission is not read here yet."),
      no("dup", "The result of a submission is not read here yet."),
    ],
  },
  {
    id: "ujassistant",
    title: "Ask Assistant",
    path: ["home", "stream"],
    steps: [
      at("home", pg("/assistant")),
      at("stream", d1("assistant.thread")),
      no("answer", "No event says a Assistant answer was shown (assistant.asked is not sent)."),
      at("quiz", pg("/assistant/practice")),
      no("quizdone", NO_EVENT),
      no("out", NO_EVENT),
    ],
  },
  {
    id: "ujroleplay",
    title: "Roleplay a patient",
    path: ["ward", "setup", "history", "marks"],
    steps: [
      at("ward", pg("/roleplay"), pg("/roleplay/patients")),
      at("setup", pg("/roleplay/new")),
      no("mic", NO_EVENT),
      no("typed", NO_EVENT),
      at("history", d1("roleplay.started")),
      no("exam", NO_EVENT),
      no("tests", NO_EVENT),
      no("present", NO_EVENT),
      at("marks", d1("roleplay.finished")),
    ],
  },
  {
    id: "ujcred",
    title: "Buy credits",
    path: ["packs"],
    steps: [no("low", NO_EVENT), at("packs", pg("/roleplay/credits"), pg("/roleplay/credits/buy")), no("done", "Credit purchases are not read here yet.")],
  },
  {
    id: "ujgroup",
    title: "A study group",
    path: ["make", "join", "board"],
    steps: [
      at("make", pg("/groups")),
      no("invite", NO_EVENT),
      at("join", d1("groups.joined")),
      no("paygrp", NO_SERVER_EVENTS),
      at("board", pg("/groups/*")),
      no("mockset", NO_EVENT),
      no("results", NO_EVENT),
    ],
  },
  {
    id: "ujacct",
    title: "Account: pause, switch MB, Chatbot",
    // three branches from Me, not one path: each branch is counted on its own, with no drop-off between them
    path: [],
    steps: [
      at("me", pg("/me"), pg("/settings")),
      no("pause", NO_EVENT),
      at("paused", d1("pauses.started")),
      no("switch", NO_EVENT),
      no("switched", NO_EVENT),
      no("tg", NO_EVENT),
      at("tgdone", d1("chatbot.linked")),
    ],
  },
  {
    id: "ujrep2",
    title: "Class rep and ambassador",
    path: [],
    why: "Ambassadors are chosen by the team, and their link clicks are not sent as events.",
    steps: [no("picked", NO_EVENT), no("link", NO_EVENT), no("slides", NO_EVENT), no("lib", NO_EVENT)],
  },
];

export const journeyFlow = (id: string) => JOURNEY_FLOWS.find((f) => f.id === id) ?? null;

/** One screen's figures. Every number is null when the screen is not measured. */
export type JourneyStepUsage = {
  id: string;
  measured: boolean;
  /** Where the figure comes from: the event log, a D1 record, or both. */
  source: "events" | "d1" | "both" | null;
  why: string | null;
  /** Users (and visitors, before sign-in) who reached it in the window. */
  reached: number | null;
  /** The share of the flow's starters. */
  share: number | null;
  /** On the path: the next measured screen, how many of those who reached this went on to it, how many did not. */
  next: string | null;
  wentOn: number | null;
  stopped: number | null;
  /** On the path: the earlier measured screen the time is counted from, and the median time since it (ms). */
  from: string | null;
  medMs: number | null;
  /** Errors raised on this screen's page; null when no page is matched. */
  errors: number | null;
};

export type JourneyFlowUsage = {
  id: string;
  /** The measured screens most people walk in order (the funnel). Empty when the flow has no single path. */
  path: string[];
  /** False: nothing in the flow can be measured (`why` says why). */
  measured: boolean;
  why: string | null;
  /** Everyone seen on any measured screen of the path. */
  starters: number | null;
  /** The last measured screen of the path, and the share of starters who reached it. */
  end: string | null;
  finished: number | null;
  conv: number | null;
  /** Median time from the first to the last measured screen of the path (ms), for those who reached both. */
  medTotalMs: number | null;
  errors: number | null;
  /** The measured path screen where the most users stopped. */
  biggest: { id: string; stopped: number; rate: number } | null;
  steps: JourneyStepUsage[];
};

export type JourneysReport =
  | {
      ok: true;
      days: number;
      generatedAt: number;
      /** The event log or a record list hit its row cap: the figures are a floor. */
      truncated: boolean;
      /** Every figure counts the event log's own sampling (SUM of _sample_interval) and leaves the team's accounts out. */
      flows: JourneyFlowUsage[];
    }
  | { ok: false; days: number; reason: string };

export type JourneyPerson = {
  id: string;
  name: string | null;
  email: string | null;
  school: string | null;
  exam: string | null;
  plan: string | null;
  /** member | paused | lapsed | none */
  status: string;
  /** When they first reached the screen in the window (ms). */
  at: number;
  /** "on" went to the next measured screen, "stopped" did not, "end" the last screen, null off the path. */
  outcome: "on" | "stopped" | "end" | null;
};

export type JourneyPeople =
  | {
      ok: true;
      flow: string;
      step: string;
      days: number;
      /** Users named here, newest first; `anonymous` more visitors reached it before signing in. */
      people: JourneyPerson[];
      total: number;
      anonymous: number;
      next: string | null;
      generatedAt: number;
    }
  | { ok: false; flow: string; step: string; days: number; reason: string };
