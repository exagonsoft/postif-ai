"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Ban, CalendarClock, CheckCircle2, Images, Save, Send } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { platformName } from "@/lib/publication-view";
import { AutomaticMediaSettings, type AutomaticMedia } from "./AutomaticMediaSettings";
import { DestinationAccounts, destinationAccounts, type DestinationAccount } from "./DestinationAccounts";
import { ScheduleFields } from "./ScheduleFields";
import type { StudioAction } from "./StudioSubmitDialog";

const TIMEZONES = [["America/Montevideo", "UTC−3"], ["America/New_York", "EST/EDT"], ["America/Los_Angeles", "PST/PDT"], ["Europe/London", "GMT/BST"], ["Europe/Paris", "CET"], ["Asia/Tokyo", "JST"]];
const ACTIONS = [{ id: "draft", icon: Save }, { id: "schedule", icon: CalendarClock }, { id: "publish", icon: Send }] as const;
const fieldLabel = "block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]";

/** A section that opens and closes with its content's own height. */
function Reveal({ children }: { children: ReactNode }) {
  return <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: "easeOut" }} className="overflow-hidden">{children}</motion.div>;
}

/** Last part of Step 2: choose what to do, set only what that needs, and confirm it with its own button. */
export function StudioPublishPanel({ action, onAction, onConfirm, blocked, draftSaved, brandId, platforms, accounts, accountIds, onAccounts, tiktokControls, tiktokReady,
  hasMedia, automaticMedia, onAutomaticMedia, isTeamWorkspace, teamReviewRequired, requiresApproval, onRequiresApproval, notifyOnPublish, onNotifyOnPublish,
  scheduledAt, onScheduledAt, scheduleError, timezone, onTimezone }: {
  action: StudioAction | null; onAction: (action: StudioAction) => void; onConfirm: () => void;
  /** Something is still running (saving, generating), so nothing can be confirmed. */
  blocked: boolean;
  /** The post saved as a draft with exactly the content on screen. */
  draftSaved: number | null;
  brandId: number; platforms: string[]; accounts?: DestinationAccount[]; accountIds: number[]; onAccounts: (ids: number[]) => void;
  tiktokControls: ReactNode; tiktokReady: boolean; hasMedia: boolean;
  automaticMedia: AutomaticMedia; onAutomaticMedia: (media: AutomaticMedia) => void;
  isTeamWorkspace: boolean; teamReviewRequired: boolean; requiresApproval: boolean; onRequiresApproval: (value: boolean) => void;
  notifyOnPublish: boolean; onNotifyOnPublish: (value: boolean) => void;
  scheduledAt: string; onScheduledAt: (value: string) => void; scheduleError: string | null; timezone: string; onTimezone: (value: string) => void;
}) {
  const { t } = useAppLanguage();
  const sends = action === "schedule" || action === "publish";
  const deferred = action === "schedule" && !hasMedia ? automaticMedia : null;
  const undecided = accounts ? destinationAccounts(accounts, brandId, platforms, accountIds).undecided : [];
  const problem = !sends ? null
    : undecided.length ? t("studioSubmit.chooseAccountsFor", { platforms: undecided.map(platformName).join(", ") })
    : platforms.includes("tiktok") && deferred ? t("social.tiktok.scheduleNeedsReadyMedia")
    : !tiktokReady ? t("social.tiktok.reviewRequired")
    : platforms.includes("facebook") && deferred && deferred.kind !== "image" ? t("customer.mediaDraft.facebookUnsupported")
    : action === "schedule" ? scheduleError : null;
  const confirmLabel = action === "schedule" ? t(!requiresApproval ? "studioSubmit.confirmSchedule" : isTeamWorkspace ? "customer.text.475" : "customer.text.476") : t(action === "publish" ? "customer.text.478" : "customer.text.473");
  const ConfirmIcon = problem ? Ban : action === "schedule" ? CalendarClock : action === "publish" ? Send : Save;

  return <section className="surface-card rounded-3xl p-5 sm:p-6" data-studio-publish aria-labelledby="studio-publish-title">
    <h3 id="studio-publish-title" className="font-bold">{t("customer.text.457")}</h3>
    <fieldset className="mt-4">
      <legend className="mb-2 text-xs text-[var(--text-secondary)]">{t("studioSubmit.choose")}</legend>
      <div className="grid gap-3 md:grid-cols-3">
        {ACTIONS.map(({ id, icon: Icon }) => <label key={id} data-action={id} className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors focus-within:ring-2 focus-within:ring-violet-500 ${action === id ? "border-violet-500 bg-violet-500/10" : "border-[var(--border-subtle)] hover:border-violet-500/40"}`}>
          <input type="radio" name="studio-action" value={id} checked={action === id} disabled={blocked} onChange={() => onAction(id)} className="sr-only" />
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${action === id ? "bg-violet-600 text-white" : "elevated-card text-[var(--text-secondary)]"}`}><Icon className="h-4 w-4" aria-hidden="true" /></span>
          <span className="min-w-0"><span className="block text-sm font-extrabold">{t(`studioSubmit.action.${id}`)}</span><span className="mt-0.5 block text-xs text-[var(--text-secondary)]">{t(`studioSubmit.actionHint.${id}`)}</span></span>
        </label>)}
      </div>
    </fieldset>

    <AnimatePresence initial={false}>
      {sends && <Reveal key="destinations"><div className="space-y-4 pt-5">
        {accounts && <DestinationAccounts accounts={accounts} brandId={brandId} platforms={platforms} value={accountIds} onChange={onAccounts} disabled={blocked} />}
        {tiktokControls}
      </div></Reveal>}
      {action === "schedule" && <Reveal key="schedule"><div className="space-y-4 pt-5" data-schedule-settings>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <span className={fieldLabel}>{t("customer.text.465")}</span>
            <ScheduleFields value={scheduledAt} onChange={onScheduledAt} />
          </div>
          <label><span className={fieldLabel}>{t("customer.text.466")}</span>
            <select value={timezone} onChange={event => onTimezone(event.target.value)} className="elevated-card mt-1.5 w-full rounded-xl px-3.5 py-2 text-xs font-semibold">
              {!TIMEZONES.some(([id]) => id === timezone) && <option value={timezone}>{timezone}</option>}
              {TIMEZONES.map(([id, offset]) => <option key={id} value={id}>{id} ({offset})</option>)}
            </select>
          </label>
        </div>
        <label className="block text-sm">{t(isTeamWorkspace ? "customer.text.458" : "customer.text.459")}
          <select data-approval disabled={teamReviewRequired} value={requiresApproval ? "review" : "automatic"} onChange={event => onRequiresApproval(event.target.value === "review")} className="elevated-card mt-2 w-full rounded-xl p-3">
            <option value="automatic">{t("customer.text.460")}</option>
            <option value="review">{t(isTeamWorkspace ? "customer.text.461" : "customer.text.462")}</option>
          </select>
        </label>
        <div>
          <label className="block text-sm"><input type="checkbox" data-notify checked={notifyOnPublish} onChange={event => onNotifyOnPublish(event.target.checked)} className="mr-2 accent-violet-600" />{t("customer.text.463")}</label>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("studioSubmit.notifyHint")}</p>
        </div>
        {hasMedia
          ? <p data-existing-media className="flex items-start gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs"><Images className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" /> {t("studioSubmit.existingMedia")}</p>
          : <div data-deferred-media><AutomaticMediaSettings value={automaticMedia} onChange={onAutomaticMedia} disabled={blocked} /></div>}
      </div></Reveal>}
    </AnimatePresence>

    {action && <div className="mt-5 flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1 text-xs text-[var(--text-secondary)]">
        {problem ? <p role="status" data-publish-problem className="text-amber-500">{problem}</p>
          : action === "draft" && draftSaved ? <p role="status" data-draft-saved className="flex flex-wrap items-center gap-1.5 text-emerald-500"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {t("studioSubmit.draftSaved")} <Link href={`/app/posts?postId=${draftSaved}`} className="font-bold underline">{t("studioSubmit.viewDraft")}</Link></p>
          : <p>{t(action === "schedule" && requiresApproval ? "studioSubmit.summary.review" : `studioSubmit.summary.${action}`)}</p>}
      </div>
      <button type="button" data-studio-confirm={action} disabled={blocked || !!problem} onClick={onConfirm}
        className={`inline-flex w-full items-center justify-center gap-2 rounded-2xl px-6 py-3 text-sm font-extrabold shadow-lg disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto ${action === "publish" ? "bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950" : "bg-violet-600 text-white"}`}>
        <ConfirmIcon className="h-4 w-4" aria-hidden="true" /> {confirmLabel}
      </button>
    </div>}
  </section>;
}
