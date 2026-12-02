"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useState, useSyncExternalStore, useTransition } from "react";
import { Icon } from "@/components/ui";

/**
 * What happened, said where you'll see it: every write in the admin raises a toast (bottom right, polite for a
 * success, an alert for a failure), whether or not the form that ran it is still on screen. A form that also shows
 * its message inline uses `useMsg`, which does both.
 */
export type ToastMsg = { ok: boolean; t: ReactNode };
type Item = ToastMsg & { id: number };

let items: Item[] = [];
let next = 1;
const subs = new Set<() => void>();
const emit = () => {
  for (const f of subs) f();
};
const SHOWN_MS = { ok: 5000, err: 9000 };

export function dismiss(id: number) {
  items = items.filter((x) => x.id !== id);
  emit();
}

export function toast(m: ToastMsg) {
  const id = next++;
  // Three at most: the oldest goes first.
  items = [...items.slice(-2), { ...m, id }];
  emit();
  setTimeout(() => dismiss(id), m.ok ? SHOWN_MS.ok : SHOWN_MS.err);
  return id;
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
const EMPTY: Item[] = [];

/** Mounted once, in the shell. */
export function Toaster() {
  const list = useSyncExternalStore(
    subscribe,
    () => items,
    () => EMPTY,
  );
  return (
    <div className="toasts" aria-live="polite">
      {list.map((x) => (
        <div key={x.id} className={`toast ${x.ok ? "ok" : "err"}`} role={x.ok ? "status" : "alert"}>
          <span className={`ico-t ${x.ok ? "lime" : "bad"}`}>
            <Icon name={x.ok ? "check-circle:fill" : "warning-circle:fill"} size={16} />
          </span>
          <span className="grow">{x.t}</span>
          <button type="button" className="ib sm" aria-label="Dismiss" onClick={() => dismiss(x.id)}>
            <Icon name="x:bold" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** A form's own message, shown inline and raised as a toast at the same time. `null` clears the inline one. */
export function useMsg<M extends ToastMsg | null = { ok: boolean; t: string } | null>(): [M | null, (m: M | null) => void] {
  const [m, setM] = useState<M | null>(null);
  const set = useCallback((v: M | null) => {
    setM(v);
    if (v) toast(v);
  }, []);
  return [m, set];
}

/** The same for forms that keep only an error string inline. */
export function useErr(): [string | null, (m: string | null) => void] {
  const [m, setM] = useState<string | null>(null);
  const set = useCallback((v: string | null) => {
    setM(v);
    if (v) toast({ ok: false, t: v });
  }, []);
  return [m, set];
}

/**
 * Go somewhere after a write, staying busy until the new page has arrived (a bare router.push hands the button back at
 * once, so for a few seconds it looks as if nothing happened).
 */
export function useGo(): [boolean, (href: string) => void] {
  const router = useRouter();
  const [pending, start] = useTransition();
  const go = useCallback((href: string) => start(() => router.push(href)), [router]);
  return [pending, go];
}
