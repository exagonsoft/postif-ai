"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Clock, Copy, ExternalLink, HelpCircle, RefreshCw, RotateCcw } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { checkPublication, retryPublication } from "@/lib/publication-client";
import { destinationState, platformName, summarizePublication, type DestinationState, type PublicationResult } from "@/lib/publication-view";
import { SOCIAL_PLATFORM_SPECS, type SocialPlatform } from "@/lib/social-adapters";
import { useToast } from "./ToastProvider";

const POLL_MS = 15000;
const DRAFT_POLL_MS = 60000;
/** An open page asks for a missing link for a few minutes; after that the worker keeps looking. */
const MAX_LINK_POLLS = 12;
const TONES: Record<DestinationState, string> = {
  published: "bg-emerald-500/15 text-emerald-500", pending: "bg-cyan-500/15 text-cyan-500",
  unconfirmed: "bg-amber-500/15 text-amber-500", failed: "bg-rose-500/15 text-rose-500",
};
const ICONS = { published: CheckCircle2, pending: Clock, unconfirmed: HelpCircle, failed: AlertCircle };
const button = "inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50";

export function PlatformBadge({ platform }: { platform: string }) {
  const spec = Object.hasOwn(SOCIAL_PLATFORM_SPECS, platform) ? SOCIAL_PLATFORM_SPECS[platform as SocialPlatform] : null;
  return <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] text-xs font-extrabold text-slate-950"
    style={{ backgroundColor: spec?.accentColor ?? "#94a3b8" }}>{spec?.shortLabel ?? platform.slice(0, 2).toUpperCase()}</span>;
}

