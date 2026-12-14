"use client";
import { useAppLanguage } from "@/i18n/provider";

/**
 * brief: the creative request written in the Studio, sent to the media models first. duration: video length in seconds.
 * offeringId and cta: the product promoted and the call to action. endCard: close a video with the logo and link (default on).
 */
export type AutomaticMedia = { kind: "image" | "video" | "gif"; brief?: string; duration?: 5 | 10; offeringId?: string; cta?: string; endCard?: boolean } | null;
export function AutomaticMediaSettings({ value, onChange, disabled = false }: { value: AutomaticMedia; onChange: (value: AutomaticMedia) => void; disabled?: boolean }) {
  const { t } = useAppLanguage();

  return <fieldset disabled={disabled} className="mb-5 space-y-3 rounded-2xl border border-[var(--border-subtle)] p-4">
    <legend className="px-2 text-sm font-bold">{t("customer.text.284")}</legend>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {([ ["none", t("customer.text.285")], ["image", t("customer.text.286")], ["video", t("customer.text.287")], ["gif", t("customer.text.288")] ] as const).map(([kind, label]) => <label key={kind} className={`cursor-pointer rounded-xl border p-3 text-center text-sm font-bold ${(value?.kind || "none") === kind ? "border-violet-500 bg-violet-500/15" : "border-[var(--border-subtle)]"}`}>
        <input type="radio" name="automatic-media-kind" value={kind} checked={(value?.kind || "none") === kind} onChange={() => onChange(kind === "none" ? null : { kind })} className="mr-2 accent-violet-600" />{label}
      </label>)}
    </div>
    {value?.kind === "video" && <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label={t("customer.mediaDraft.duration")}>
      <span className="text-xs font-bold">{t("customer.mediaDraft.duration")}</span>
      {([5, 10] as const).map(seconds => <label key={seconds} className="cursor-pointer text-xs"><input type="radio" name="automatic-media-duration" checked={(value.duration ?? 5) === seconds} onChange={() => onChange({ ...value, duration: seconds })} className="mr-1.5 accent-violet-600" />{t("customer.mediaDraft.durationOption", { seconds, credits: 120 * (seconds / 5) })}</label>)}
    </div>}
    <p className="text-xs text-[var(--text-secondary)]">{t("customer.text.289")}</p>
    {value && <p className="text-xs text-[var(--text-muted)]">{value.kind === "image" ? t("customer.text.290") : t("customer.text.291")} {t("customer.text.292")}</p>}
  </fieldset>;
}
