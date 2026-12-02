/** Figures as the admin boards print them: money without kobo, counts with separators, shares as whole percents. */

export function money(v: string | number | null | undefined): string {
  if (v == null || v === "") return "—";
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? `$${Math.round(n).toLocaleString("en-GB")}` : "—";
}

/** Naira for a big figure in a tile: $1.12M from a million, $840k from ten thousand, otherwise in full. */
export function nairaShort(v: string | number | null | undefined): string {
  const n = typeof v === "number" ? v : Number(v);
  if (v == null || v === "" || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (Math.abs(n) >= 1e4) return `$${Math.round(n / 1e3)}k`;
  return money(n);
}

export function num(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-GB");
}

/** `part` of `whole` as a whole percent, or a dash when there is no whole. */
export function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}

/** How long ago, short: "now", "12m", "3h", "4d", "2w". */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 14 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return `${Math.floor(s / (7 * 86_400))}w`;
}

/** Today in WAT, as the page header says it: "Sunday 25 October, 03:10 WAT". */
export function watNow(now = Date.now()): string {
  const d = new Date(now);
  const day = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  return `${day}, ${time} WAT`;
}
