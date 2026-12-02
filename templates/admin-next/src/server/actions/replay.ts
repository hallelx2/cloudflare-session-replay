"use server";

import { revalidatePath } from "next/cache";
import { traceDays } from "@/module/replay/timeline";
import { api, failure } from "../api";
import { sessionToken } from "../session";

type Result = { ok: true } | { ok: false; message: string };

export type TraceSpan = { kind: "d1" | "fetch" | "r2" | "do" | "service"; name: string; at: number; ms: number; rowsRead?: number; rowsWritten?: number; dbMs?: number; retries?: number; status?: number; error?: string };
export type Trace = { request: string; session: string | null; method: string; route: string; path: string; status: number; ms: number; at: number; error?: { message: string; stack?: string }; spans: TraceSpan[]; dropped: number };

const REQUEST = /^[0-9a-f-]{36}$/;
const SESSION = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * One request's waterfall (R2/R4): what the API did for a call the user's page made, D1 statements and
 * outbound calls with their times. Audited by the API as `trace.view`. A request kept no full trace when it was fast
 * and fine and the visit was not recorded in full.
 */
export async function traceAction(request: string, session: string, at: number): Promise<{ ok: true; trace: Trace } | { ok: false; message: string }> {
  const token = await sessionToken();
  if (!token) return { ok: false, message: "Signed out" };
  if (!REQUEST.test(request) || !SESSION.test(session)) return { ok: false, message: "Not a request of this visit" };
  const a = api(token);
  for (const day of traceDays(at)) {
    const { data, error, status } = await a.admin.traces({ request }).get({ query: { day, session } });
    if (data) return { ok: true, trace: data as unknown as Trace };
    if (status !== 404) return { ok: false, message: failure(error).message };
  }
  return { ok: false, message: "No trace kept for this request: it was quick and fine, so only its summary was logged." };
}

/** Follow a user: every visit of theirs is recorded in full for `days` (1–14). Audited with the reason. */
export async function watchAction(userId: string, days: number, reason: string): Promise<Result> {
  const token = await sessionToken();
  if (!token) return { ok: false, message: "Signed out" };
  const { error } = await api(token).admin.replay.watch.post({ userId, days, reason });
  if (error) return { ok: false, message: failure(error).message };
  revalidatePath("/replay");
  return { ok: true };
}

/** Stop following a user. Audited with the reason. */
export async function unwatchAction(userId: string, reason: string): Promise<Result> {
  const token = await sessionToken();
  if (!token) return { ok: false, message: "Signed out" };
  const { error } = await api(token).admin.replay.watch({ userId }).delete(undefined, { query: { reason } });
  if (error) return { ok: false, message: failure(error).message };
  revalidatePath("/replay");
  return { ok: true };
}
