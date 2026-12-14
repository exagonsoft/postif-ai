"use client";

import React, { useState } from "react";
import { PauseCircle, PlayCircle, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import type { AiCostReport } from "@/lib/ai-costs";
import { AdminStat } from "./AdminPageHeader";

const field = "elevated-card w-full rounded-xl px-3 py-2 text-sm";
const primary = "inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const secondary = "inline-flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] px-4 py-2 text-sm font-semibold disabled:opacity-50";

export function AiCostsAdmin({ initial }: { initial: AiCostReport }) {
  const { t, formatNumber, formatDate } = useAppLanguage();
  const [report, setReport] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [floor, setFloor] = useState(String(initial.guard.floorUsd));
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const usd = (value: number) => formatNumber(value, { style: "currency", currency: "USD" });
  const { guard, cost, volume, revenue } = report;
  const check = guard.lastCheck as Record<string, number | null | string[]> | null;
  const paused = guard.state === "paused";

  async function send(body: Record<string, unknown>, success: string) {
    setBusy(true); setFeedback(null);
    try {
      const response = await fetch("/api/admin/ai-costs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : t("admin.costs.failed"));
      setReport(data); setFeedback({ ok: true, text: success });
      if (body.action === "resume") setNote("");
    } catch (error) {
      setFeedback({ ok: false, text: error instanceof Error ? error.message : t("admin.costs.failed") });
    } finally { setBusy(false); }
  }

  const realVsExpected = (real: unknown, expected: unknown) => typeof real === "number" ? t("admin.costs.realVsExpected", { real: usd(real), expected: usd(Number(expected) || 0) }) : null;

  return <div className="space-y-6">
    {feedback && <p role={feedback.ok ? "status" : "alert"} className={`text-sm ${feedback.ok ? "text-emerald-400" : "text-rose-400"}`}>{feedback.text}</p>}

    <section aria-labelledby="guard-title" className={`surface-card space-y-4 rounded-3xl p-6 ${paused ? "border border-rose-500/40" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="guard-title" className="flex items-center gap-2 text-lg font-bold">
            {paused ? <ShieldAlert className="h-5 w-5 text-rose-400" aria-hidden="true" /> : <ShieldCheck className="h-5 w-5 text-emerald-400" aria-hidden="true" />}
            {t("admin.costs.guardTitle")}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-[var(--text-secondary)]">{t("admin.costs.guardHelp")}</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-bold ${paused ? "bg-rose-500/15 text-rose-400" : "bg-emerald-500/15 text-emerald-400"}`}>
          {t(paused ? "admin.costs.guardPaused" : "admin.costs.guardActive")}
        </span>
      </div>

      {paused && <div role="alert" className="rounded-2xl bg-rose-500/10 p-4 text-sm">
        <p className="font-semibold text-rose-300">{guard.reason}</p>
        {guard.pausedAt && <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("admin.costs.pausedAt", { date: formatDate(guard.pausedAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>}
      </div>}

      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div className="elevated-card rounded-xl p-3"><dt className="text-xs text-[var(--text-muted)]">{t("admin.costs.lastCheck")}</dt>
          <dd className="mt-1 font-semibold">{guard.lastCheckAt ? formatDate(guard.lastCheckAt, { dateStyle: "medium", timeStyle: "short" }) : t("admin.costs.never")}</dd></div>
        <div className="elevated-card rounded-xl p-3"><dt className="text-xs text-[var(--text-muted)]">{t("admin.costs.runway24h")}</dt>
          <dd className="mt-1 font-semibold">{guard.runwayConnected ? realVsExpected(check?.runwayRealUsd, check?.runwayExpectedUsd) ?? t("admin.costs.waiting") : t("admin.costs.notConfigured")}</dd>
          {guard.runwayBalance !== null && <dd className="text-xs text-[var(--text-muted)]">{t("admin.costs.runwayBalance", { credits: formatNumber(guard.runwayBalance) })}</dd>}</div>
        <div className="elevated-card rounded-xl p-3"><dt className="text-xs text-[var(--text-muted)]">{t("admin.costs.openai24h")}</dt>
          <dd className="mt-1 font-semibold">{guard.openAiConnected ? realVsExpected(check?.openAiRealUsd, check?.openAiExpectedUsd) ?? t("admin.costs.waiting") : t("admin.costs.openaiOptional")}</dd></div>
      </dl>
      {Array.isArray(check?.errors) && check.errors.length > 0 && <p className="text-xs text-amber-400">{t("admin.costs.checkErrors", { errors: check.errors.join(" ") })}</p>}

      <div className="flex flex-wrap items-end gap-3 border-t border-[var(--border-subtle)] pt-4">
        <button type="button" className={secondary} disabled={busy} onClick={() => void send({ action: "check" }, t("admin.costs.checked"))}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />{t("admin.costs.checkNow")}</button>
        {!paused && <button type="button" className={secondary} disabled={busy} onClick={() => void send({ action: "pause" }, t("admin.costs.pausedDone"))}>
          <PauseCircle className="h-4 w-4" aria-hidden="true" />{t("admin.costs.pause")}</button>}
        <form className="flex items-end gap-2" onSubmit={event => { event.preventDefault(); void send({ action: "set_floor", floorUsd: Number(floor) }, t("admin.costs.floorSaved")); }}>
          <label className="text-xs font-semibold">{t("admin.costs.floor")}
            <input type="number" min={1} step={1} className={`${field} mt-1 w-32`} value={floor} onChange={event => setFloor(event.target.value)} /></label>
          <button type="submit" className={secondary} disabled={busy || Number(floor) === guard.floorUsd}>{t("admin.costs.save")}</button>
        </form>
      </div>
      <p className="text-xs text-[var(--text-muted)]">{t("admin.costs.floorHelp")}</p>

      {paused && <form className="space-y-2 border-t border-[var(--border-subtle)] pt-4" onSubmit={event => { event.preventDefault(); void send({ action: "resume", note }, t("admin.costs.resumed")); }}>
        <label className="block text-sm font-semibold">{t("admin.costs.resumeNote")}
          <textarea className={`${field} mt-1`} rows={2} maxLength={300} value={note} onChange={event => setNote(event.target.value)} placeholder={t("admin.costs.resumePlaceholder")} /></label>
        <button type="submit" className={primary} disabled={busy || !note.trim()}><PlayCircle className="h-4 w-4" aria-hidden="true" />{t("admin.costs.resume")}</button>
      </form>}
    </section>

    <section aria-labelledby="costs-summary-title" className="space-y-3">
      <h2 id="costs-summary-title" className="text-xs font-bold uppercase tracking-widest text-[var(--text-muted)]">{t("admin.groups.ai", { days: report.days })}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <AdminStat label={t("admin.costs.estimated")} value={usd(cost.total)} />
        <AdminStat label={t("admin.costs.revenue")} value={usd(revenue.total)} hint={t("admin.costs.revenueSplit", { subscriptions: usd(revenue.subscriptions), packs: usd(revenue.packs) })} />
        <AdminStat label={t("admin.costs.share")} value={report.costShare === null ? "—" : `${formatNumber(report.costShare)} %`}
          tone={report.costShare === null ? "default" : report.costShare > 30 ? "bad" : report.costShare > 15 ? "warn" : "good"} />
        <AdminStat label={t("admin.costs.credits")} value={formatNumber(volume.credits)} />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <AdminStat label={t("admin.costs.text")} value={usd(cost.text)} hint={t("admin.costs.textVolume", { count: formatNumber(volume.textRequests) })} />
        <AdminStat label={t("admin.costs.images")} value={usd(cost.image)} hint={t("admin.costs.imageVolume", { count: formatNumber(volume.images) })} />
        <AdminStat label={t("admin.costs.videos")} value={usd(cost.video)} hint={t("admin.costs.videoVolume", { count: formatNumber(volume.videos) })} />
      </div>
      <p className="text-xs text-[var(--text-muted)]">{t("admin.costs.rates", { text: usd(report.rates.textUsdPerMillion), image: usd(report.rates.imageUsd), video: usd(report.rates.videoUsd) })}</p>
    </section>

    <section aria-labelledby="workspaces-cost-title" className="surface-card rounded-3xl p-6">
      <h2 id="workspaces-cost-title" className="text-lg font-bold">{t("admin.costs.topTitle")}</h2>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">{t("admin.costs.topHelp")}</p>
      {report.workspaces.length ? <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm">
        <thead className="text-xs text-[var(--text-muted)]"><tr>
          <th className="p-2 font-semibold">{t("admin.costs.workspace")}</th><th className="p-2 font-semibold">{t("admin.costs.plan")}</th>
          <th className="p-2 text-right font-semibold">{t("admin.costs.paid", { days: formatNumber(report.days) })}</th><th className="p-2 text-right font-semibold">{t("admin.costs.cost")}</th>
          <th className="p-2 text-right font-semibold">{t("admin.costs.shareShort")}</th><th className="p-2 text-right font-semibold">{t("admin.costs.creditsShort")}</th>
        </tr></thead>
        <tbody>{report.workspaces.map(row => <tr key={row.id} className="border-t border-[var(--border-subtle)]">
          <td className="p-2"><a href={`/app/admin/workspaces/${row.id}`} className="font-semibold hover:text-cyan-400">{row.name}</a></td>
          <td className="p-2 text-[var(--text-secondary)]">{row.plan ?? t("admin.costs.noPlan")}</td>
          <td className="p-2 text-right tabular-nums">{row.revenue ? usd(row.revenue) : "—"}</td>
          <td className="p-2 text-right font-semibold tabular-nums">{usd(row.cost)}</td>
          <td className={`p-2 text-right tabular-nums ${row.share !== null && row.share > 30 ? "text-rose-400" : ""}`}>{row.share === null ? "—" : `${formatNumber(row.share)} %`}</td>
          <td className="p-2 text-right tabular-nums">{formatNumber(row.credits)}</td>
        </tr>)}</tbody>
      </table></div> : <p className="mt-4 text-sm text-[var(--text-muted)]">{t("admin.costs.empty")}</p>}
    </section>
  </div>;
}
