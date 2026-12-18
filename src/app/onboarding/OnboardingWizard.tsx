"use client";

import { useAppLanguage } from "@/i18n/provider";
import React, { useState } from "react";
import Link from "next/link";
import { createIdempotentFetcher } from "@/lib/idempotent-fetch";
import { useRouter } from "next/navigation";
import { BrandLogo } from "@/components/BrandLogo";
import { useToast } from "@/components/ToastProvider";
import { BrandIntelligenceEditor, inputClass } from "@/components/BrandIntelligenceEditor";
import type { BrandsDocument } from "@/db/schema";
import {
  emptyBrandIntelligence, fromLegacyBrand, legacyBrandFields, mergeSection,
  type BrandIntelligence, type BrandSection, type BrandStrategy,
} from "@/lib/brand-intelligence";
import type { DiscoveredWebsite } from "@/lib/website-discovery";
import {
  Sparkles, Globe, Check, ArrowRight, ArrowLeft, KeyRound, Cpu, Loader2, ExternalLink, AlertTriangle, CircleDashed,
  Share2, PenSquare, CalendarRange, Megaphone, RotateCcw,
} from "lucide-react";

type InitialBrand = Pick<BrandsDocument, "name" | "websiteUrl" | "industry" | "description" |
  "productsServices" | "targetAudience" | "brandVoice" | "tone" | "marketingGoals" |
  "contentPillars" | "suggestedHashtags"> & { intelligence?: unknown };
type Step = "discover" | "ai" | "review" | "activate";
type StageId = "website" | "analysis" | "strategy" | "profile";
type StageState = { status: "pending" | "running" | "done" | "failed" | "skipped"; detail?: string };
type Stages = Record<StageId, StageState>;
type Mode = "idle" | "running" | "ready" | "manual";

