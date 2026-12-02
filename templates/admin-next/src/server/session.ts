import "server-only";
/** The signed-in account as the API's GET /me returns it: only what the gate reads. */
type Me = { id: string; email: string; admin: boolean };
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { api } from "./api";

/** The admin session cookie, as on admin.example.com; each host keeps its own, and the user site's is separate. */
export const SESSION_COOKIE = "app_admin";

export async function sessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

/** The signed-in account, or null. One API call per request. */
export const getSession = cache(async (): Promise<(Me & { token: string }) | null> => {
  const token = await sessionToken();
  if (!token) return null;
  const { data } = await api(token).me.get();
  return data ? { ...(data as Me), token } : null;
});

/** The gate for every page: signed in, and one of ADMIN_EMAILS. The API checks each call again. */
export async function requireAdmin() {
  const s = await getSession();
  if (!s) redirect("/signin");
  if (!s.admin) redirect("/signin?error=not_admin");
  return s;
}

export async function setSessionCookie(token: string, expiresAt: number) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(expiresAt),
  });
}

export async function clearSessionCookie() {
  (await cookies()).delete(SESSION_COOKIE);
}
