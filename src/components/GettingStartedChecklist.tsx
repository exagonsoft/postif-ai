"use client";

import React, { useSyncExternalStore } from "react";
import Link from "next/link";
import { CheckCircle2, Circle, ArrowRight, X } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";

const storageKey = (workspaceId: number) => `postifai-getting-started-hidden-${workspaceId}`;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => { listeners.delete(listener); window.removeEventListener("storage", listener); };
}

export function GettingStartedChecklist({ workspaceId, connected, created, scheduled }: { workspaceId: number; connected: boolean; created: boolean; scheduled: boolean }) {
  const { t, formatNumber } = useAppLanguage();
  // Hidden until the client confirms it was not dismissed, so a dismissed checklist never flashes.
  const hidden = useSyncExternalStore(subscribe, () => localStorage.getItem(storageKey(workspaceId)) === "1", () => true);
  const steps = [
    { done: connected, label: t("onboarding.checklist.connect"), help: t("onboarding.checklist.connectHelp"), href: "/app/social" },
    { done: created, label: t("onboarding.checklist.create"), help: t("onboarding.checklist.createHelp"), href: "/app/studio" },
    { done: scheduled, label: t("onboarding.checklist.schedule"), help: t("onboarding.checklist.scheduleHelp"), href: "/app/calendar" },
  ];
  const completed = steps.filter(step => step.done).length;
  if (hidden || completed === steps.length) return null;
  const nextStep = steps.find(step => !step.done);
  const dismiss = () => { localStorage.setItem(storageKey(workspaceId), "1"); listeners.forEach(listener => listener()); };

  return <section aria-labelledby="getting-started-title" className="surface-card rounded-3xl border border-violet-500/30 p-5 sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="getting-started-title" className="text-lg font-extrabold">{t("onboarding.checklist.title")}</h2>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("onboarding.checklist.subtitle")}</p>
      </div>
      <div className="flex items-center gap-3">
        <span className="text-xs font-bold text-violet-300">{t("onboarding.checklist.progress", { done: formatNumber(completed), total: formatNumber(steps.length) })}</span>
        <button type="button" onClick={dismiss} aria-label={t("onboarding.checklist.dismiss")} title={t("onboarding.checklist.dismiss")} className="rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X className="h-4 w-4" /></button>
      </div>
    </div>
    <ol className="mt-4 grid gap-3 md:grid-cols-3">
      {steps.map(step => {
        const current = step === nextStep;
        const Icon = step.done ? CheckCircle2 : Circle;
        return <li key={step.href}>
          <Link href={step.href} aria-current={current ? "step" : undefined} className={`group flex h-full flex-col gap-2 rounded-2xl p-4 transition-colors ${current ? "border border-violet-500/60 bg-violet-500/10" : "elevated-card"}`}>
            <span className="flex items-center gap-2 text-sm font-bold">
              <Icon className={`h-5 w-5 shrink-0 ${step.done ? "text-emerald-400" : current ? "text-violet-400" : "text-[var(--text-muted)]"}`} aria-hidden="true" />
              <span className={step.done ? "line-through opacity-70" : ""}>{step.label}</span>
              <span className="sr-only">{step.done ? t("onboarding.checklist.done") : ""}</span>
            </span>
            <span className="text-xs text-[var(--text-secondary)]">{step.help}</span>
            {current && <span className="mt-auto inline-flex items-center gap-1 text-xs font-bold text-violet-300">{t("onboarding.checklist.start")}<ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" /></span>}
          </Link>
        </li>;
      })}
    </ol>
  </section>;
}
