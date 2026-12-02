"use client";

import { browserSession, type EventBatch, installErrorReporter, isSessionId } from "@app/shared";
import { useEffect } from "react";

/**
 * What breaks in the admin's own pages (R1): uncaught errors and unhandled rejections become
 * `error.raised` on the API's event log (channel admin), through the same-origin /admin-events route, so the Errors
 * page lists the admin's faults beside the users'. At most 10 a page and each once (installErrorReporter); sent
 * within a few seconds, and by beacon when the tab hides. Renders nothing.
 */
const ENDPOINT = "/admin-events";
const ANON_KEY = "app_anon";

function randomId(): string {
  const a = new Uint8Array(16);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function anon(): string {
  try {
    const v = localStorage.getItem(ANON_KEY);
    if (v && /^[A-Za-z0-9_-]{8,64}$/.test(v)) return v;
    const id = randomId();
    localStorage.setItem(ANON_KEY, id);
    return id;
  } catch {
    return randomId();
  }
}

export function ErrorReporter({ build }: { build: string | null }) {
  useEffect(() => {
    const s = browserSession("admin", build);
    let session = s.adopt();
    if (!session || !isSessionId(session)) session = randomId();
    s.onActive(session);
    const queue: EventBatch["events"] = [];
    const batch = (): string => JSON.stringify({ anon: anon(), channel: "admin", session, appVersion: build, events: queue.splice(0, queue.length) } satisfies EventBatch);
    const send = () => {
      if (!queue.length) return;
      void fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: batch(), keepalive: true, credentials: "same-origin" }).catch(() => {
        // The admin's own error log is best effort: a page that can't reach it carries on.
      });
    };
    const beacon = () => {
      if (!queue.length) return;
      if (!navigator.sendBeacon?.(ENDPOINT, new Blob([batch()], { type: "application/json" }))) send();
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = installErrorReporter(
      (props) => {
        queue.push({ id: randomId(), name: "error.raised", ts: Date.now(), props });
        if (!timer) timer = setTimeout(() => {
          timer = null;
          send();
        }, 3000);
      },
      { site: "admin" },
    );
    const onHide = () => document.visibilityState === "hidden" && beacon();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", beacon);
    return () => {
      stop();
      if (timer) clearTimeout(timer);
      send();
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", beacon);
    };
  }, [build]);
  return null;
}
