"use client";

import { Check } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";

export type StudioStep = "setup" | "review";

export function StudioStepIndicator({ step, canOpenSetup, canOpenReview, onSelect }: {
  step: StudioStep; canOpenSetup: boolean; canOpenReview: boolean; onSelect: (step: StudioStep) => void;
}) {
  const { t } = useAppLanguage();
  const items = [
    { id: "setup" as const, label: t("studioFlow.setup"), state: step === "setup" ? "active" : "completed", enabled: canOpenSetup },
    { id: "review" as const, label: t("studioFlow.review"), state: step === "review" ? "active" : "pending", enabled: canOpenReview },
  ];
  return <nav aria-label={t("studioFlow.steps")} className="surface-card rounded-3xl p-3 sm:p-4">
    <ol className="flex items-center gap-2 sm:gap-4">
      {items.map((item, index) => <li key={item.id} className={`flex min-w-0 items-center gap-2 sm:gap-4 ${index === 0 ? "flex-1" : ""}`}>
        <button type="button" data-studio-step={item.id} data-state={item.state} aria-current={item.state === "active" ? "step" : undefined}
          disabled={item.state !== "active" && !item.enabled} onClick={() => { if (item.state !== "active") onSelect(item.id); }}
          className={`flex min-w-0 items-center gap-2.5 rounded-2xl p-1.5 text-left transition-colors sm:pr-4 ${item.state === "active" ? "cursor-default" : "enabled:hover:bg-violet-500/10 disabled:cursor-not-allowed"}`}>
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-extrabold ${item.state === "active"
            ? "bg-gradient-to-r from-violet-600 to-cyan-500 text-white shadow-lg shadow-violet-600/25"
            : item.state === "completed" ? "bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/40" : "elevated-card text-[var(--text-muted)]"}`}>
            {item.state === "completed" ? <Check className="h-4 w-4" aria-hidden="true" /> : index + 1}
          </span>
          <span className="min-w-0">
            <span className="hidden text-[11px] font-semibold text-[var(--text-muted)] sm:block">{t("studioFlow.stepNumber", { number: index + 1 })} · {t(`studioFlow.step.${item.state}`)}</span>
            <span className={`block text-xs font-extrabold sm:text-sm ${item.state === "pending" ? "text-[var(--text-muted)]" : ""}`}>{item.label}</span>
          </span>
        </button>
        {index === 0 && <span aria-hidden="true" className={`h-0.5 min-w-4 flex-1 rounded-full ${step === "review" ? "bg-gradient-to-r from-emerald-500 to-cyan-500" : "bg-[var(--border-subtle)]"}`} />}
      </li>)}
    </ol>
  </nav>;
}
