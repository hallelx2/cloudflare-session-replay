"use client";

import { browserSession, type ClientEventName, createTracker, type EventBatch, type EventProps, type Tracker } from "../shared";

/*
 * The web's event log client (the app Insights): one tracker per page, on the shared createTracker. Events go
 * in batches to the site's own /api/events (which adds the signed-in user's token and forwards to the API), and by
 * beacon as the page closes; unsent ones wait in localStorage and go with the next page. Nothing runs on the server.
 * Events carry ids and labels only, never a question's text or an answer's content.
 */

const ANON_KEY = "app_anon";
const QUEUE_KEY = "app_events_q";
const ENDPOINT = "/api/events";

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The browser's anonymous id: made once, kept in localStorage (a fresh one per visit when storage is blocked). */
function anonId(): string {
  const s = store();
  try {
    const have = s?.getItem(ANON_KEY);
    if (have) return have;
    const made = crypto.randomUUID();
    s?.setItem(ANON_KEY, made);
    return made;
  } catch {
    return crypto.randomUUID();
  }
}

/** Sends a batch: true when it was taken, or refused as malformed (resending it would never succeed). */
async function send(batch: EventBatch): Promise<boolean> {
  const res = await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(batch), keepalive: true });
  if (res.ok) return true;
  // 429 (slow down) and 5xx are worth another try; any other refusal is about the batch itself
  return res.status !== 429 && res.status < 500;
}

function beacon(batch: EventBatch): boolean {
  try {
    return navigator.sendBeacon(ENDPOINT, new Blob([JSON.stringify(batch)], { type: "application/json" }));
  } catch {
    return false;
  }
}

let tracker: Tracker | null = null;

/** The page's tracker, made on first use in the browser; null on the server. */
export function getTracker(): Tracker | null {
  if (typeof window === "undefined") return null;
  if (tracker) return tracker;
  const s = store();
  tracker = createTracker({
    channel: "web",
    appVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? null,
    anon: anonId(),
    send,
    beacon,
    // the session cookie and the device context (R0)
    ...browserSession("newweb", process.env.NEXT_PUBLIC_APP_VERSION ?? null),
    storage: {
      load: () => {
        try {
          return s?.getItem(QUEUE_KEY) ?? null;
        } catch {
          return null;
        }
      },
      save: (v) => {
        try {
          s?.setItem(QUEUE_KEY, v);
        } catch {
          /* kept in memory until sent */
        }
      },
    },
  });
  return tracker;
}

/** Records an event (typed from the shared list); a no-op on the server or where the tracker isn't set up. */
export function track<N extends ClientEventName>(name: N, ...props: keyof EventProps<N> extends never ? [] : [EventProps<N>]) {
  getTracker()?.track(name, ...props);
}
