/*
 * replay.example.com (R4): where admin plays a user's recorded visit through our own site.
 *
 * Admin's player frames https://replay.example.com/__replay?t=<play token>&seed=<n>&path=<first page>. The router asks
 * the API whether the token holds (GET /replay/check), keeps it in a cookie on this host only (so the admin's own
 * example.com tabs are never in replay mode), and from then on sends every request on this host to the site the user
 * used, with:
 *  - none of the admin's cookies, and a stand-in session so the site renders its signed-in pages;
 *  - the play token and the step being played as headers, which each site forwards to the API, where every call is
 *    answered from the visit's recording before any route runs (apps/api, replayed());
 *  - the replay driver injected at the top of every page (src/driver.gen.ts), which plays the steps admin posts to it;
 *  - framing allowed for admin's hosts only, and nothing kept by any cache.
 */
// driver.gen.ts is built from shared/replay-driver.ts: `export const DRIVER_JS = <bundled source as a string>` (see reference/player.md).
import { DRIVER_JS } from "./driver.gen";
import { cookieOf } from "../api/support";

export const REPLAY_HOST = "replay.example.com";
export const PLAY_COOKIE = "app_replay";
export const PLAY_SITE_COOKIE = "app_replay_site";
export const PLAY_SEED_COOKIE = "app_replay_seed";
/** Written by the driver before each step: the user's clock at that step. */
export const PLAY_AT_COOKIE = "app_replay_at";
export const PLAY_HEADER = "x-app-replay";
export const PLAY_AT_HEADER = "x-app-replay-at";
/** The session cookie the sites look for before they render a signed-in page; its value never reaches the API as a sign-in. */
export const STAND_IN_SESSION = "replay";
/** The admin hosts allowed to frame a play and to drive it. */
export const ADMIN_ORIGINS = ["https://admin.example.com"];

/** Your sites behind the replay host (one is fine). Rename to match the Fetcher bindings in Env. */
export type PlaySite = "classic" | "next" | "v3";
type Check = { session: string; until: number; site: string; viewport: unknown; build: string | null };
type Env = { CLASSIC: Fetcher; NEXT: Fetcher; V3: Fetcher; API: Fetcher };

/** The router's site for the recorder's site name. A visit the API opened before any page sent a chunk is a server-rendered site's. */
export function playSite(site: string | null | undefined): PlaySite {
  if (site === "web" || site === "classic") return "classic";
  if (site === "v3") return "v3";
  return "next";
}

/** A first page to open: a path on this host, else home. */
export function playPath(p: string | null): string {
  if (!p || !p.startsWith("/") || p.startsWith("//") || p.startsWith("/\\") || p.length > 512 || /[\u0000-\u001f]/.test(p)) return "/";
  if (p.startsWith("/__replay")) return "/";
  return p;
}

// Checked tokens, per isolate: the API is asked once a minute per play, not on every file of every page.
const checked = new Map<string, { at: number; ok: Check | null }>();

/** Forget every checked play (tests). */
export function forgetChecks(): void {
  checked.clear();
}

async function check(env: Env, token: string | null, now: number): Promise<Check | null> {
  if (!token) return null;
  const hit = checked.get(token);
  if (hit && now - hit.at < 60_000) return hit.ok && hit.ok.until > now ? hit.ok : null;
  const r = await env.API.fetch(`https://api.example.com/replay/check?t=${encodeURIComponent(token)}`).catch(() => null);
  const ok = r?.ok ? ((await r.json().catch(() => null)) as Check | null) : null;
  if (checked.size > 200) checked.clear();
  checked.set(token, { at: now, ok });
  return ok;
}

const text = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": `frame-ancestors ${ADMIN_ORIGINS.join(" ")}` } });

const cookie = (name: string, value: string, maxAge: number, httpOnly = true) =>
  `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax${httpOnly ? "; HttpOnly" : ""}`;

/** The request the site gets: its method, path and body, the stand-in session, and the play as headers. */
export function playRequest(req: Request, token: string, at: string | null): Request {
  const headers = new Headers(req.headers);
  headers.delete("cookie");
  headers.delete("authorization");
  headers.set("cookie", `app_session=${STAND_IN_SESSION}`);
  headers.set(PLAY_HEADER, token);
  if (at && /^\d{13}$/.test(at)) headers.set(PLAY_AT_HEADER, at);
  else headers.delete(PLAY_AT_HEADER);
  return new Request(req.url, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? null : req.body, redirect: "manual" });
}

/** A site's answer made safe to frame for admin and never kept; a page gets the driver first thing in its head. */
export function playResponse(res: Response, cfg: { seed: number; at: number | null }): Response {
  const out = new Response(res.body, res);
  out.headers.delete("x-frame-options");
  const csp = out.headers.get("content-security-policy");
  const frame = `frame-ancestors ${ADMIN_ORIGINS.join(" ")}`;
  out.headers.set("content-security-policy", csp ? `${csp.replace(/frame-ancestors[^;]*;?\s*/i, "").trim().replace(/;?$/, ";")} ${frame}`.trim() : frame);
  out.headers.set("cache-control", "no-store");
  out.headers.set("x-robots-tag", "noindex");
  // the site's cookies are its own business on its own host; here only the play's cookies may be set
  out.headers.delete("set-cookie");
  if (!(out.headers.get("content-type") ?? "").includes("text/html")) return out;
  const config = JSON.stringify({ origins: ADMIN_ORIGINS, seed: cfg.seed, at: cfg.at }).replace(/</g, "\\u003c");
  const script = `<script data-mbp-replay="driver">${DRIVER_JS}\nAppReplayDriver(${config});</script>`;
  return new HTMLRewriter()
    .on("head", {
      element(el) {
        el.prepend(script, { html: true });
      },
    })
    .transform(out);
}

/** Every request on replay.example.com. */
export async function handleReplay(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/__replay") {
    const token = url.searchParams.get("t");
    const play = await check(env, token, now);
    if (!play || !token) return text(401, "This play has ended or was never started. Open the visit again from admin.");
    const seed = Math.max(0, Math.floor(Number(url.searchParams.get("seed")) || 0)) >>> 0;
    const maxAge = Math.max(1, Math.floor((play.until - now) / 1000));
    const headers = new Headers({ location: playPath(url.searchParams.get("path")), "cache-control": "no-store", "content-security-policy": `frame-ancestors ${ADMIN_ORIGINS.join(" ")}` });
    headers.append("set-cookie", cookie(PLAY_COOKIE, token, maxAge));
    headers.append("set-cookie", cookie(PLAY_SITE_COOKIE, playSite(play.site), maxAge));
    headers.append("set-cookie", cookie(PLAY_SEED_COOKIE, String(seed), maxAge));
    return new Response(null, { status: 303, headers });
  }
  const cookies = req.headers.get("cookie");
  const token = cookieOf(cookies, PLAY_COOKIE);
  const play = await check(env, token, now);
  if (!play || !token) return text(401, "This play has ended. Open the visit again from admin.");
  const site = playSite(play.site);
  const target = site === "v3" ? env.V3 : site === "classic" ? env.CLASSIC : env.NEXT;
  const at = cookieOf(cookies, PLAY_AT_COOKIE);
  const res = await target.fetch(playRequest(req, token, at));
  return playResponse(res, { seed: Number(cookieOf(cookies, PLAY_SEED_COOKIE)) || 0, at: at && /^\d{13}$/.test(at) ? Number(at) : null });
}