// Registration creates "<name>'s Workspace"; until the customer names it, the workspace follows the brand name.
const DEFAULT_WORKSPACE_NAME = /'s Workspace$/;
const STAGE_ORDER: StageId[] = ["website", "analysis", "strategy", "profile"];
const idleStages = (): Stages => ({ website: { status: "pending" }, analysis: { status: "pending" }, strategy: { status: "pending" }, profile: { status: "pending" } });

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
  const { t, locale, formatNumber } = useAppLanguage();
  const router = useRouter();
  const { toast } = useToast();
  const [requestAi] = useState(createIdempotentFetcher);

  const [aiBillingMode, setAiBillingMode] = useState(initialAiBillingMode);
  const [keySaved, setKeySaved] = useState(hasOwnKey);
  const aiReady = aiBillingMode === "managed" ? managedAvailable : keySaved;
  // The AI step only appears when there is a real choice to make or a key is still missing.
  const [showAiStep] = useState(allowedAiModes.length > 1 || !(initialAiBillingMode === "managed" ? managedAvailable : hasOwnKey));
  const steps: Step[] = showAiStep ? ["discover", "ai", "review", "activate"] : ["discover", "review", "activate"];
  const [step, setStep] = useState<Step>("discover");
  const stepIndex = steps.indexOf(step);
  const stepTitle = { discover: t("onboarding.stepBrand"), ai: t("onboarding.stepAi"), review: t("onboarding.stepProfile"), activate: t("onboarding.stepActivate") }[step];

  const [brandName, setBrandName] = useState(initialBrand?.name || "");
  const [websiteUrl, setWebsiteUrl] = useState(initialBrand?.websiteUrl || "");
  const [notes, setNotes] = useState(initialBrand?.productsServices || "");
  const [workspaceTouched, setWorkspaceTouched] = useState(!!initialWorkspaceName && !DEFAULT_WORKSPACE_NAME.test(initialWorkspaceName));
  const [workspaceInput, setWorkspaceInput] = useState(initialWorkspaceName);
  const workspaceName = workspaceTouched ? workspaceInput : brandName;
  const [byokApiKey, setByokApiKey] = useState("");
  const [savingKey, setSavingKey] = useState(false);

  const [profile, setProfile] = useState<BrandIntelligence | null>(() => initialBrand?.intelligence ? fromLegacyBrand(initialBrand, locale) : null);
  const [website, setWebsite] = useState<DiscoveredWebsite | null>(null);
  const [stages, setStages] = useState<Stages>(idleStages);
  const [mode, setMode] = useState<Mode>(profile ? "ready" : "idle");
  const [analysedFor, setAnalysedFor] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [regenerating, setRegenerating] = useState<BrandSection | null>(null);
  const [sectionErrors, setSectionErrors] = useState<Partial<Record<BrandSection, string>>>({});
  const [submitting, setSubmitting] = useState<string | null>(null);

  const labelClass = "block text-xs font-bold text-[var(--text-secondary)]";
  const fingerprint = JSON.stringify([brandName.trim(), websiteUrl.trim(), notes.trim()]);
  const siteLabel = websiteUrl.trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
  const setStage = (id: StageId, state: StageState) => setStages(current => ({ ...current, [id]: state }));

  async function post(action: string, payload: Record<string, unknown>, retry = attempt) {
    const response = await requestAi("/api/onboarding", {
      method: "POST", headers: { "Content-Type": "application/json" },
      // A deliberate retry is a new request; an interrupted one reuses its key and is never paid twice.
      body: JSON.stringify({ action, workspaceId, createWorkspace, ...payload, ...(retry ? { attempt: retry } : {}) }),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, data };
  }

  /** Manual profile: what the customer typed, ready to complete by hand. */
  function manualProfile() {
    const base = profile ?? emptyBrandIntelligence(locale);
    return notes.trim() && !base.identity.summary.value ? { ...base, identity: { ...base.identity, summary: { value: notes.trim(), source: "user" as const } } } : base;
  }

  async function runStrategy(current: BrandIntelligence, retry = attempt) {
    setStage("strategy", { status: "running" });
    const result = await post("strategy", { brandName, profile: current, platforms: [] }, retry).catch(() => ({ ok: false, data: {} as Record<string, string> }));
    if (!result.ok) { setStage("strategy", { status: "failed", detail: result.data.error || t("onboarding.stage.failed") }); return current; }
    const strategy = result.data.strategy as BrandStrategy;
    // Goals the customer already chose stay chosen.
    const merged = { ...current, strategy: { ...strategy, objectives: current.strategy.objectives.length ? current.strategy.objectives : strategy.objectives } };
    setStage("strategy", { status: "done", detail: t("onboarding.stage.strategyDone", { pillars: formatNumber(strategy.pillars.length), topics: formatNumber(strategy.topics.length) }) });
    return merged;
  }

  /** Runs the real stages in order; each one that succeeds is kept even if a later one fails. */
  async function analyse(from: StageId = "website", retry = attempt) {
    setMode("running"); setAnalysedFor(fingerprint);
    let site = from === "website" ? null : website;
    if (from === "website") {
      setStages(idleStages());
      if (websiteUrl.trim()) {
        setStage("website", { status: "running" });
        const result = await post("read_website", { websiteUrl }, retry).catch(() => ({ ok: false, data: {} }));
        site = result.ok ? (result.data.website as DiscoveredWebsite | null) : null;
        setWebsite(site);
        setStage("website", site ? { status: "done", detail: t("onboarding.stage.websiteDone", { count: formatNumber(site.pages.length), pages: [...new Set(site.pages.map(page => page.title.split(/[|–—-]/)[0].trim() || page.url))].slice(0, 4).join(", ") }) }
          : { status: "failed", detail: t("onboarding.stage.websiteFailed") });
      } else setStage("website", { status: "skipped", detail: t("onboarding.stage.websiteSkipped") });
    }
    let current = profile;
    if (from === "website" || from === "analysis") {
      setStage("analysis", { status: "running" });
      const result = await post("analyze", { brandName, websiteUrl, notes, website: site, previous: profile }, retry).catch(() => ({ ok: false, data: {} as Record<string, string> }));
      if (!result.ok) {
        if (result.data.code === "AI_UNAVAILABLE") {
          for (const id of ["analysis", "strategy", "profile"] as const) setStage(id, { status: "skipped", detail: id === "analysis" ? t("onboarding.profile.aiUnavailable") : undefined });
          setProfile(manualProfile()); setMode("manual"); return;
        }
        setStage("analysis", { status: "failed", detail: result.data.error || t("onboarding.stage.failed") });
        setStage("strategy", { status: "pending" });
        setProfile(manualProfile()); setMode("manual"); return;
      }
      current = result.data.profile as BrandIntelligence;
      // Part of the analysis may fail while the rest succeeds: those sections can be regenerated on their own.
      const failed = (result.data.failedSections ?? []) as BrandSection[];
      setSectionErrors(Object.fromEntries(failed.map(section => [section, t("onboarding.stage.sectionFailed")])));
      setStage("analysis", { status: "done", detail: [t("onboarding.stage.analysisDone", { count: formatNumber(current.offerings.length), industry: current.identity.primaryIndustry.value || "—" }),
        failed.length ? t("onboarding.stage.analysisPartial", { sections: failed.map(section => t(`brandIntel.section.${section}`)).join(", ") }) : ""].filter(Boolean).join(" · ") });
      setProfile(current);
    }
    if (current && !current.edited.includes("strategy")) current = await runStrategy(current, retry);
    else if (current) setStage("strategy", { status: "skipped", detail: t("onboarding.stage.strategyKept") });
    setStage("profile", { status: "running" });
    if (current) setProfile(current);
    setStage("profile", { status: "done", detail: t("onboarding.stage.profileDone") });
    setMode("ready");
  }

  async function retryStage(id: StageId) {
    const next = attempt + 1;
    setAttempt(next);
    if (id === "strategy" && profile) {
      setMode("running");
      const updated = await runStrategy(profile, next);
      setProfile(updated); setMode("ready");
      return;
    }
    await analyse(id === "website" ? "website" : "analysis", next);
  }

  async function regenerate(section: BrandSection) {
    if (!profile) return;
    setRegenerating(section); setSectionErrors(current => ({ ...current, [section]: undefined }));
    try {
      const result = await post("regenerate", { section, brandName, websiteUrl, notes, website, profile, platforms: [] });
      if (!result.ok) { setSectionErrors(current => ({ ...current, [section]: result.data.error || t("onboarding.stage.failed") })); return; }
      const fresh = result.data.profile as BrandIntelligence;
      // Only the requested section changes, whatever was edited meanwhile elsewhere.
      setProfile(current => current ? { ...mergeSection(current, section, fresh[section] as never), evidence: section === "strategy" ? current.evidence : fresh.evidence } : fresh);
    } finally { setRegenerating(null); }
  }

  function goToReview() {
    setStep("review");
    if (aiReady && analysedFor !== fingerprint) void analyse();
    else if (!aiReady && !profile) { setProfile(manualProfile()); setMode("manual"); }
  }
  function next() {
    if (step === "discover") { if (showAiStep) setStep("ai"); else goToReview(); }
    else if (step === "ai") goToReview();
    else if (step === "review") setStep("activate");
  }
  function back() { setStep(steps[Math.max(0, stepIndex - 1)]); }

  async function saveKeyAndContinue() {
    if (createWorkspace) { goToReview(); return; } // Stored with the new workspace when setup completes.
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
      setStep("review");
      if (analysedFor !== fingerprint) void analyse();
    } finally { setSavingKey(false); }
  }

  async function finish(redirectTo: string) {
    const final = profile ?? manualProfile();
    setSubmitting(redirectTo);
    try {
      const response = await fetch("/api/onboarding", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "complete", workspaceId, createWorkspace,
          workspaceName: workspaceName.trim() || brandName.trim(), brandName: brandName.trim(), websiteUrl: websiteUrl.trim(),
          ...legacyBrandFields(final), intelligence: final, platforms: [], aiBillingMode,
          byokApiKey: createWorkspace && aiBillingMode === "byok" ? byokApiKey.trim() : "", planSlug: "free",
        }),
      });
      const data = await response.json();
      if (!response.ok) { toast(t("customer.text.126"), data.error || t("customer.text.127"), "error"); return; }
      toast(t("customer.text.128"), t("customer.brandReady", { name: brandName }));
      router.push(redirectTo);
      router.refresh();
    } finally { setSubmitting(null); }
  }

  const stageIcon = (state: StageState) => state.status === "running" ? <Loader2 className="h-4 w-4 animate-spin text-violet-400" />
    : state.status === "done" ? <Check className="h-4 w-4 text-emerald-400" />
    : state.status === "failed" ? <AlertTriangle className="h-4 w-4 text-amber-400" />
    : <CircleDashed className="h-4 w-4 text-[var(--text-muted)]" />;
  const stageLabel = (id: StageId) => id === "website" ? t("onboarding.stage.website", { site: siteLabel || "—" }) : t(`onboarding.stage.${id}`);
  const progress = <ol className="space-y-2" aria-live="polite" data-onboarding="stages">
    {STAGE_ORDER.map(id => <li key={id} data-stage={id} data-status={stages[id].status} className="flex items-start gap-3 text-sm">
      <span className="mt-0.5">{stageIcon(stages[id])}</span>
      <span className="min-w-0 flex-1">
        <span className={stages[id].status === "pending" ? "text-[var(--text-muted)]" : "font-semibold"}>{stageLabel(id)}</span>
        {stages[id].detail && <span className="mt-0.5 block text-xs text-[var(--text-secondary)]">{stages[id].detail}</span>}
      </span>
      {stages[id].status === "failed" && aiReady && mode !== "running" && id !== "profile" && <button type="button" onClick={() => void retryStage(id)} data-retry={id}
        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-bold hover:bg-violet-500/10"><RotateCcw className="h-3 w-3" />{t("onboarding.stage.retry")}</button>}
    </li>)}
  </ol>;

  const actions = [
    { href: "/app/social", icon: Share2, key: "connect" },
    { href: "/app/studio", icon: PenSquare, key: "post" },
    { href: "/app/calendar", icon: CalendarRange, key: "plan" },
    { href: "/app/campaigns", icon: Megaphone, key: "campaign" },
  ];

  return (
    <div className="min-h-screen px-4 py-10 sm:px-6 lg:px-8">
      <div className={`mx-auto ${step === "review" ? "max-w-3xl" : "max-w-2xl"}`}>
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
          {step === "discover" && <form id="onboarding-brand" className="space-y-5" onSubmit={event => { event.preventDefault(); if (brandName.trim()) next(); }}>
            <div>
              <h1 className="text-2xl font-extrabold">{createWorkspace ? t("onboarding.brand.titleNew") : t("onboarding.brand.title")}</h1>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{t("onboarding.brand.subtitle")}</p>
            </div>
            <label className={labelClass}>{t("onboarding.brand.name")}
              <input required autoFocus value={brandName} onChange={event => setBrandName(event.target.value)} placeholder={t("onboarding.brand.namePlaceholder")} maxLength={300} className={`${inputClass} py-2.5 text-base font-semibold`} />
            </label>
            <label className={labelClass}>{t("onboarding.brand.website")}
              <span className="relative block">
                <Globe className="absolute left-4 top-[1.05rem] h-4 w-4 text-cyan-400" aria-hidden="true" />
                <input type="text" inputMode="url" value={websiteUrl} onChange={event => setWebsiteUrl(event.target.value)} placeholder="tumarca.com" maxLength={2000} className={`${inputClass} py-2.5 pl-11`} />
              </span>
              <span className="mt-1 block font-normal text-[var(--text-muted)]">{t("onboarding.brand.websiteHelp")}</span>
            </label>
            <label className={labelClass}>{t("onboarding.brand.notes")}
              <textarea rows={3} value={notes} onChange={event => setNotes(event.target.value)} placeholder={t("onboarding.brand.notesPlaceholder")} maxLength={4000} className={inputClass} />
            </label>
            <label className={labelClass}>{t("onboarding.brand.workspaceName")}
              <input value={workspaceName} onChange={event => { setWorkspaceTouched(true); setWorkspaceInput(event.target.value); }} maxLength={300} className={inputClass} />
              <span className="mt-1 block font-normal text-[var(--text-muted)]">{t("onboarding.brand.workspaceHelp")}</span>
            </label>
          </form>}

          {step === "ai" && <div className="space-y-5">
            <div>
              <h1 className="text-2xl font-extrabold">{t("onboarding.ai.title")}</h1>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{allowedAiModes.length > 1 ? t("onboarding.ai.subtitleChoice") : t("onboarding.ai.subtitle")}</p>
            </div>
            {allowedAiModes.length > 1 && <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t("onboarding.ai.title")}>
              {([["managed", Cpu, "border-cyan-400 bg-cyan-500/10"], ["byok", KeyRound, "border-violet-500 bg-violet-500/10"]] as const).map(([value, Icon, active]) =>
                <button key={value} type="button" role="radio" aria-checked={aiBillingMode === value} onClick={() => setAiBillingMode(value)}
                  className={`rounded-2xl p-4 text-left transition-all ${aiBillingMode === value ? `border-2 ${active}` : "elevated-card"}`}>
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <div className="mt-2 text-sm font-extrabold">{t(`onboarding.ai.${value}`)}</div>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">{t(`onboarding.ai.${value}Help`)}</p>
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

          {step === "review" && <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-2xl font-extrabold">{t("onboarding.profile.title")}</h1>
                <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{mode === "manual" ? t("onboarding.profile.subtitleManual") : t("onboarding.profile.subtitleAi")}</p>
              </div>
              {aiReady && mode !== "running" && <button type="button" onClick={() => { setAttempt(attempt + 1); void analyse("website", attempt + 1); }} className="inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold">
                <Sparkles className="h-4 w-4" />{mode === "ready" ? t("onboarding.profile.regenerate") : t("onboarding.profile.generate")}
              </button>}
            </div>
            {mode === "running" && <div role="status" className="elevated-card rounded-2xl p-5">{progress}</div>}
            {mode !== "running" && STAGE_ORDER.some(id => stages[id].status !== "pending") && <details className="elevated-card rounded-2xl px-4 py-3" open={STAGE_ORDER.some(id => stages[id].status === "failed")}>
              <summary className="cursor-pointer text-xs font-bold text-[var(--text-secondary)]">{t("onboarding.stage.summary")}</summary>
              <div className="mt-3">{progress}</div>
            </details>}
            {!aiReady && mode === "manual" && <p className="rounded-2xl border border-[var(--border-subtle)] p-4 text-xs text-[var(--text-secondary)]">{t("onboarding.profile.manualNote")}</p>}
            {mode !== "running" && profile && <BrandIntelligenceEditor value={profile} onChange={setProfile} regenerating={regenerating} sectionErrors={sectionErrors}
              onRegenerate={aiReady && mode === "ready" ? section => void regenerate(section) : undefined} />}
          </div>}

          {step === "activate" && profile && <div className="space-y-6">
            <div>
              <h1 className="text-2xl font-extrabold">{t("onboarding.activate.title", { name: brandName })}</h1>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{t("onboarding.activate.subtitle")}</p>
            </div>
            <dl className="grid gap-3 sm:grid-cols-2" data-onboarding="summary">
              {[
                [t("brandIntel.identity.primaryIndustry"), [profile.identity.primaryIndustry.value, ...profile.identity.secondaryIndustries.slice(0, 2)].map(value => value.replace(/[.;,]+$/, "")).filter(Boolean).join(", ")],
                [t("brandIntel.section.offerings"), profile.offerings.length ? profile.offerings.map(item => item.name).slice(0, 5).join(", ") : "—"],
                [t("brandIntel.audience.primary"), profile.audience.primary.value || "—"],
                [t("brandIntel.strategy.pillars"), profile.strategy.pillars.map(item => item.name).join(", ") || "—"],
              ].map(([label, value]) => <div key={label} className="elevated-card rounded-2xl p-4">
                <dt className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{label}</dt>
                <dd className="mt-1 line-clamp-3 text-sm">{value || "—"}</dd>
              </div>)}
            </dl>
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">{t("onboarding.activate.next")}</p>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">{actions.map(({ href, icon: Icon, key }) => <li key={key}>
                <button type="button" disabled={!!submitting || !brandName.trim()} onClick={() => void finish(href)} data-activate={key}
                  className="elevated-card flex w-full items-start gap-3 rounded-2xl p-4 text-left hover:border-violet-500 disabled:opacity-60">
                  {submitting === href ? <Loader2 className="mt-0.5 h-5 w-5 animate-spin text-violet-400" /> : <Icon className="mt-0.5 h-5 w-5 text-violet-400" aria-hidden="true" />}
                  <span><span className="block text-sm font-extrabold">{t(`onboarding.activate.${key}`)}</span><span className="mt-0.5 block text-xs text-[var(--text-secondary)]">{t(`onboarding.activate.${key}Help`)}</span></span>
                </button>
              </li>)}</ul>
              <p className="mt-3 text-xs text-[var(--text-muted)]">{t("onboarding.activate.editLater")} <Link href="/app/brand" className="text-cyan-400 hover:underline">{t("onboarding.activate.brandPage")}</Link></p>
            </div>
          </div>}

          <div className="mt-8 flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-6">
            <button type="button" disabled={stepIndex === 0 || !!submitting || mode === "running"} onClick={back} className="elevated-card inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-40">
              <ArrowLeft className="h-4 w-4" /> {t("onboarding.back")}
            </button>
            {step === "discover" && <button type="submit" form="onboarding-brand" data-onboarding="next" disabled={!brandName.trim()} className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-6 py-2.5 text-xs font-bold text-white disabled:opacity-50">
              {t("onboarding.next")} <ArrowRight className="h-4 w-4" />
            </button>}
            {step === "ai" && <button type="button" data-onboarding="next" onClick={next} disabled={savingKey} className={aiReady ? "inline-flex items-center gap-2 rounded-xl bg-violet-600 px-6 py-2.5 text-xs font-bold text-white" : "inline-flex items-center gap-2 rounded-xl border px-5 py-2.5 text-xs font-bold"}>
              {aiReady ? t("onboarding.next") : t("onboarding.ai.later")} <ArrowRight className="h-4 w-4" />
            </button>}
            {step === "review" && <button type="button" data-onboarding="next" onClick={next} disabled={mode === "running" || !profile || !!regenerating} className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-6 py-2.5 text-xs font-bold text-white disabled:opacity-50">
              {t("onboarding.next")} <ArrowRight className="h-4 w-4" />
            </button>}
            {step === "activate" && <button type="button" data-onboarding="finish" disabled={!!submitting || !brandName.trim()} onClick={() => void finish("/app")} className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-500 px-7 py-3 text-xs font-bold text-white shadow-lg disabled:opacity-60">
              {submitting === "/app" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{t("onboarding.finish")}
            </button>}
          </div>
        </div>
      </div>
    </div>
  );
}
