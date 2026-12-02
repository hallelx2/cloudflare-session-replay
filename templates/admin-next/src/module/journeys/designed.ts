import "server-only";
import type { JourneyMoment } from "@app/shared";
import { journey } from "./data";

/** Where a real moment sits in the designed flows: the journey and state the canvas drew for it. */
export type Designed = { journey: string; journeyTitle: string; state: string; title: string; mini: string; kind: "drawer" | "phone"; reached: string[] };

const ONB: Record<string, string> = { habits: "habit" };

function place(m: JourneyMoment): [string, string] | null {
  const k = m.kind;
  const step = /^Finished “(.+)” step$/.exec(m.title)?.[1] ?? /^Saw the “(.+)” step/.exec(m.title)?.[1];
  if (k === "site.landed" || k === "referral.clicked") return ["ujsign", "land"];
  if (k === "signup.started") return ["ujsign", "email"];
  if (k === "signup.completed" || k === "users") return ["ujsign", "new"];
  if ((k === "onboarding.step" || k === "onboarding.viewed") && step) return ["ujonb", ONB[step] ?? step];
  if (k === "supporter.check") return ["ujonb", "sup"];
  if (k === "profiles") return ["ujonb", "done"];
  if (k === "pricing.viewed") return ["ujpay", "months"];
  if (k === "checkout.started" || (k === "payments" && m.title.startsWith("Opened"))) return ["ujpay", "method"];
  if (k === "checkout.abandoned" || k === "payment.failed") return ["ujpay", "stuck"];
  if (k === "payment.confirmed" || (k === "payments" && m.title.startsWith("Paid"))) return ["ujpay", "paid"];
  if (k === "answers") return m.title.startsWith("Mock") ? ["ujmock", "marked"] : m.title.startsWith("Revised") ? ["ujrev", "card"] : ["ujdaily", "q1"];
  if (k === "practice.first_question" || k === "practice.tenth_question") return ["ujdaily", "marked"];
  if (k === "study_sessions") return ["ujmock", m.bad ? "sit" : "marked"];
  if (k === "notes" || k === "slides" || k === "video") return ["ujlearn", "cover"];
  if (k === "question_reports" || k === "flags") return ["ujrep", "sent"];
  if (k === "question_submissions") return ["ujsub", "upload"];
  if (k === "assistant" || k === "assistant_threads") return ["ujassistant", "answer"];
  if (k === "roleplay_sessions") return ["ujroleplay", m.bad ? "history" : "marks"];
  if (k === "study_group_members") return ["ujgroup", "join"];
  if (k === "membership_pauses" || k === "membership.paused") return ["ujacct", m.title.startsWith("Resumed") ? "me" : "paused"];
  if (k === "chatbot_links") return ["ujacct", "tgdone"];
  return null;
}

/** The designed state for each moment that has one, keyed by moment id, plus each state's map copy (sent once). */
export function designedFor(moments: JourneyMoment[]): { at: Record<string, string>; states: Record<string, Designed> } {
  const at: Record<string, string> = {};
  const states: Record<string, Designed> = {};
  for (const m of moments) {
    const p = place(m);
    if (!p) continue;
    const j = journey(p[0]);
    const s = j?.states.find((x) => x.id === p[1]);
    if (!j || !s) continue;
    const key = `${j.id}/${s.id}`;
    at[m.id] = key;
    states[key] ??= { journey: j.id, journeyTitle: j.title, state: s.id, title: s.title, mini: s.mini, kind: j.kind, reached: [] };
  }
  // Every state the user reached in each designed journey, so the flow can light them all.
  const reached: Record<string, Set<string>> = {};
  for (const d of Object.values(states)) (reached[d.journey] ??= new Set()).add(d.state);
  for (const d of Object.values(states)) d.reached = [...(reached[d.journey] ?? [])];
  return { at, states };
}
