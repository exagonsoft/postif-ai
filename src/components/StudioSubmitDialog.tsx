"use client";

import { CalendarClock, Save, Send } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { destinationState, platformName, type PublicationResult } from "@/lib/publication-view";
import { overlayPrimary, overlaySecondary, StudioOverlay, type OverlayStage } from "./StudioOverlay";

export type StudioAction = "draft" | "schedule" | "publish";
export interface StudioSubmission {
  kind: StudioAction | "retry";
  /** The save request, then one request per destination. */
  stage: "save" | "send";
  error?: string;
  results: PublicationResult[];
}
const ICONS = { draft: Save, schedule: CalendarClock, publish: Send, retry: Send };

/** Saving, scheduling, publishing and retrying on the same surface as generation. Destination rows show their saved status. */
export function StudioSubmitDialog({ submission, onRetry, onBack }: { submission: StudioSubmission; onRetry: () => void; onBack: () => void }) {
  const { t } = useAppLanguage();
  const { kind, stage, error, results } = submission;
  const failed = !!error;
  const save: OverlayStage[] = kind === "retry" ? [] : [{ id: "save", label: t(`studioSubmit.stage.${kind}`), state: stage === "send" ? "done" : failed ? "failed" : "running" }];
  const destinations = results.map((result): OverlayStage => {
    const state = destinationState(result.status);
    return {
      id: `destination-${result.id}`, label: [platformName(result.platform), result.accountName].filter(Boolean).join(" · "),
      state: state === "published" ? "done" : state === "failed" ? "failed" : result.status === "queued" ? "pending" : "running",
      stateLabel: t(`publication.state.${result.status === "queued" ? "waiting" : state}`),
    };
  });
  const stages = [...save, ...destinations];
  return <StudioOverlay icon={ICONS[kind]} failed={failed} title={t(failed ? `studioSubmit.failed.${kind}` : `studioSubmit.title.${kind}`)}
    description={t(failed ? "studioSubmit.kept" : `studioSubmit.description.${kind}`)} stagesLabel={t("studioSubmit.stages")} stages={stages}
    announce={stages.map(item => `${item.label}: ${item.stateLabel ?? t(`studioFlow.state.${item.state}`)}`).join(". ")} error={error}
    actions={<>
      <button type="button" data-submit-retry onClick={onRetry} className={overlayPrimary}>{t("studioFlow.retry")}</button>
      <button type="button" data-submit-back onClick={onBack} className={overlaySecondary}>{t("studioSubmit.back")}</button>
    </>} />;
}