/** Only a verified, saved address is ever opened or copied. */
export function PublicationLinkActions({ result }: { result: Pick<PublicationResult, "permalink" | "platform"> }) {
  const { t } = useAppLanguage();
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const { permalink } = result;
  const copy = async () => {
    if (!permalink) return;
    try {
      await navigator.clipboard.writeText(permalink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { toast(t("publication.copyFailed"), permalink, "error"); }
  };
  return <>
    {permalink
      ? <a data-open-post href={permalink} target="_blank" rel="noopener noreferrer" className={`${button} bg-violet-600 text-white`}><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> {t("publication.open")}</a>
      : <button type="button" data-open-post disabled className={`${button} elevated-card`}><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> {t("publication.open")}</button>}
    <button type="button" data-copy-link disabled={!permalink} onClick={() => void copy()} className={`${button} elevated-card`}>
      {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      <span role="status">{t(copied ? "publication.copied" : "publication.copy")}</span>
    </button>
  </>;
}

export function PublicationSummary({ results }: { results: PublicationResult[] }) {
  const { t, formatNumber } = useAppLanguage();
  const summary = summarizePublication(results);
  return <dl data-publication-summary={summary.outcome} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
    {([["total", summary.total, ""], ["published", summary.published, "text-emerald-500"], ["failed", summary.failed, summary.failed ? "text-rose-500" : ""], ["pending", summary.pending, summary.pending ? "text-cyan-500" : ""]] as const).map(([name, count, tone]) =>
      <div key={name} className="elevated-card rounded-2xl p-3 text-center"><dt className="text-[11px] font-semibold text-[var(--text-muted)]">{t(`publication.count.${name}`)}</dt><dd data-count={name} className={`text-xl font-extrabold ${tone}`}>{formatNumber(count)}</dd></div>)}
  </dl>;
}

/**
 * Saved results of a publication, one card per account. Used by the Studio, Posts and the calendar. While the page is
 * open it follows destinations that are still being processed.
 */
export function PublicationResults({ results: initial, canPublish, canRetry, onRetry, onChange }: {
  results: PublicationResult[];
  /** May continue a publication and look for its link. */
  canPublish: boolean;
  /** May send a failed destination again. */
  canRetry: boolean;
  /** Replaces the default retry, for a screen that shows its own progress. */
  onRetry?: (result: PublicationResult) => void;
  /** One destination changed. */
  onChange?: (result: PublicationResult) => void;
}) {
  const { t, formatDate } = useAppLanguage();
  const router = useRouter();
  const [results, setResults] = useState(initial);
  const [source, setSource] = useState(initial);
  // New data from the server (a refresh) or from the parent replaces what this list had.
  if (source !== initial) { setSource(initial); setResults(initial); }
  const [busy, setBusy] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const polls = useRef<Record<number, number>>({});

  const apply = (next: PublicationResult | null) => {
    if (!next) return;
    setResults(current => current.map(item => item.id === next.id ? next : item));
    onChange?.(next);
  };
  const run = async (id: number, action: () => Promise<{ publication: PublicationResult | null }>) => {
    if (busy !== null) return;
    setBusy(id);
    setErrors(current => ({ ...current, [id]: "" }));
    try {
      apply((await action()).publication);
      router.refresh();
    } catch (error) {
      setErrors(current => ({ ...current, [id]: error instanceof Error ? error.message : t("publication.checkFailed") }));
    } finally { setBusy(null); }
  };

  // Scheduled destinations are sent by the worker, so only their saved state matters here.
  const followed = results.filter(item => !errors[item.id] && ((item.deliveryMode === "immediate" && ["queued", "processing"].includes(item.status)) || (item.status === "completed" && item.linkStatus === "pending")));
  const follow = canPublish && busy === null ? followed.map(item => item.id).join(",") : "";
  const slow = followed.length > 0 && followed.every(item => item.errorMessage === "social.tiktok.draftAwaiting");
  const latest = useRef({ apply, refresh: () => router.refresh(), failed: t("publication.checkFailed") });
  useEffect(() => { latest.current = { apply, refresh: () => router.refresh(), failed: t("publication.checkFailed") }; });
  useEffect(() => {
    if (!follow) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => { timer = setTimeout(() => void check(), slow ? DRAFT_POLL_MS : POLL_MS); };
    const check = async () => {
      for (const id of follow.split(",").map(Number)) {
        polls.current[id] = (polls.current[id] ?? 0) + 1;
        try {
          const { publication } = await checkPublication(id, latest.current.failed);
          if (!active) return;
          latest.current.apply(publication);
          if (publication && !["queued", "processing"].includes(publication.status) && publication.linkStatus !== "pending") latest.current.refresh();
          if (publication?.status === "completed" && polls.current[id] >= MAX_LINK_POLLS) return;
        } catch (error) {
          if (active) setErrors(current => ({ ...current, [id]: error instanceof Error ? error.message : latest.current.failed }));
          return;
        }
      }
      if (active) next();
    };
    next();
    return () => { active = false; clearTimeout(timer); };
  }, [follow, slow]);

  return <ul className="space-y-3" data-publication-results>
    {results.map(result => {
      const state = destinationState(result.status);
      const Icon = ICONS[state];
      const draft = result.errorMessage === "social.tiktok.draftAwaiting";
      const handle = result.accountHandle?.startsWith("@") ? result.accountHandle : null;
      return <li key={result.id} data-destination={result.id} data-state={state} className="elevated-card rounded-2xl p-4">
        <div className="flex flex-wrap items-start gap-3">
          <PlatformBadge platform={result.platform} />
          <div className="min-w-0 flex-1 basis-48">
            <p className="break-words text-sm font-extrabold">{result.accountName ?? t("publication.noAccount")}{handle && <span className="ml-1.5 font-semibold text-[var(--text-muted)]">{handle}</span>}</p>
            <p className="text-xs text-[var(--text-secondary)]">{platformName(result.platform)}{result.publishedAt && <> · <time dateTime={result.publishedAt}>{formatDate(new Date(result.publishedAt), { dateStyle: "medium", timeStyle: "short" })}</time></>}</p>
          </div>
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${TONES[state]}`}><Icon className="h-3.5 w-3.5" aria-hidden="true" /> {t(`publication.state.${result.status === "queued" ? "waiting" : state}`)}</span>
        </div>
        {state === "published" && !result.permalink && <p data-link-status={result.linkStatus} className="mt-3 text-xs text-[var(--text-secondary)]">{t(result.linkStatus === "pending" ? "publication.link.pending" : `publication.link.${result.linkReason ?? "not_returned"}`)}</p>}
        {state === "published" && result.permalink && <p className="mt-3 truncate text-xs text-[var(--text-muted)]">{result.permalink}</p>}
        {state === "unconfirmed" && <p className="mt-3 text-xs text-amber-500">{t("publication.unconfirmedHint")}</p>}
        {result.errorMessage && state !== "published" && <p role={state === "failed" ? "alert" : undefined} className={`mt-3 text-xs ${state === "failed" ? "text-rose-500" : "text-[var(--text-secondary)]"}`}>{draft ? t("social.tiktok.draftAwaiting") : result.errorMessage}</p>}
        {state === "failed" && !result.retryable && <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("publication.retryLimit")}</p>}
        {errors[result.id] && <p role="alert" className="mt-2 text-xs text-rose-500">{errors[result.id]}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          {state === "published" && <PublicationLinkActions result={result} />}
          {canPublish && (state === "unconfirmed" || (state === "pending" && result.deliveryMode === "immediate") || (state === "published" && !result.permalink && result.linkReason !== "private")) &&
            <button type="button" data-check-result disabled={busy !== null} onClick={() => void run(result.id, () => checkPublication(result.id, t("publication.checkFailed"), true))} className={`${button} elevated-card`}>
              <RefreshCw className={`h-3.5 w-3.5 ${busy === result.id ? "animate-spin" : ""}`} aria-hidden="true" /> {t(state === "published" ? "publication.checkLink" : "publication.check")}</button>}
          {canRetry && result.retryable && <button type="button" data-retry-destination disabled={busy !== null}
            onClick={() => onRetry ? onRetry(result) : void run(result.id, () => retryPublication(result.id, t("publication.retryFailed")))} className={`${button} bg-rose-500 text-white`}>
            <RotateCcw className={`h-3.5 w-3.5 ${busy === result.id ? "animate-spin" : ""}`} aria-hidden="true" /> {t("publication.retry")}</button>}
        </div>
      </li>;
    })}
  </ul>;
}
