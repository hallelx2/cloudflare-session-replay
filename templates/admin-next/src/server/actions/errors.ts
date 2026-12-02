"use server";

import { revalidatePath } from "next/cache";
import { api, failure } from "../api";
import { sessionToken } from "../session";

type Result = { ok: true } | { ok: false; message: string };

/** Resolve, ignore or reopen an error group (R1), with the reason the audit log keeps. */
export async function setErrorStatusAction(fingerprint: string, status: "open" | "resolved" | "ignored", reason: string): Promise<Result> {
  const token = await sessionToken();
  if (!token) return { ok: false, message: "Signed out" };
  const { error } = await api(token).admin.errors({ fp: fingerprint }).status.post({ status, reason });
  if (error) return { ok: false, message: failure(error).message };
  revalidatePath("/errors");
  return { ok: true };
}
