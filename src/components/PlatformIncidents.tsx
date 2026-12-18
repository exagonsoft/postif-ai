"use client";

import React, { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";

export interface IncidentRow { id: number; key: string; source: string; message: string; count: number; firstAt: string; lastAt: string }

/** Open platform incidents. Resolving one clears it; if the failure happens again it reopens and emails again. */
export function PlatformIncidents({ initial }: { initial: IncidentRow[] }) {
  const { t, formatDate, formatNumber } = useAppLanguage();
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");

  async function resolve(id: number) {
    setBusy(id); setError("");
    try {
      const response = await fetch("/api/admin/incidents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      if (!response.ok) throw new Error();
      setRows(current => current.filter(row => row.id !== id));
    } catch { setError(t("admin.incidents.failed")); }
    finally { setBusy(null); }
  }

  const when = (value: string) => formatDate(new Date(value), { dateStyle: "short", timeStyle: "short" });
  return <section className="surface-card rounded-3xl p-6" data-incidents>
    <h2 className="text-base font-bold">{t("admin.incidents.title")}</h2>
    <p className="mt-2 text-xs text-[var(--text-muted)]">{t("admin.incidents.help")}</p>
    {error && <p role="alert" className="mt-3 text-sm text-rose-600">{error}</p>}
    {rows.length ? <ul className="mt-4 space-y-3">{rows.map(row => <li key={row.id} className="elevated-card rounded-2xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-all font-mono text-xs font-semibold">{row.key}</p>
          <p className="mt-1 break-words text-sm">{row.message}</p>
          <p className="mt-2 text-xs text-[var(--text-muted)]">{t("admin.incidents.meta", { count: formatNumber(row.count), first: when(row.firstAt), last: when(row.lastAt) })}</p>
        </div>
        <button type="button" disabled={busy !== null} onClick={() => resolve(row.id)}
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold disabled:opacity-50">
          <CheckCircle2 size={14} aria-hidden />{busy === row.id ? t("admin.incidents.resolving") : t("admin.incidents.resolve")}
        </button>
      </div>
    </li>)}</ul> : <p className="mt-4 text-sm text-[var(--text-muted)]">{t("admin.incidents.empty")}</p>}
  </section>;
}
