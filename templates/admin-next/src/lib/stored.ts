"use client";

import { useSyncExternalStore } from "react";

/**
 * A per-viewer setting kept in localStorage (the rail, the theme, following a feed), read without an effect so the
 * first client render and every later change agree. Storage that throws (a private window) reads as the fallback.
 */
const EVENT = "hy-stored";
const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};
export function useStored(key: string, fallback: string): string {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(key) ?? fallback;
      } catch {
        return fallback;
      }
    },
    () => fallback,
  );
}
export function setStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
  window.dispatchEvent(new Event(EVENT));
}
