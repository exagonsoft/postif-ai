"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save, Sparkles } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { useToast } from "@/components/ToastProvider";
import { BrandIntelligenceEditor } from "@/components/BrandIntelligenceEditor";
import { createIdempotentFetcher } from "@/lib/idempotent-fetch";
import { mergeSection, type BrandIntelligence, type BrandSection, type BrandStrategy } from "@/lib/brand-intelligence";
import type { DiscoveredWebsite } from "@/lib/website-discovery";

/** The brand page: review and edit the profile the content generators use, regenerate a section or re-analyse. */
export function BrandProfileClient({ brandId, brandName, websiteUrl, initial, canEdit, aiReady }: {
  brandId: number; brandName: string; websiteUrl: string; initial: BrandIntelligence; canEdit: boolean; aiReady: boolean;
}) {
  const { t } = useAppLanguage();
  const { toast } = useToast();
  const router = useRouter();
  const [request] = useState(createIdempotentFetcher);
  const [savedName, setSavedName] = useState(brandName);
  const [name, setName] = useState(brandName);
  const renamed = name.trim() !== savedName;
  const [profile, setProfile] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState<BrandSection | null>(null);
  const [sectionErrors, setSectionErrors] = useState<Partial<Record<BrandSection, string>>>({});
  const [attempt, setAttempt] = useState(0);
  const site = profile.evidence.websiteUrl || websiteUrl;

  async function call(action: string, payload: Record<string, unknown>) {
    const response = await request("/api/brand-intelligence", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, brandId, brandName: name.trim() || savedName, ...payload, ...(attempt ? { attempt } : {}) }) });
    return { ok: response.ok, data: await response.json().catch(() => ({})) };
  }
  const change = (next: BrandIntelligence) => { setProfile(next); setDirty(true); };

  async function save() {
    setSaving(true);
    try {
      const { ok, data } = await call("save", { intelligence: profile, ...(renamed ? { name: name.trim() } : {}) });
      if (!ok) { toast(t("brandIntel.page.saveFailed"), data.error || "", "error"); return; }
      setProfile(data.intelligence); setDirty(false);
      if (renamed) { setSavedName(data.name); setName(data.name); router.refresh(); }
      toast(t("brandIntel.page.saved"), t("brandIntel.page.savedHelp"));
    } finally { setSaving(false); }
  }

  async function regenerate(section: BrandSection) {
    setRegenerating(section); setSectionErrors(current => ({ ...current, [section]: undefined }));
    try {
      const { ok, data } = await call("regenerate", { section, websiteUrl: site, notes: "", profile, platforms: [] });
      if (!ok) { setSectionErrors(current => ({ ...current, [section]: data.error || t("onboarding.stage.failed") })); setAttempt(value => value + 1); return; }
      const fresh = data.profile as BrandIntelligence;
      setProfile(current => ({ ...mergeSection(current, section, fresh[section] as never), evidence: section === "strategy" ? current.evidence : fresh.evidence }));
      setDirty(true);
    } finally { setRegenerating(null); }
  }

  /** Re-reads the website and rebuilds the profile; sections edited by hand and offerings added by hand stay. */
  async function reanalyse() {
    setBusy("website");
    try {
      let website: DiscoveredWebsite | null = null;
      if (site) {
        const read = await call("read_website", { websiteUrl: site });
        website = read.ok ? read.data.website : null;
      }
      setBusy("analysis");
      const analysed = await call("analyze", { websiteUrl: site, notes: "", website, previous: profile });
      if (!analysed.ok) { toast(t("onboarding.stage.failed"), analysed.data.error || "", "error"); setAttempt(value => value + 1); return; }
      let next = analysed.data.profile as BrandIntelligence;
      const failed = (analysed.data.failedSections ?? []) as BrandSection[];
      setSectionErrors(Object.fromEntries(failed.map(section => [section, t("onboarding.stage.sectionFailed")])));
      if (!next.edited.includes("strategy")) {
        setBusy("strategy");
        const built = await call("strategy", { profile: next, platforms: [] });
        if (built.ok) next = { ...next, strategy: { ...(built.data.strategy as BrandStrategy), objectives: profile.strategy.objectives.length ? profile.strategy.objectives : (built.data.strategy as BrandStrategy).objectives } };
        else toast(t("onboarding.stage.failed"), built.data.error || "", "error");
      }
      setProfile(next); setDirty(true);
    } finally { setBusy(null); }
  }

  return <div className="space-y-4">
    <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
      <p className="text-xs text-[var(--text-secondary)]">{busy ? t(`onboarding.stage.${busy === "website" ? "websiteShort" : busy}`) : dirty || renamed ? t("brandIntel.page.unsaved") : t("brandIntel.page.usedBy")}</p>
      <div className="flex flex-wrap gap-2">
        {aiReady && canEdit && <button type="button" onClick={() => void reanalyse()} disabled={!!busy || !!regenerating} data-reanalyse
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-bold hover:bg-violet-500/10 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{t("brandIntel.page.reanalyse")}
        </button>}
        {canEdit && <button type="button" onClick={() => void save()} disabled={(!dirty && !renamed) || !name.trim() || saving || !!busy} data-save
          className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}{t("brandIntel.page.save")}
        </button>}
      </div>
    </div>
    <label className="surface-card block rounded-2xl p-4 text-xs font-bold">{t("brandIntel.page.name")}
      <input type="text" data-brand-name value={name} maxLength={120} required disabled={!canEdit || !!busy} onChange={event => setName(event.target.value)}
        className="elevated-card mt-2 block w-full max-w-md rounded-xl px-3 py-2 text-sm font-semibold" />
      <span className="mt-1.5 block font-normal text-[var(--text-muted)]">{t("brandIntel.page.nameHelp")}</span>
    </label>
    {!canEdit && <p className="rounded-2xl border border-[var(--border-subtle)] p-4 text-xs text-[var(--text-secondary)]">{t("brandIntel.page.readOnly")}</p>}
    <fieldset disabled={!canEdit || !!busy} className="min-w-0">
      <BrandIntelligenceEditor value={profile} onChange={change} regenerating={regenerating} sectionErrors={sectionErrors}
        onRegenerate={aiReady && canEdit ? section => void regenerate(section) : undefined} />
    </fieldset>
  </div>;
}
