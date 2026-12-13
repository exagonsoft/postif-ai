"use client";

import React from "react";
import { useAppLanguage } from "@/i18n/provider";
import type { PlatformPostMetrics } from "@/lib/platform-post-metrics";
import { AdminStat } from "./AdminPageHeader";
import { BarChart, ChartTable, HBarChart, platformLabel, seriesColor } from "./charts";

export function AdminPostMetrics({ data }: { data: PlatformPostMetrics }) {
  const { t, formatNumber, formatDate } = useAppLanguage();
  const percent = (value: number | null) => value === null ? "—" : formatNumber(value, { style: "percent", maximumFractionDigits: 1 });
  const number = (value: number | null) => value === null ? "—" : formatNumber(value, { maximumFractionDigits: 1 });
  const week = (iso: string) => formatDate(new Date(iso), { day: "numeric", month: "short", timeZone: "UTC" });
  const coverageTone = (value: number | null) => value === null ? "default" : value >= 0.8 ? "good" : value >= 0.5 ? "warn" : "bad";
  const card = "surface-card rounded-3xl p-5 sm:p-6";

  return <div className="space-y-6">
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <AdminStat label={t("admin.metrics.tracked")} value={formatNumber(data.totals.tracked)} hint={t("admin.metrics.lastDays", { days: data.days })} />
      <AdminStat label={t("admin.metrics.coverage")} value={percent(data.totals.coverage)} tone={coverageTone(data.totals.coverage)} hint={t("admin.metrics.coverageHint")} />
      <AdminStat label={t("admin.metrics.withData")} value={formatNumber(data.totals.withData)} />
      <AdminStat label={t("admin.metrics.workspaces")} value={formatNumber(data.totals.workspaces)} />
    </div>

    {!data.totals.tracked ? <p className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-sm text-[var(--text-secondary)]">{t("admin.metrics.empty")}</p> : <>
      <div className="grid gap-6 xl:grid-cols-2">
        <section className={card} aria-labelledby="admin-weekly">
          <h2 id="admin-weekly" className="text-base font-bold">{t("admin.metrics.weeklyTitle")}</h2>
          <p className="mt-1 mb-4 text-xs text-[var(--text-secondary)]">{t("admin.metrics.weeklyHelp")}</p>
          <BarChart ariaLabel={t("admin.metrics.weeklyTitle")} valueLabel={t("admin.metrics.posts")} format={value => formatNumber(value)}
            data={data.weekly.map(row => ({ label: week(row.start), value: row.posts }))} />
          <ChartTable summary={t("customer.analytics.tableView")} columns={[t("customer.analytics.week"), t("admin.metrics.posts")]} rows={data.weekly.map(row => [week(row.start), formatNumber(row.posts)])} />
        </section>
        <section className={card} aria-labelledby="admin-coverage">
          <h2 id="admin-coverage" className="text-base font-bold">{t("admin.metrics.coverageTitle")}</h2>
          <p className="mt-1 mb-4 text-xs text-[var(--text-secondary)]">{t("admin.metrics.coverageHelp")}</p>
          <HBarChart ariaLabel={t("admin.metrics.coverageTitle")} format={value => percent(value)}
            data={data.platforms.map(row => ({ key: row.platform, label: platformLabel(row.platform), value: row.coverage ?? 0, color: seriesColor(row.platform),
              detail: t("admin.metrics.ofPosts", { withData: formatNumber(row.withData), tracked: formatNumber(row.tracked) }) }))} />
        </section>
      </div>

      <section className={card} aria-labelledby="admin-networks">
        <h2 id="admin-networks" className="text-base font-bold">{t("admin.metrics.networksTitle")}</h2>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("admin.metrics.networksHelp")}</p>
        <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[640px] text-left text-sm">
          <thead className="text-xs text-[var(--text-muted)]"><tr>
            <th className="p-2 font-semibold">{t("customer.analytics.network")}</th>
            <th className="p-2 text-right font-semibold">{t("admin.metrics.posts")}</th>
            <th className="p-2 text-right font-semibold">{t("admin.metrics.workspaces")}</th>
            <th className="p-2 text-right font-semibold">{t("admin.metrics.coverage")}</th>
            <th className="p-2 text-right font-semibold">{t("admin.metrics.medianInteractions")}</th>
            <th className="p-2 text-right font-semibold">{t("admin.metrics.medianRate")}</th>
            <th className="p-2 text-right font-semibold">{t("admin.metrics.stopped")}</th>
          </tr></thead>
          <tbody>{data.platforms.map(row => <tr key={row.platform} className="border-t border-[var(--border-subtle)]">
            <td className="p-2"><span className="inline-flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: seriesColor(row.platform) }} aria-hidden="true" />{platformLabel(row.platform)}</span></td>
            <td className="p-2 text-right tabular-nums">{formatNumber(row.tracked)}</td>
            <td className="p-2 text-right tabular-nums">{formatNumber(row.workspaces)}</td>
            <td className={`p-2 text-right font-semibold tabular-nums ${row.coverage !== null && row.coverage < 0.5 ? "text-rose-400" : ""}`}>{percent(row.coverage)}</td>
            <td className="p-2 text-right tabular-nums">{number(row.medianInteractions)}</td>
            <td className="p-2 text-right tabular-nums">{percent(row.medianRate)}</td>
            <td className="p-2 text-right tabular-nums">{formatNumber(row.unavailable)}</td>
          </tr>)}</tbody>
        </table></div>
      </section>

      <section className={card} aria-labelledby="admin-reasons">
        <h2 id="admin-reasons" className="text-base font-bold">{t("admin.metrics.reasonsTitle")}</h2>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("admin.metrics.reasonsHelp")}</p>
        {data.reasons.length ? <ul className="mt-4 divide-y divide-[var(--border-subtle)] text-sm">{data.reasons.map(row => <li key={`${row.platform}:${row.reason}`} className="flex flex-wrap items-start justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="font-semibold">{platformLabel(row.platform)} · {t(`customer.analytics.reason.${row.reason}`)}</p>
            {row.message && <p className="mt-0.5 text-xs text-[var(--text-muted)]">{row.message}</p>}
          </div>
          <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-bold tabular-nums text-amber-400">{formatNumber(row.count)}</span>
        </li>)}</ul> : <p className="mt-4 text-sm text-emerald-400">{t("admin.metrics.noReasons")}</p>}
      </section>
      {data.truncated && <p className="text-xs text-amber-400">{t("admin.metrics.truncated")}</p>}
    </>}
  </div>;
}
