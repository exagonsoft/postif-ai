"use client";

import { useAppLanguage } from "@/i18n/provider";
import React, { useState } from "react";
import { createIdempotentFetcher } from "@/lib/idempotent-fetch";
import { useRouter } from "next/navigation";
import { BrandLogo } from "@/components/BrandLogo";
import { useToast } from "@/components/ToastProvider";
import type { BrandsDocument } from "@/db/schema";
import { BRAND_INDUSTRIES, BRAND_TONES, MARKETING_GOALS } from "@/lib/brand-profile-options";
import { Sparkles, Globe, Check, ArrowRight, ArrowLeft, KeyRound, Cpu, Loader2, X, RefreshCw, ExternalLink } from "lucide-react";

type InitialBrand = Pick<BrandsDocument, "name" | "websiteUrl" | "industry" | "description" |
  "productsServices" | "targetAudience" | "brandVoice" | "tone" | "marketingGoals" |
  "contentPillars" | "suggestedHashtags">;
type Step = "brand" | "ai" | "profile";
type DiscoveryState = "idle" | "running" | "done" | "unavailable" | "failed";

// Registration creates "<name>'s Workspace"; until the customer names it, the workspace follows the brand name.
const DEFAULT_WORKSPACE_NAME = /'s Workspace$/;
const GOAL_KEYS: Record<string, string> = {
  "Brand awareness": "awareness", "Lead generation": "leads", Sales: "sales",
  "Community engagement": "community", "Website traffic": "traffic", "Customer education": "education",
};
const TONE_KEYS: Record<string, string> = {
  "Innovative & Visionary": "customer.text.158", "Authoritative & Executive": "customer.text.159", "Friendly & Conversational": "customer.text.160",
  "Educational & Practical": "customer.text.161", "Bold & Provocative": "customer.text.162", "Empathetic & Community-First": "customer.text.163",
};
const INDUSTRY_KEYS: Record<string, string> = {
  "AI & Developer Infrastructure": "customer.text.148", "B2B SaaS": "customer.text.149", "E-Commerce & Consumer Brands": "customer.text.150",
  "Health, Fitness & Wellness": "customer.text.151", "Marketing Agency": "customer.text.152", "FinTech & Financial Services": "customer.text.153",
};
const MAX_GOALS = 3;

