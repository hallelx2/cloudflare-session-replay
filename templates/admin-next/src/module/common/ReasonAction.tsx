"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { Icon } from "@/components/ui";
import { useMsg } from "@/module/common/toast";

type Result = { ok: true } | { ok: false; message: string };

/**
 * A write that needs a reason (it goes to the audit log under your name): the reason field, the button, and what
 * happened. `act` is a server action bound to its target.
 */
export function ReasonAction({
  act,
  label,
  icon = "check:bold",
  placeholder,
  done,
  kind = "lime",
  field = "Reason (goes in the audit log)",
  max = 300,
  children,
}: {
  act: (reason: string) => Promise<Result>;
  label: string;
  icon?: string;
  placeholder: string;
  done: string;
  kind?: "lime" | "line" | "bad";
  /** The field's label, when the text is more than a reason (a reviewer's note the maker reads). */
  field?: string;
  max?: number;
  children?: ReactNode;
}) {
  const router = useRouter();
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useMsg();
  return (
    <form
      className="col"
      style={{ gap: 10 }}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        const r = await act(why.trim());
        setBusy(false);
        if (!r.ok) return setMsg({ ok: false, t: r.message });
        setMsg({ ok: true, t: done });
        setWhy("");
        router.refresh();
      }}
    >
      <label className="fld">
        <span>{field}</span>
        <input className="inp" value={why} maxLength={max} placeholder={placeholder} onChange={(e) => setWhy(e.target.value)} required />
      </label>
      <div className="row" style={{ flexWrap: "wrap" }}>
        {children}
        <button type="submit" className={`btn sm ${kind}`} disabled={busy || !why.trim()}>
          <Icon name={icon} size={15} />
          {busy ? "Working…" : label}
        </button>
        {msg ? <span className={`fmsg ${msg.ok ? "ok" : "err"}`}>{msg.t}</span> : null}
      </div>
    </form>
  );
}
