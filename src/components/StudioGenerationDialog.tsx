"use client";

import { useAppLanguage } from "@/i18n/provider";
import { overlayPrimary, overlaySecondary, StudioOverlay, type OverlayStage } from "./StudioOverlay";

/** Each stage is one real request of the Studio: nothing here advances on a timer. */
export type StudioStage = "check" | "text" | "request" | "media" | "attach";
export interface StudioRun {
  /** The media generated with the text, or null for a text-only publication. */
  kind: "image" | "video" | "gif" | null;
  stage: StudioStage;
  /** Set when the current stage stopped and needs a decision. */
  error?: string;
  /** The failure was put aside to keep working; the workspace offers the retry instead of the dialog. */
  dismissed?: boolean;
  /** Generated asset being loaded into the editor (stage "attach"). */
  assetId?: number;
}
const TEXT_ONLY: StudioStage[] = ["text"];
const WITH_MEDIA: StudioStage[] = ["check", "text", "request", "media", "attach"];

export function StudioGenerationDialog({ run, retryLabel, chargesAgain, onRetry, onBack, onContinue }: {
  run: StudioRun; retryLabel: string; chargesAgain: boolean; onRetry: () => void; onBack: () => void;
  /** Offered only when the text is ready and no media is still being generated. */
  onContinue?: () => void;
}) {
  const { t } = useAppLanguage();
  const failed = !!run.error;
  const ids = run.kind ? WITH_MEDIA : TEXT_ONLY;
  const current = ids.indexOf(run.stage);
  const label = (stage: StudioStage) => t(stage === "media" ? `studioFlow.stage.media.${run.kind}` : `studioFlow.stage.${stage}`);
  const stages = ids.map((id, index): OverlayStage => ({ id, label: label(id), state: index < current ? "done" : index > current ? "pending" : failed ? "failed" : "running" }));
  return <StudioOverlay failed={failed} title={t(failed ? "studioFlow.failedTitle" : "studioFlow.title")}
    description={t(failed ? current > ids.indexOf("text") ? "studioFlow.textKept" : "studioFlow.setupKept" : run.kind ? "studioFlow.descriptionMedia" : "studioFlow.descriptionText")}
    stagesLabel={t("studioFlow.stages")} stages={stages} announce={label(run.stage)} error={run.error} note={chargesAgain ? t("studioFlow.retryCredits") : undefined}
    actions={<>
      <button type="button" data-run-retry onClick={onRetry} className={overlayPrimary}>{retryLabel}</button>
      {onContinue && <button type="button" data-run-continue onClick={onContinue} className={overlaySecondary}>{t("studioFlow.withoutMedia")}</button>}
      <button type="button" data-run-back onClick={onBack} className={overlaySecondary}>{t("studioFlow.back")}</button>
    </>} />;
}
