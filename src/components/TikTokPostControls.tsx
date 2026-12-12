"use client";

import { useEffect, useId, useState } from "react";
import { Ban } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { tiktokMediaKind, type TikTokCreatorInfo, type TikTokMode, type TikTokPostInput, type TikTokPrivacyLevel } from "@/lib/tiktok-post-types";
import { MediaPreview, type PostMedia } from "./PostMediaPicker";

type Account = { id: number; accountName: string; handle: string; modes: TikTokMode[] };
type Creator = Omit<TikTokCreatorInfo, "maxVideoPostDurationSec"> & { maxVideoPostDurationSec: number | null };
type Details = { creator: Creator; creatorProof: string | null; duration: number | null; mediaIssue: string | null; requiresAiDisclosure: boolean };
const init = { privacyLevel: null as TikTokPrivacyLevel | null, allowComment: false, allowDuet: false, allowStitch: false, brandOrganic: false, brandContent: false, aiGenerated: false };
const section = "elevated-card rounded-xl p-3";
const select = "elevated-card block w-full rounded-lg p-2 disabled:opacity-50";

export function TikTokPostControls({ brandId, media, mediaIds, title, caption, revision, initial, onChange }: {
  brandId: number; media: PostMedia[]; mediaIds: number[]; title: string; caption: string;
  revision: string;
  initial?: Pick<TikTokPostInput, "mode" | "accountId"> | null; onChange: (choices: TikTokPostInput | undefined) => void;
}) {
  const { t, formatNumber } = useAppLanguage();
  const text = (key: string) => t(`social.tiktok.${key}`);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [accountId, setAccountId] = useState(initial?.accountId || 0);
  const [mode, setMode] = useState<TikTokMode | "">(initial?.mode || "");
  const [result, setResult] = useState<{ key: string; details?: Details; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [accountError, setAccountError] = useState(false);
  const [choices, setChoices] = useState(init);
  const [commercial, setCommercial] = useState(false);
  const [consent, setConsent] = useState<string>();
  const consentReasonId = useId();
  const assets = mediaIds.map(id => media.find(asset => asset.id === id && asset.generationStatus === "ready")).filter((asset): asset is PostMedia => !!asset);
  const kind = assets.length === mediaIds.length ? tiktokMediaKind(assets) : null;
  const ids = JSON.stringify(kind ? mediaIds : []);
  const account = accounts?.find(candidate => candidate.id === accountId);
  const eligible = !!(account && mode && account.modes.includes(mode));
  const key = `${brandId}:${accountId}:${mode}:${ids}:${attempt}`;

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/social/tiktok/creator-info?brandId=${brandId}`, { cache: "no-store", signal: controller.signal }).then(async res => {
      if (!res.ok) throw new Error();
      const { accounts } = await res.json();
      if (!controller.signal.aborted) setAccounts(accounts);
    }).catch(() => { if (!controller.signal.aborted) setAccountError(true); });
    return () => controller.abort();
  }, [brandId, attempt]);

  useEffect(() => {
    if (!eligible) return;
    const controller = new AbortController();
    void fetch("/api/social/tiktok/creator-info", {
      method: "POST", cache: "no-store", signal: controller.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brandId, accountId, mode, mediaIds: JSON.parse(ids) }),
    }).then(async res => {
      const data = await res.json();
      if (!controller.signal.aborted) setResult(res.ok ? { key, details: data } : { key, error: data.code });
    }).catch(() => { if (!controller.signal.aborted) setResult({ key, error: "unavailable" }); });
    return () => controller.abort();
  }, [key, eligible, brandId, accountId, mode, ids]);

  const details = result?.key === key ? result.details : undefined;
  const info = details?.creator;
  const error = result?.key === key ? result.error : undefined;
  const direct = mode === "direct";
  const textValid = kind === "photo" ? title.trim().length <= 90 && caption.length <= 4000 : caption.length <= 2200;
  const blockers: string[] = [];
  if (info) {
    if (!kind || details.mediaIssue === "media") blockers.push("media");
    if (details.mediaIssue === "duration") blockers.push("duration");
    if (!textValid) blockers.push(kind === "photo" ? "photoTextLimits" : "videoTextLimits");
    if (direct) {
      if (!info.privacyLevelOptions.length) blockers.push("noPrivacy");
      else if (!choices.privacyLevel) blockers.push("choosePrivacy");
      if (commercial && !choices.brandContent && !choices.brandOrganic) blockers.push("chooseDisclosure");
      if (details.requiresAiDisclosure && !choices.aiGenerated) blockers.push("aiRequired");
    }
    if (!details.creatorProof && !blockers.length) blockers.push("refreshCreator");
  }
  const valid = !!(mode && details?.creatorProof && !blockers.length);
  const reset = () => { setChoices(init); setCommercial(false); setConsent(undefined); onChange(undefined); };
  const edit = (next: typeof choices) => { setChoices(next); setConsent(undefined); onChange(undefined); };
  const toggleConsent = (checked: boolean) => {
    setConsent(checked ? revision : undefined);
    onChange(checked && valid && mode && details?.creatorProof ? { ...choices, mode, accountId, consent: true, creatorProof: details.creatorProof } : undefined);
  };
  return <section className="space-y-3 rounded-xl border border-cyan-500/30 p-4 text-sm">
    <h3 className="font-bold">{text("settings")}</h3>
    <label className="block">{text("account")}
      <select className={select} value={accountId || ""} onChange={event => { setAccountId(Number(event.target.value)); setMode(""); reset(); }}>
        <option value="">{text("chooseAccount")}</option>
        {accounts?.map(account => <option key={account.id} value={account.id}>{account.accountName}{account.handle.startsWith("@") ? ` (${account.handle})` : ""}</option>)}
      </select>
    </label>
    {!accountError && accounts?.length === 0 && <p role="status">{text("reconnect")}</p>}
    {account && <label className="block">{text("mode")}
      <select className={select} value={mode} onChange={event => { setMode(event.target.value as TikTokMode | ""); reset(); }}>
        <option value="">{text("chooseMode")}</option>
        {account.modes.map(mode => <option key={mode} value={mode}>{text(mode)}</option>)}
      </select>
    </label>}
    {eligible && !info && !error && <p role="status">{text("loading")}</p>}
    {(accountError || error) && <p role="alert">{text(error === "limited" || error === "reconnect" ? error : "unavailable")}{" "}
      <button type="button" className="underline" onClick={() => { reset(); setAccountError(false); setAttempt(value => value + 1); }}>{text("refresh")}</button>
    </p>}
    {info && <div className="flex items-center justify-between gap-2"><p className="font-semibold">{info.creatorNickname}{info.creatorUsername ? ` (@${info.creatorUsername})` : ""}</p>
      <button type="button" className="text-xs underline" onClick={() => { reset(); setAttempt(value => value + 1); }}>{text("refreshCreator")}</button></div>}
    <div className={section}>
      <h4 className="font-semibold">{text("preview")}</h4>
      {assets.map(asset => <MediaPreview key={asset.id} asset={asset} />)}
      {kind === "photo" && <p className="font-semibold">{title}</p>}
      {(mode !== "inbox" || kind === "photo") && caption && <p className="whitespace-pre-wrap break-words">{caption}</p>}
      {(!kind || details?.mediaIssue === "media") && <p role="status">{text("media")}</p>}
      {!textValid && <p role="alert">{text(kind === "photo" ? "photoTextLimits" : "videoTextLimits")}</p>}
      {details?.mediaIssue === "duration" && <p role="alert">{text("duration")}</p>}
      {kind === "video" && !!info?.maxVideoPostDurationSec && <p>{t("social.tiktok.maxDuration", { seconds: formatNumber(info.maxVideoPostDurationSec) })}
        {details?.duration != null && <> · {t("social.tiktok.videoDuration", { seconds: formatNumber(details.duration) })}</>}
      </p>}
    </div>
    {info && direct && <>
      <label className="block">{text("privacy")}
        <select className={select} value={choices.privacyLevel ?? ""} onChange={event => edit({ ...choices, privacyLevel: (event.target.value || null) as TikTokPrivacyLevel | null })}>
          <option value="">{text("choosePrivacy")}</option>
          {info.privacyLevelOptions.map(level => <option key={level} value={level} disabled={choices.brandContent && level === "SELF_ONLY"}>{text(level)}</option>)}
        </select>
      </label>
      {!info.privacyLevelOptions.length && <p role="alert">{text("noPrivacy")}</p>}
      <div className="flex flex-wrap gap-3">
        {([["allowComment", info.commentDisabled], ["allowDuet", info.duetDisabled], ["allowStitch", info.stitchDisabled]] as const).filter(([field]) => field === "allowComment" || kind !== "photo").map(([field, disabled]) =>
          <label key={field} className={disabled ? "opacity-50" : undefined}><input className="mr-1" type="checkbox" disabled={disabled} checked={choices[field] && !disabled} onChange={event => edit({ ...choices, [field]: event.target.checked })} />{text(field)}</label>)}
      </div>
      <label className="block"><input className="mr-1" type="checkbox" checked={commercial} onChange={event => { setCommercial(event.target.checked); edit({ ...choices, brandOrganic: false, brandContent: false }); }} />{text("disclosure")}</label>
      {commercial && <div className={section}>
        <label className="block"><input className="mr-1" type="checkbox" checked={choices.brandOrganic} onChange={event => edit({ ...choices, brandOrganic: event.target.checked })} />{text("brandOrganic")}</label>
        <label className="block"><input className="mr-1" type="checkbox" disabled={choices.privacyLevel === "SELF_ONLY"} checked={choices.brandContent} onChange={event => edit({ ...choices, brandContent: event.target.checked })} />{text("brandContent")}</label>
        {(choices.brandContent || choices.privacyLevel === "SELF_ONLY") && <p>{text("brandPrivacy")}</p>}
        <p role="status">{text(choices.brandContent ? "partnershipLabel" : choices.brandOrganic ? "promotionLabel" : "chooseDisclosure")}</p>
      </div>}
      <label className="block"><input className="mr-1" type="checkbox" checked={choices.aiGenerated} onChange={event => edit({ ...choices, aiGenerated: event.target.checked })} />{text("aiGenerated")}</label>
      {details?.requiresAiDisclosure && !choices.aiGenerated && <p role="status">{text("aiRequired")}</p>}
      <p>{text("terms")}{" "}
        {choices.brandContent && <><a href="https://www.tiktok.com/legal/page/global/bc-policy/en" target="_blank" rel="noreferrer" className="underline">{text("brandPolicy")}</a>{" · "}</>}
        <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer" className="underline">{text("musicTerms")}</a>
      </p>
      <p>{text("processingNotice")}</p>
    </>}
    {mode === "inbox" && <p>{text("inboxNotice")}</p>}
    {info && <>
      <label className="block" title={blockers.length ? blockers.map(text).join(" · ") : undefined}>
        <input className="mr-1" type="checkbox" disabled={!valid} aria-describedby={blockers.length ? consentReasonId : undefined} checked={consent === revision && valid} onChange={event => toggleConsent(event.target.checked)} />
        {text(direct ? "consent" : "consentInbox")}
      </label>
      {blockers.length > 0 && <p id={consentReasonId} role="status" className="flex items-start gap-2 text-amber-400">
        <Ban aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{t("social.tiktok.consentBlocked", { requirements: blockers.map(text).join(" · ") })}</span>
      </p>}
    </>}
  </section>;
}
