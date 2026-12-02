import type { Metadata } from "next";
import { type ErrorDetail, type ErrorKind, type ErrorList, type ErrorTab, ErrorsView } from "@/module/errors/ErrorsView";
import { api } from "@/server/api";
import { requestNow } from "@/server/clock";
import { requireAdmin } from "@/server/session";

export const metadata: Metadata = { title: "Errors" };

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const FP = /^[ac]:[0-9a-f]{8}$/;

export default async function Page({ searchParams }: PageProps<"/errors">) {
  const s = await requireAdmin();
  const p = await searchParams;
  const tab: ErrorTab = p.tab === "resolved" || p.tab === "ignored" || p.tab === "all" ? p.tab : "open";
  const kind: ErrorKind | undefined = p.kind === "client" || p.kind === "api" ? p.kind : undefined;
  const q = str(p.q)?.slice(0, 80);
  const cursor = str(p.cursor)?.slice(0, 200);
  const a = api(s.token);
  const { data } = await a.admin.errors.get({ query: { status: tab, ...(kind ? { kind } : {}), ...(q ? { q } : {}), ...(cursor ? { cursor } : {}), limit: 60 } });
  const list = (data as ErrorList | null) ?? null;
  const want = str(p.sel);
  const fp = want && FP.test(want) ? want : list?.groups[0]?.fingerprint;
  const detail = fp ? (((await a.admin.errors({ fp }).get()).data as ErrorDetail | null) ?? null) : null;
  return <ErrorsView list={list} detail={detail} tab={tab} kind={kind} q={q} sel={fp} cursor={cursor} now={requestNow()} failed={!data} />;
}