export default function OnboardingWizard({ workspaceId, createWorkspace, initialWorkspaceName, initialBrand, initialAiBillingMode, allowedAiModes, hasOwnKey, managedAvailable }: {
  workspaceId: number;
  createWorkspace: boolean;
  initialWorkspaceName: string;
  initialBrand: InitialBrand | null;
  initialAiBillingMode: "managed" | "byok";
  allowedAiModes: ("managed" | "byok")[];
  hasOwnKey: boolean;
  managedAvailable: boolean;
}) {
  const { t, formatNumber } = useAppLanguage();
  const router = useRouter();
  const { toast } = useToast();
  const [requestAi] = useState(createIdempotentFetcher);

  const [aiBillingMode, setAiBillingMode] = useState(initialAiBillingMode);
  const [keySaved, setKeySaved] = useState(hasOwnKey);
  const aiReady = aiBillingMode === "managed" ? managedAvailable : keySaved;
  // The AI step only appears when there is a real choice to make or a key is still missing.
  const [showAiStep] = useState(allowedAiModes.length > 1 || !(initialAiBillingMode === "managed" ? managedAvailable : hasOwnKey));
  const steps: Step[] = showAiStep ? ["brand", "ai", "profile"] : ["brand", "profile"];
  const [step, setStep] = useState<Step>("brand");
  const stepIndex = steps.indexOf(step);
  const stepTitle = { brand: t("onboarding.stepBrand"), ai: t("onboarding.stepAi"), profile: t("onboarding.stepProfile") }[step];

  const [brandName, setBrandName] = useState(initialBrand?.name || "");
  const [websiteUrl, setWebsiteUrl] = useState(initialBrand?.websiteUrl || "");
  const [notes, setNotes] = useState(initialBrand?.productsServices || "");
  const [workspaceTouched, setWorkspaceTouched] = useState(!!initialWorkspaceName && !DEFAULT_WORKSPACE_NAME.test(initialWorkspaceName));
  const [workspaceInput, setWorkspaceInput] = useState(initialWorkspaceName);
  const workspaceName = workspaceTouched ? workspaceInput : brandName;

  const [byokApiKey, setByokApiKey] = useState("");
  const [savingKey, setSavingKey] = useState(false);

  const [industry, setIndustry] = useState(initialBrand?.industry || "");
  const [description, setDescription] = useState(initialBrand?.description || "");
  const [productsServices, setProductsServices] = useState(initialBrand?.productsServices || "");
  const [targetAudience, setTargetAudience] = useState(initialBrand?.targetAudience || "");
  const [brandVoice, setBrandVoice] = useState(initialBrand?.brandVoice || "");
  // Registration stores a generic tone; only the offered tones can be shown as selected.
  const [tone, setTone] = useState((BRAND_TONES as readonly string[]).includes(initialBrand?.tone ?? "") ? initialBrand!.tone : "Friendly & Conversational");
  const [marketingGoals, setMarketingGoals] = useState<string[]>(initialBrand?.marketingGoals?.length ? initialBrand.marketingGoals : ["Brand awareness"]);
  const [contentPillars, setContentPillars] = useState<string[]>(initialBrand?.contentPillars || []);
  const [suggestedHashtags, setSuggestedHashtags] = useState<string[]>(initialBrand?.suggestedHashtags || []);
  const [initialStrategy, setInitialStrategy] = useState("");
  const [discovery, setDiscovery] = useState<DiscoveryState>("idle");
  const [discoveredFor, setDiscoveredFor] = useState("");
  const [website, setWebsite] = useState<{ requested: boolean; read: boolean; title: string | null } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inputClass = "elevated-card mt-1.5 w-full rounded-xl px-4 py-2.5 text-sm font-normal placeholder:font-normal placeholder:text-[var(--text-muted)] focus:border-violet-500 focus:outline-none";
  const labelClass = "block text-xs font-bold text-[var(--text-secondary)]";
  const toneLabel = (value: string) => TONE_KEYS[value] ? t(TONE_KEYS[value]) : value;
  const industryLabel = (value: string) => INDUSTRY_KEYS[value] ? t(INDUSTRY_KEYS[value]) : value;
  const goalLabel = (value: string) => GOAL_KEYS[value] ? t(`onboarding.goal.${GOAL_KEYS[value]}`) : value;
  const brandFingerprint = JSON.stringify([brandName.trim(), websiteUrl.trim(), notes.trim()]);

  async function runDiscovery() {
    setDiscovery("running"); setDiscoveredFor(brandFingerprint);
    try {
      const response = await requestAi("/api/onboarding", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "discover", workspaceId, createWorkspace, brandName, websiteUrl, notes }),
      });
      const data = await response.json();
      if (!response.ok) { setDiscovery(data.code === "AI_UNAVAILABLE" ? "unavailable" : "failed"); return; }
      const result = data.discovery;
      setIndustry(result.industry || "");
      setDescription(result.description || "");
      setProductsServices(result.productsServices || notes);
      setTargetAudience(result.targetAudience || "");
      setBrandVoice(result.brandVoice || "");
      if ((BRAND_TONES as readonly string[]).includes(result.tone)) setTone(result.tone);
      if (Array.isArray(result.marketingGoals) && result.marketingGoals.length) setMarketingGoals(result.marketingGoals.slice(0, MAX_GOALS));
      setContentPillars(Array.isArray(result.contentPillars) ? result.contentPillars : []);
      setSuggestedHashtags(Array.isArray(result.suggestedHashtags) ? result.suggestedHashtags : []);
      setInitialStrategy(result.initialStrategy || "");
      setWebsite(data.website ?? null);
      setDiscovery("done");
    } catch {
      setDiscovery("failed");
    }
  }

  function goToProfile() {
    setStep("profile");
    if (!productsServices.trim()) setProductsServices(notes);
    // Generate automatically once per set of brand details; the customer can regenerate explicitly.
    if (aiReady && discoveredFor !== brandFingerprint) void runDiscovery();
  }
  function next() {
    if (step === "brand") { if (showAiStep) setStep("ai"); else goToProfile(); }
    else if (step === "ai") goToProfile();
  }
  function back() {
    setStep(steps[Math.max(0, stepIndex - 1)]);
  }

  async function saveKeyAndContinue() {
    if (createWorkspace) { goToProfile(); return; } // Stored with the new workspace when setup completes.
    setSavingKey(true);
    try {
      const response = await fetch("/api/billing", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_ai_config", mode: "byok", apiKey: byokApiKey.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { toast(t("onboarding.ai.keyRejected"), data.error || t("onboarding.ai.keyRejectedHelp"), "error"); return; }
      setByokApiKey(""); setKeySaved(true);
      toast(t("onboarding.ai.saved"), t("onboarding.ai.savedHelp"));
      setStep("profile");
      if (discoveredFor !== brandFingerprint) void runDiscovery();
      if (!productsServices.trim()) setProductsServices(notes);
    } finally { setSavingKey(false); }
  }

  const toggleGoal = (goal: string) => setMarketingGoals(current => current.includes(goal)
    ? current.filter(item => item !== goal)
    : current.length >= MAX_GOALS ? current : [...current, goal]);

  async function finish() {
    setSubmitting(true);
    try {
      const response = await fetch("/api/onboarding", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "complete", workspaceId, createWorkspace,
          workspaceName: workspaceName.trim() || brandName.trim(), brandName: brandName.trim(), websiteUrl: websiteUrl.trim(),
          industry, description, productsServices: productsServices || notes, targetAudience, brandVoice, tone,
          marketingGoals, contentPillars, suggestedHashtags, platforms: [], aiBillingMode,
          byokApiKey: createWorkspace && aiBillingMode === "byok" ? byokApiKey.trim() : "", planSlug: "free",
        }),
      });
      const data = await response.json();
      if (!response.ok) { toast(t("customer.text.126"), data.error || t("customer.text.127"), "error"); return; }
      toast(t("customer.text.128"), t("customer.brandReady", { name: brandName }));
      router.push("/app");
      router.refresh();
    } finally { setSubmitting(false); }
  }

  const chip = (selected: boolean) => `rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors ${selected ? "bg-violet-600 text-white" : "elevated-card hover:border-violet-500/40"}`;
  const removableList = (items: string[], setItems: (items: string[]) => void, accent: string) => <div className="flex flex-wrap gap-1.5">
    {items.map(item => <span key={item} className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${accent}`}>
      {item}
      <button type="button" aria-label={t("onboarding.remove", { item })} onClick={() => setItems(items.filter(value => value !== item))} className="opacity-70 hover:opacity-100"><X className="h-3 w-3" /></button>
    </span>)}
  </div>;

  return (
    <div className="min-h-screen px-4 py-10 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-2xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <BrandLogo href="/" showByline />
          <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-3.5 py-1 text-xs font-bold text-violet-300">
            {t("onboarding.progress", { step: formatNumber(stepIndex + 1), total: formatNumber(steps.length), title: stepTitle })}
          </span>
        </div>
        <div className="mt-6 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]" role="progressbar" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={stepIndex + 1}>
          <div className="h-full bg-gradient-to-r from-violet-600 to-cyan-500 transition-all duration-300" style={{ width: `${((stepIndex + 1) / steps.length) * 100}%` }} />
        </div>

        <div className="surface-card mt-6 rounded-3xl p-6 shadow-2xl sm:p-10">
          {step === "brand" && <form id="onboarding-brand" className="space-y-5" onSubmit={event => { event.preventDefault(); if (brandName.trim()) next(); }}>
            <div>
              <h1 className="text-2xl font-extrabold">{createWorkspace ? t("onboarding.brand.titleNew") : t("onboarding.brand.title")}</h1>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{t("onboarding.brand.subtitle")}</p>
            </div>
            <label className={labelClass}>{t("onboarding.brand.name")}
              <input required autoFocus value={brandName} onChange={event => setBrandName(event.target.value)} placeholder={t("onboarding.brand.namePlaceholder")} maxLength={300} className={`${inputClass} text-base font-semibold`} />
            </label>
            <label className={labelClass}>{t("onboarding.brand.website")}
              <span className="relative block">
                <Globe className="absolute left-4 top-[1.15rem] h-4 w-4 text-cyan-400" aria-hidden="true" />
                <input type="text" inputMode="url" value={websiteUrl} onChange={event => setWebsiteUrl(event.target.value)} placeholder="tumarca.com" maxLength={2000} className={`${inputClass} pl-11`} />
              </span>
              <span className="mt-1 block font-normal text-[var(--text-muted)]">{t("onboarding.brand.websiteHelp")}</span>
            </label>
            <label className={labelClass}>{t("onboarding.brand.notes")}
              <textarea rows={3} value={notes} onChange={event => setNotes(event.target.value)} placeholder={t("onboarding.brand.notesPlaceholder")} maxLength={2000} className={inputClass} />
            </label>
            <details className="text-sm">
              <summary className="cursor-pointer text-xs font-bold text-[var(--text-secondary)]">{t("onboarding.brand.moreOptions")}</summary>
              <label className={`${labelClass} mt-3`}>{t("onboarding.brand.workspaceName")}
                <input value={workspaceName} onChange={event => { setWorkspaceTouched(true); setWorkspaceInput(event.target.value); }} maxLength={300} className={inputClass} />
                <span className="mt-1 block font-normal text-[var(--text-muted)]">{t("onboarding.brand.workspaceHelp")}</span>
              </label>
            </details>
          </form>}

          {step === "ai" && <div className="space-y-5">
            <div>
              <h1 className="text-2xl font-extrabold">{t("onboarding.ai.title")}</h1>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{allowedAiModes.length > 1 ? t("onboarding.ai.subtitleChoice") : t("onboarding.ai.subtitle")}</p>
            </div>
            {allowedAiModes.length > 1 && <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t("onboarding.ai.title")}>
              {([["managed", Cpu, "border-cyan-400 bg-cyan-500/10"], ["byok", KeyRound, "border-violet-500 bg-violet-500/10"]] as const).map(([mode, Icon, active]) =>
                <button key={mode} type="button" role="radio" aria-checked={aiBillingMode === mode} onClick={() => setAiBillingMode(mode)}
                  className={`rounded-2xl p-4 text-left transition-all ${aiBillingMode === mode ? `border-2 ${active}` : "elevated-card"}`}>
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <div className="mt-2 text-sm font-extrabold">{t(`onboarding.ai.${mode}`)}</div>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">{t(`onboarding.ai.${mode}Help`)}</p>
                </button>)}
            </div>}
            {aiBillingMode === "managed" && !managedAvailable && <p className="text-xs text-amber-400">{t("onboarding.ai.managedUnavailable")}</p>}
            {aiBillingMode === "byok" && (keySaved
              ? <p className="inline-flex items-center gap-2 text-sm text-emerald-400"><Check className="h-4 w-4" />{t("onboarding.ai.keyReady")}</p>
              : <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (/^sk-\S+$/.test(byokApiKey.trim())) void saveKeyAndContinue(); }}>
                <label className={labelClass}>{t("onboarding.ai.keyLabel")}
                  <input type="password" value={byokApiKey} onChange={event => setByokApiKey(event.target.value)} placeholder="sk-proj-..." autoComplete="off" spellCheck={false} className={inputClass} />
                </label>
                <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-400 hover:underline">{t("onboarding.ai.howTo")}<ExternalLink className="h-3 w-3" /></a>
                <p className="text-xs text-[var(--text-muted)]">{t("onboarding.ai.laterNote")}</p>
                <button type="submit" disabled={savingKey || !/^sk-\S+$/.test(byokApiKey.trim())} className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-bold text-white disabled:opacity-50">
                  {savingKey ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}{t("onboarding.ai.saveContinue")}
                </button>
              </form>)}
          </div>}

          {step === "profile" && <div className="space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-2xl font-extrabold">{t("onboarding.profile.title")}</h1>
                <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{discovery === "done" ? t("onboarding.profile.subtitleAi") : t("onboarding.profile.subtitleManual")}</p>
              </div>
              {aiReady && discovery !== "running" && <button type="button" onClick={() => void runDiscovery()} className="inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold">
                {discovery === "done" ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}{discovery === "done" ? t("onboarding.profile.regenerate") : t("onboarding.profile.generate")}
              </button>}
            </div>

            {discovery === "running" && <div role="status" className="elevated-card flex items-center gap-3 rounded-2xl p-5 text-sm">
              <Loader2 className="h-5 w-5 animate-spin text-violet-400" />
              <span>{websiteUrl.trim() ? t("onboarding.profile.readingSite", { site: websiteUrl.trim().replace(/^https?:\/\//, "").replace(/\/$/, "") }) : t("onboarding.profile.analyzing")}</span>
            </div>}
            {discovery === "done" && website?.requested && <p className={`text-xs ${website.read ? "text-emerald-400" : "text-amber-400"}`}>
              {website.read ? t("onboarding.profile.siteRead", { title: website.title || websiteUrl }) : t("onboarding.profile.siteUnread")}
            </p>}
            {(discovery === "unavailable" || discovery === "failed") && <p role="alert" className="rounded-2xl border border-amber-500/30 p-4 text-xs text-amber-400">{t(discovery === "unavailable" ? "onboarding.profile.aiUnavailable" : "onboarding.profile.aiFailed")}</p>}
            {!aiReady && discovery === "idle" && <p className="rounded-2xl border border-[var(--border-subtle)] p-4 text-xs text-[var(--text-secondary)]">{t("onboarding.profile.manualNote")}</p>}

            {discovery !== "running" && <>
              <fieldset className="space-y-2">
                <legend className={labelClass}>{t("onboarding.profile.industry")}</legend>
                <div className="flex flex-wrap gap-2">
                  {BRAND_INDUSTRIES.map(value => <button key={value} type="button" aria-pressed={industry === value} onClick={() => setIndustry(value)} className={chip(industry === value)}>{industryLabel(value)}</button>)}
                </div>
                <input aria-label={t("onboarding.profile.industryOther")} value={(BRAND_INDUSTRIES as readonly string[]).includes(industry) ? "" : industry} onChange={event => setIndustry(event.target.value)} placeholder={t("onboarding.profile.industryOther")} maxLength={200} className={inputClass} />
              </fieldset>
              <label className={labelClass}>{t("onboarding.profile.offer")}
                <textarea rows={3} value={productsServices} onChange={event => setProductsServices(event.target.value)} maxLength={4000} className={inputClass} />
              </label>
              <label className={labelClass}>{t("onboarding.profile.audience")}
                <textarea rows={2} value={targetAudience} onChange={event => setTargetAudience(event.target.value)} placeholder={t("onboarding.profile.audiencePlaceholder")} maxLength={2000} className={inputClass} />
              </label>
              <fieldset className="space-y-2">
                <legend className={labelClass}>{t("onboarding.profile.tone")}</legend>
                <div className="flex flex-wrap gap-2">
                  {BRAND_TONES.map(value => <button key={value} type="button" aria-pressed={tone === value} onClick={() => setTone(value)} className={chip(tone === value)}>{toneLabel(value)}</button>)}
                </div>
              </fieldset>
              <fieldset className="space-y-2">
                <legend className={labelClass}>{t("onboarding.profile.goals", { max: formatNumber(MAX_GOALS) })}</legend>
                <div className="flex flex-wrap gap-2">
                  {MARKETING_GOALS.map(value => <button key={value} type="button" aria-pressed={marketingGoals.includes(value)} disabled={!marketingGoals.includes(value) && marketingGoals.length >= MAX_GOALS} onClick={() => toggleGoal(value)} className={`${chip(marketingGoals.includes(value))} disabled:opacity-40`}>{goalLabel(value)}</button>)}
                </div>
              </fieldset>
              {!!contentPillars.length && <div className="space-y-2"><p className={labelClass}>{t("onboarding.profile.pillars")}</p>{removableList(contentPillars, setContentPillars, "bg-violet-500/15 text-violet-300")}</div>}
              {!!suggestedHashtags.length && <div className="space-y-2"><p className={labelClass}>{t("onboarding.profile.hashtags")}</p>{removableList(suggestedHashtags, setSuggestedHashtags, "bg-cyan-500/15 text-cyan-300")}</div>}
              <details className="text-sm">
                <summary className="cursor-pointer text-xs font-bold text-[var(--text-secondary)]">{t("onboarding.profile.moreDetails")}</summary>
                <div className="mt-3 space-y-4">
                  {initialStrategy && <p className="text-xs text-[var(--text-secondary)]"><strong>{t("onboarding.profile.strategy")}</strong> {initialStrategy}</p>}
                  <label className={labelClass}>{t("onboarding.profile.description")}
                    <textarea rows={3} value={description} onChange={event => setDescription(event.target.value)} maxLength={4000} className={inputClass} />
                  </label>
                  <label className={labelClass}>{t("onboarding.profile.voice")}
                    <input value={brandVoice} onChange={event => setBrandVoice(event.target.value)} maxLength={1000} className={inputClass} />
                  </label>
                </div>
              </details>
            </>}
          </div>}

          <div className="mt-8 flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-6">
            <button type="button" disabled={stepIndex === 0 || submitting} onClick={back} className="elevated-card inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-40">
              <ArrowLeft className="h-4 w-4" /> {t("onboarding.back")}
            </button>
            {step === "brand" && <button type="submit" form="onboarding-brand" data-onboarding="next" disabled={!brandName.trim()} className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-6 py-2.5 text-xs font-bold text-white disabled:opacity-50">
              {t("onboarding.next")} <ArrowRight className="h-4 w-4" />
            </button>}
            {step === "ai" && <button type="button" data-onboarding="next" onClick={next} disabled={savingKey} className={aiReady ? "inline-flex items-center gap-2 rounded-xl bg-violet-600 px-6 py-2.5 text-xs font-bold text-white" : "inline-flex items-center gap-2 rounded-xl border px-5 py-2.5 text-xs font-bold"}>
              {aiReady ? t("onboarding.next") : t("onboarding.ai.later")} <ArrowRight className="h-4 w-4" />
            </button>}
            {step === "profile" && <button type="button" data-onboarding="finish" disabled={submitting || discovery === "running" || !brandName.trim()} onClick={() => void finish()} className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-500 px-7 py-3 text-xs font-bold text-white shadow-lg disabled:opacity-60">
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{t("onboarding.finish")}
            </button>}
          </div>
        </div>
      </div>
    </div>
  );
}
