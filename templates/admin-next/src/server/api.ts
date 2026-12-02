import "server-only";
import { treaty } from "@elysiajs/eden";
import type { App } from "@app/api";
/** The header naming which build is calling (R0): the API logs it with every request. */
const CLIENT_HEADER = "x-app-client";

export const API_URL = process.env.API_URL ?? "http://localhost:4000";

/**
 * Typed API client. Server-only: the browser never talks to the API or holds its token.
 * `extra` carries per-request headers, e.g. clientHeaders() on sign-in.
 */
/** Which build is calling: the API logs it and answers 426 to a build below the minimum for its kind. */
export const clientHeader = (): Record<string, string> => (process.env.APP_CLIENT_VERSION ? { [CLIENT_HEADER]: `admin/${process.env.APP_CLIENT_VERSION}` } : {});

export const api = (token?: string | null, extra: Record<string, string> = {}) =>
  // parseDate off: Eden would turn every date-like string ("2026-09-29", ISO times) into a Date, while the
  // shared types (and the pages that read them) say string. Callers parse dates where they need one.
  treaty<App>(API_URL, { parseDate: false, headers: { ...clientHeader(), ...extra, ...(token ? { authorization: `Bearer ${token}` } : {}) } });

export type ApiFailure = { error: string; message: string; retryAfter?: number };

/** Turns an Eden error into the { error, message } shape the API sends, whatever went wrong. */
export function failure(err: { status: unknown; value: unknown } | null): ApiFailure {
  const v = err?.value as Partial<ApiFailure> | string | undefined;
  if (v && typeof v === "object" && v.message) return { error: v.error ?? "error", message: v.message, retryAfter: v.retryAfter };
  if (err?.status === 422) return { error: "invalid", message: "Check the details and try again." };
  return { error: "unavailable", message: "the app is having trouble right now. Try again in a moment." };
}
