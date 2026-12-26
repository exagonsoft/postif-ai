"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { AlertCircle, Check, Circle, Loader2, Sparkles, type LucideIcon } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { GenerationTips } from "./GenerationTips";

export type OverlayStageState = "pending" | "running" | "done" | "failed";
export interface OverlayStage { id: string; label: string; state: OverlayStageState; /** Replaces the generic state text. */ stateLabel?: string }

/**
 * The Studio's one loading surface, for generating and for publishing. It covers only its positioned parent (the Studio
 * workspace), never the application's header or sidebar. Callers pass stages that are real requests or saved statuses.
 */
export function StudioOverlay({ failed, title, description, stagesLabel, stages, announce, error, note, actions, icon: Icon = Sparkles }: {
  failed: boolean; title: string; description: string; stagesLabel: string; stages: OverlayStage[];
  /** Read by screen readers whenever it changes. */
  announce: string; error?: string; note?: string; actions?: ReactNode; icon?: LucideIcon;
}) {
  const { t } = useAppLanguage();
  const dialog = useRef<HTMLDivElement>(null);
  // The control that opened the dialog is now inert, so focus moves here (and back here when a stage fails).
  useEffect(() => { dialog.current?.focus({ preventScroll: true }); }, [failed]);
  return <div data-studio-overlay className="absolute inset-0 z-10 rounded-3xl bg-[var(--bg-canvas)]/70 p-3 backdrop-blur-sm sm:p-6">
    <div ref={dialog} role="dialog" aria-labelledby="studio-run-title" aria-describedby="studio-run-description" aria-busy={!failed} tabIndex={-1}
      className="surface-card sticky top-20 mx-auto w-full max-w-lg space-y-5 rounded-3xl p-5 shadow-2xl shadow-violet-600/20 outline-none sm:top-24 sm:p-7">
      <div className="flex items-center gap-4">
        <span className={`relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl ${failed ? "bg-rose-500/15 text-rose-400" : "bg-gradient-to-br from-violet-600 to-cyan-500 text-white"}`}>
          {!failed && <span aria-hidden="true" className="absolute inset-0 rounded-2xl bg-violet-500/40 motion-safe:animate-ping" />}
          {failed ? <AlertCircle className="h-7 w-7" aria-hidden="true" /> : <Icon className="relative h-7 w-7 motion-safe:animate-pulse" aria-hidden="true" />}
        </span>
        <div className="min-w-0">
          <h2 id="studio-run-title" className="text-lg font-extrabold">{title}</h2>
          <p id="studio-run-description" className="mt-1 text-xs text-[var(--text-secondary)]">{description}</p>
        </div>
      </div>
      <ol aria-label={stagesLabel} className="space-y-2.5">
        {stages.map(({ id, label, state, stateLabel }) => <li key={id} data-stage={id} data-state={state} className={`flex items-center gap-3 text-sm ${state === "pending" ? "text-[var(--text-muted)]" : "font-semibold"}`}>
          {state === "done" ? <Check className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            : state === "running" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-cyan-400" aria-hidden="true" />
            : state === "failed" ? <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
            : <Circle className="h-4 w-4 shrink-0" aria-hidden="true" />}
          <span className="min-w-0 flex-1 break-words">{label}</span>
          <span className="shrink-0 text-[11px] font-semibold text-[var(--text-muted)]">{stateLabel ?? t(`studioFlow.state.${state}`)}</span>
        </li>)}
      </ol>
      <p role="status" className="sr-only">{failed ? "" : announce}</p>
      {failed ? <>
        <div role="alert" className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm">{error}</div>
        {note && <p className="text-xs text-[var(--text-secondary)]">{note}</p>}
        <div className="flex flex-wrap gap-2.5">{actions}</div>
      </> : <GenerationTips />}
    </div>
  </div>;
}

export const overlayPrimary = "rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg";
export const overlaySecondary = "elevated-card rounded-xl px-4 py-2.5 text-xs font-bold hover:border-violet-500/40";
