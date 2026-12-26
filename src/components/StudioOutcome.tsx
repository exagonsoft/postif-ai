"use client";

import Link from "next/link";
import { AlertCircle, ArrowLeft, CalendarCheck, CheckCircle2, Clock, Plus, SplitSquareHorizontal } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { platformName, summarizePublication, type PublicationResult } from "@/lib/publication-view";
import { PlatformBadge, PublicationResults, PublicationSummary } from "./PublicationResults";

export type StudioOutcomeState =
  | { kind: "publish"; postId: number; results: PublicationResult[] }
  | { kind: "schedule"; postId: number; status: string; /** Null when a team approves the post before choosing its date. */ scheduledAt: string | null; timezone: string; review: boolean; destinations: { platform: string; account: string | null }[] };

const LOOK = {
  success: { icon: CheckCircle2, tone: "bg-emerald-500/15 text-emerald-500" }, partial: { icon: SplitSquareHorizontal, tone: "bg-amber-500/15 text-amber-500" },
  pending: { icon: Clock, tone: "bg-cyan-500/15 text-cyan-500" }, failed: { icon: AlertCircle, tone: "bg-rose-500/15 text-rose-500" },
};

/** What happened after confirming, in place of the editor: the saved schedule, or the saved result of each destination. */
export function StudioOutcome({ outcome, canPublish, canRetry, onRetry, onChange, onEdit, onNew }: {
  outcome: StudioOutcomeState; canPublish: boolean; canRetry: boolean;
  onRetry: (result: PublicationResult) => void; onChange: (result: PublicationResult) => void; onEdit: () => void; onNew: () => void;
}) {
  const { t, formatDate } = useAppLanguage();
  const summary = outcome.kind === "publish" ? summarizePublication(outcome.results) : null;
  const look = summary ? LOOK[summary.outcome] : { icon: CalendarCheck, tone: "bg-violet-500/15 text-violet-500" };
  const Icon = look.icon;
  // A post that is out, or still being processed, cannot be edited; a failed destination can be corrected and sent.
  const editable = outcome.kind === "schedule" ? outcome.status !== "waiting_media" : !!summary && ["partial", "failed"].includes(summary.outcome);
  return <section data-studio-outcome={summary?.outcome ?? "scheduled"} className="surface-card space-y-6 rounded-3xl p-5 sm:p-8" aria-labelledby="studio-outcome-title">
    <div className="flex items-start gap-4">
      <span className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl ${look.tone}`}><Icon className="h-7 w-7" aria-hidden="true" /></span>
      <div className="min-w-0" role="status">
        <h2 id="studio-outcome-title" className="text-xl font-extrabold">{t(summary ? `publication.outcome.${summary.outcome}` : outcome.kind === "schedule" && outcome.status === "scheduled" ? "studioSubmit.scheduled" : "studioSubmit.scheduledPending")}</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">{t(summary ? `publication.outcomeHint.${summary.outcome}` : outcome.kind === "schedule" && outcome.status === "waiting_media" ? "customer.text.395" : outcome.kind === "schedule" && outcome.status === "pending_approval" ? outcome.scheduledAt ? "studioSubmit.scheduledReview" : "studioSubmit.reviewNoDate" : "studioSubmit.scheduledHint")}</p>
      </div>
    </div>
    {outcome.kind === "publish" ? <>
      <PublicationSummary results={outcome.results} />
      <PublicationResults results={outcome.results} canPublish={canPublish} canRetry={canRetry} onRetry={onRetry} onChange={onChange} />
    </> : <>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[["date", !outcome.scheduledAt ? t("studioSubmit.noDate") : formatDate(outcome.scheduledAt, { dateStyle: "full", timeStyle: "short", timeZone: outcome.timezone })], ["timezone", outcome.timezone],
          ["preference", t(outcome.review ? "studioSubmit.preferenceReview" : "customer.text.460")], ["status", t(`customer.status.${outcome.status}`)]].map(([name, value]) =>
          <div key={name} data-scheduled={name} className="elevated-card rounded-2xl p-4"><dt className="text-[11px] font-semibold text-[var(--text-muted)]">{t(`studioSubmit.field.${name}`)}</dt><dd className="mt-1 break-words text-sm font-bold first-letter:uppercase">{value}</dd></div>)}
      </dl>
      <div><h3 className="mb-2 text-xs font-bold">{t("studioSubmit.destinations")}</h3>
        <ul className="grid gap-2 sm:grid-cols-2">{outcome.destinations.map(({ platform, account }) => <li key={`${platform}-${account}`} className="elevated-card flex items-center gap-3 rounded-2xl p-3 text-xs">
          <PlatformBadge platform={platform} /><span className="min-w-0"><span className="block font-bold">{platformName(platform)}</span><span className="block break-words text-[var(--text-secondary)]">{account ?? t("studioSubmit.notConnected")}</span></span></li>)}</ul></div>
    </>}
    <div className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] pt-5 sm:flex-row sm:flex-wrap">
      <Link href={`/app/posts?postId=${outcome.postId}`} data-view-publications className="inline-flex items-center justify-center rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-bold text-white">{t("studioSubmit.viewPublications")}</Link>
      {editable && <button type="button" data-return-editor onClick={onEdit} className="elevated-card inline-flex items-center justify-center gap-1.5 rounded-xl px-5 py-2.5 text-xs font-bold"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> {t("studioSubmit.back")}</button>}
      <button type="button" data-create-another onClick={onNew} className="elevated-card inline-flex items-center justify-center gap-1.5 rounded-xl px-5 py-2.5 text-xs font-bold"><Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t("studioSubmit.createAnother")}</button>
    </div>
  </section>;
}
