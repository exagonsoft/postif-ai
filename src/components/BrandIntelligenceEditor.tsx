"use client";

import React, { useState } from "react";
import { Building2, ChevronDown, Globe, Lightbulb, Loader2, MessageSquareQuote, Package, Plus, RefreshCw, Target, Trash2, Users, X } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { LogoPicker } from "./LogoPicker";
import { BRAND_TONES, MARKETING_GOALS } from "@/lib/brand-profile-options";
import {
  OFFERING_STATUSES, STRATEGY_PLATFORMS, type BrandFact, type BrandIntelligence, type BrandOffering, type BrandSection, type BrandSource,
} from "@/lib/brand-intelligence";

// The reviewable brand profile: six sections, each with a short summary, editable fields and, where AI is
// available, a button that regenerates only that section. Every change marks its section as edited, which a
// later re-analysis keeps. Labels say where each fact came from: the website, the customer, or an AI inference.

const TONE_KEYS: Record<string, string> = {
  "Innovative & Visionary": "customer.text.158", "Authoritative & Executive": "customer.text.159", "Friendly & Conversational": "customer.text.160",
  "Educational & Practical": "customer.text.161", "Bold & Provocative": "customer.text.162", "Empathetic & Community-First": "customer.text.163",
};
const GOAL_KEYS: Record<string, string> = {
  "Brand awareness": "awareness", "Lead generation": "leads", Sales: "sales", "Community engagement": "community", "Website traffic": "traffic", "Customer education": "education",
};
const PLATFORM_NAMES: Record<string, string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", pinterest: "Pinterest", youtube: "YouTube", threads: "Threads" };
const MAX_GOALS = 3;

export const inputClass = "elevated-card mt-1 w-full rounded-xl px-3.5 py-2 text-sm font-normal placeholder:text-[var(--text-muted)] focus:border-violet-500 focus:outline-none";
const labelClass = "block text-xs font-bold text-[var(--text-secondary)]";

type Updater = (section: BrandSection, change: (profile: BrandIntelligence) => BrandIntelligence) => void;

export function SourceBadge({ source, empty }: { source: BrandSource; empty?: boolean }) {
  const { t } = useAppLanguage();
  if (empty) return <span className="rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">{t("brandIntel.source.unknown")}</span>;
  const style = { website: "bg-cyan-500/15 text-cyan-300", user: "bg-violet-500/15 text-violet-300", inferred: "bg-amber-500/15 text-amber-300" }[source];
  return <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${style}`}>{t(`brandIntel.source.${source}`)}</span>;
}

function FactField({ label, fact, onChange, multiline, placeholder }: { label: string; fact: BrandFact; onChange: (fact: BrandFact) => void; multiline?: boolean; placeholder?: string }) {
  const Field = multiline ? "textarea" : "input";
  return <label className={labelClass}>
    <span className="flex items-center gap-2">{label}<SourceBadge source={fact.source} empty={!fact.value} /></span>
    <Field value={fact.value} rows={multiline ? 3 : undefined} placeholder={placeholder} maxLength={multiline ? 1200 : 500}
      onChange={(event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ value: event.target.value, source: "user" })} className={inputClass} />
  </label>;
}

export function TagsInput({ label, values, onChange, max = 12, accent = "bg-violet-500/15 text-violet-300", placeholder }: {
  label: string; values: string[]; onChange: (values: string[]) => void; max?: number; accent?: string; placeholder?: string;
}) {
  const { t } = useAppLanguage();
  const [draft, setDraft] = useState("");
  const add = () => {
    const value = draft.trim().replace(/,$/, "");
    if (value && values.length < max && !values.some(item => item.toLowerCase() === value.toLowerCase())) onChange([...values, value]);
    setDraft("");
  };
  return <div>
    <p className={labelClass}>{label}</p>
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {values.map(item => <span key={item} className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${accent}`}>
        {item}
        <button type="button" aria-label={t("onboarding.remove", { item })} onClick={() => onChange(values.filter(value => value !== item))} className="opacity-70 hover:opacity-100"><X className="h-3 w-3" /></button>
      </span>)}
      {values.length < max && <input value={draft} onChange={event => setDraft(event.target.value)} aria-label={`${label}: ${t("brandIntel.addTag")}`}
        onKeyDown={event => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); add(); } }} onBlur={add}
        placeholder={placeholder ?? t("brandIntel.addTag")} maxLength={200} className="min-w-[9rem] flex-1 rounded-lg border border-dashed border-[var(--border-subtle)] bg-transparent px-2.5 py-1 text-xs focus:border-violet-500 focus:outline-none" />}
    </div>
  </div>;
}

function Section({ id, icon: Icon, title, summary, open, onToggle, onRegenerate, regenerating, error, edited, note, children }: {
  id: BrandSection | "objectives"; icon: typeof Building2; title: string; summary: string; open: boolean; onToggle: () => void;
  onRegenerate?: () => void; regenerating?: boolean; error?: string; edited?: boolean; note?: string; children: React.ReactNode;
}) {
  const { t } = useAppLanguage();
  return <section className="elevated-card rounded-2xl" data-brand-section={id}>
    <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-3.5 text-left">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300"><Icon className="h-4.5 w-4.5" aria-hidden="true" /></span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 text-sm font-extrabold">{title}{edited && <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-300">{t("brandIntel.edited")}</span>}</span>
        <span className="mt-0.5 block truncate text-xs text-[var(--text-secondary)]">{summary || t("brandIntel.emptySection")}</span>
      </span>
      <ChevronDown className={`h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
    </button>
    {open && <div className="space-y-4 border-t border-[var(--border-subtle)] px-4 pb-4 pt-4">
      {(onRegenerate || note) && <div className="flex flex-wrap items-center justify-between gap-2">
        {note ? <p className="text-xs text-amber-300">{note}</p> : <span />}
        {onRegenerate && <button type="button" onClick={onRegenerate} disabled={regenerating} data-regenerate={id}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-bold hover:bg-violet-500/10 disabled:opacity-50">
          {regenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}{t("brandIntel.regenerateSection")}
        </button>}
      </div>}
      {error && <p role="alert" className="rounded-xl border border-amber-500/30 p-3 text-xs text-amber-400">{error}</p>}
      {children}
    </div>}
  </section>;
}

function More({ children }: { children: React.ReactNode }) {
  const { t } = useAppLanguage();
  return <details className="rounded-xl border border-[var(--border-subtle)] px-3 py-2">
    <summary className="cursor-pointer text-xs font-bold text-[var(--text-secondary)]">{t("brandIntel.moreDetails")}</summary>
    <div className="mt-3 space-y-4">{children}</div>
  </details>;
}

function OfferingCard({ offering, onChange, onRemove }: { offering: BrandOffering; onChange: (offering: BrandOffering) => void; onRemove: () => void }) {
  const { t } = useAppLanguage();
  // Editing an offering makes it the customer's version, which later regenerations keep.
  const set = (patch: Partial<BrandOffering>) => onChange({ ...offering, ...patch, source: "user" });
  return <div className="rounded-xl border border-[var(--border-subtle)] p-3" data-offering={offering.id}>
    <div className="flex items-start gap-2">
      <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[1fr_10rem]">
        <input aria-label={t("brandIntel.offering.name")} value={offering.name} maxLength={120} onChange={event => set({ name: event.target.value })} className={`${inputClass} mt-0 font-bold`} />
        <select aria-label={t("brandIntel.offering.status")} value={offering.status} onChange={event => set({ status: event.target.value as BrandOffering["status"] })} className={`${inputClass} mt-0`}>
          {OFFERING_STATUSES.map(status => <option key={status} value={status}>{t(`brandIntel.status.${status}`)}</option>)}
        </select>
      </div>
      <button type="button" onClick={onRemove} aria-label={t("brandIntel.offering.remove", { name: offering.name })} className="mt-1.5 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-400"><Trash2 className="h-4 w-4" /></button>
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
      <SourceBadge source={offering.source} />
      {offering.category && <span>{offering.category}</span>}
      {offering.url && <a href={offering.url} target="_blank" rel="noreferrer" className="truncate text-cyan-400 hover:underline">{offering.url.replace(/^https?:\/\//, "")}</a>}
    </div>
    <label className={`${labelClass} mt-2`}>{t("brandIntel.offering.description")}
      <textarea rows={2} value={offering.description} maxLength={600} onChange={event => set({ description: event.target.value })} className={inputClass} />
    </label>
    <LogoPicker label={t("brandIntel.logo.product")} value={offering.logoMediaId} onChange={logoMediaId => set({ logoMediaId })} />
    <div className="mt-2"><More>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>{t("brandIntel.offering.category")}<input value={offering.category} maxLength={120} onChange={event => set({ category: event.target.value })} className={inputClass} /></label>
        <label className={labelClass}>{t("brandIntel.offering.url")}<input value={offering.url} maxLength={500} inputMode="url" onChange={event => set({ url: event.target.value })} className={inputClass} /></label>
      </div>
      <label className={labelClass}>{t("brandIntel.offering.audience")}<input value={offering.audience} maxLength={300} onChange={event => set({ audience: event.target.value })} className={inputClass} /></label>
      <label className={labelClass}>{t("brandIntel.offering.value")}<input value={offering.valueProposition} maxLength={400} onChange={event => set({ valueProposition: event.target.value })} className={inputClass} /></label>
      <TagsInput label={t("brandIntel.offering.benefits")} values={offering.benefits} max={6} onChange={benefits => set({ benefits })} />
    </More></div>
  </div>;
}

export function BrandIntelligenceEditor({ value, onChange, onRegenerate, regenerating, sectionErrors = {}, strategyNote }: {
  value: BrandIntelligence;
  onChange: (next: BrandIntelligence) => void;
  onRegenerate?: (section: BrandSection) => void;
  regenerating?: BrandSection | null;
  sectionErrors?: Partial<Record<BrandSection, string>>;
  strategyNote?: string;
}) {
  const { t, formatNumber } = useAppLanguage();
  const [open, setOpen] = useState<Set<string>>(() => new Set(["identity", "offerings"]));
  const toggle = (id: string) => setOpen(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const update: Updater = (section, change) => {
    const next = change(value);
    onChange({ ...next, edited: next.edited.includes(section) ? next.edited : [...next.edited, section] });
  };
  const { identity, offerings, audience, voice, strategy, evidence } = value;
  const regen = (section: BrandSection) => onRegenerate ? () => onRegenerate(section) : undefined;
  const sectionProps = (id: BrandSection) => ({ open: open.has(id), onToggle: () => toggle(id), onRegenerate: regen(id), regenerating: regenerating === id,
    error: sectionErrors[id], edited: value.edited.includes(id) });
  const setIdentity = (patch: Partial<typeof identity>) => update("identity", profile => ({ ...profile, identity: { ...profile.identity, ...patch } }));
  const setAudience = (patch: Partial<typeof audience>) => update("audience", profile => ({ ...profile, audience: { ...profile.audience, ...patch } }));
  const setVoice = (patch: Partial<typeof voice>) => update("voice", profile => ({ ...profile, voice: { ...profile.voice, ...patch } }));
  const setStrategy = (patch: Partial<typeof strategy>) => update("strategy", profile => ({ ...profile, strategy: { ...profile.strategy, ...patch } }));
  const setOfferings = (items: BrandOffering[]) => update("offerings", profile => ({ ...profile, offerings: items }));
  const factList = (items: BrandFact[]) => items.map(item => item.value);
  const asFacts = (values: string[], previous: BrandFact[]) => values.map(item => previous.find(fact => fact.value === item) ?? { value: item, source: "user" as const });
  const toneLabel = (tone: string) => TONE_KEYS[tone] ? t(TONE_KEYS[tone]) : tone;
  const goalLabel = (goal: string) => GOAL_KEYS[goal] ? t(`onboarding.goal.${GOAL_KEYS[goal]}`) : goal;
  const chip = (selected: boolean) => `rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${selected ? "bg-violet-600 text-white" : "border border-[var(--border-subtle)] hover:border-violet-500/40"}`;

  return <div className="space-y-3">
    {evidence.websiteRead && evidence.pages.length > 0 && <details className="rounded-2xl border border-cyan-500/20 bg-cyan-500/5 px-4 py-3 text-xs">
      <summary className="flex cursor-pointer items-center gap-2 font-bold text-cyan-300"><Globe className="h-4 w-4" aria-hidden="true" />{t("brandIntel.pagesRead", { count: formatNumber(evidence.pages.length) })}</summary>
      <ul className="mt-2 space-y-1">{evidence.pages.map(page => <li key={page.url} className="flex gap-2">
        <span className="w-20 shrink-0 text-[var(--text-muted)]">{t(`brandIntel.pageKind.${page.kind}`)}</span>
        <a href={page.url} target="_blank" rel="noreferrer" className="truncate text-cyan-400 hover:underline">{page.title || page.url}</a>
      </li>)}</ul>
      {evidence.socialLinks.length > 0 && <p className="mt-2 text-[var(--text-secondary)]">{t("brandIntel.socialFound")} {evidence.socialLinks.map(link => link.replace(/^https?:\/\/(www\.)?/, "")).join(" · ")}</p>}
    </details>}

    <Section id="identity" icon={Building2} title={t("brandIntel.section.identity")} summary={[identity.primaryIndustry.value, identity.businessModel.value].filter(Boolean).join(" · ")} {...sectionProps("identity")}>
      <FactField label={t("brandIntel.identity.summary")} fact={identity.summary} multiline onChange={summary => setIdentity({ summary })} />
      <LogoPicker label={t("brandIntel.logo.brand")} value={identity.logoMediaId} onChange={logoMediaId => setIdentity({ logoMediaId })} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FactField label={t("brandIntel.identity.primaryIndustry")} fact={identity.primaryIndustry} onChange={primaryIndustry => setIdentity({ primaryIndustry })} />
        <FactField label={t("brandIntel.identity.businessModel")} fact={identity.businessModel} onChange={businessModel => setIdentity({ businessModel })} />
      </div>
      <TagsInput label={t("brandIntel.identity.secondaryIndustries")} values={identity.secondaryIndustries} max={6} accent="bg-cyan-500/15 text-cyan-300" onChange={secondaryIndustries => setIdentity({ secondaryIndustries })} />
      <FactField label={t("brandIntel.identity.valueProposition")} fact={identity.valueProposition} multiline onChange={valueProposition => setIdentity({ valueProposition })} />
      <More>
        <FactField label={t("brandIntel.identity.positioning")} fact={identity.positioning} multiline onChange={positioning => setIdentity({ positioning })} />
        <TagsInput label={t("brandIntel.identity.differentiators")} values={factList(identity.differentiators)} max={6} onChange={values => setIdentity({ differentiators: asFacts(values, identity.differentiators) })} />
        <TagsInput label={t("brandIntel.identity.productCategories")} values={identity.productCategories} max={8} onChange={productCategories => setIdentity({ productCategories })} />
        <TagsInput label={t("brandIntel.identity.customerSegments")} values={identity.customerSegments} max={8} onChange={customerSegments => setIdentity({ customerSegments })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <FactField label={t("brandIntel.identity.mission")} fact={identity.mission} multiline onChange={mission => setIdentity({ mission })} />
          <FactField label={t("brandIntel.identity.vision")} fact={identity.vision} multiline onChange={vision => setIdentity({ vision })} />
        </div>
      </More>
    </Section>

    <Section id="offerings" icon={Package} title={t("brandIntel.section.offerings")} summary={offerings.length ? offerings.map(item => item.name).join(" · ") : ""} {...sectionProps("offerings")}>
      <p className="text-xs text-[var(--text-secondary)]">{t("brandIntel.offering.help")}</p>
      {offerings.map((item, index) => <OfferingCard key={item.id || index} offering={item}
        onChange={changed => setOfferings(offerings.map((current, position) => position === index ? changed : current))}
        onRemove={() => setOfferings(offerings.filter((_, position) => position !== index))} />)}
      {offerings.length < 12 && <button type="button" data-add-offering onClick={() => setOfferings([...offerings, { id: `user-${Date.now().toString(36)}`, name: t("brandIntel.offering.newName"),
        description: "", category: "", url: "", audience: "", valueProposition: "", benefits: [], status: "available", source: "user", sourceUrls: [] }])}
        className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-2 text-xs font-bold hover:border-violet-500">
        <Plus className="h-4 w-4" />{t("brandIntel.offering.add")}
      </button>}
    </Section>

    <Section id="audience" icon={Users} title={t("brandIntel.section.audience")} summary={audience.primary.value} {...sectionProps("audience")}>
      <FactField label={t("brandIntel.audience.primary")} fact={audience.primary} multiline onChange={primary => setAudience({ primary })} />
      <TagsInput label={t("brandIntel.audience.secondary")} values={audience.secondary} max={5} onChange={secondary => setAudience({ secondary })} />
      <TagsInput label={t("brandIntel.audience.painPoints")} values={audience.painPoints} max={8} accent="bg-rose-500/15 text-rose-300" onChange={painPoints => setAudience({ painPoints })} />
      <More>
        <TagsInput label={t("brandIntel.audience.needs")} values={audience.needs} max={8} onChange={needs => setAudience({ needs })} />
        <TagsInput label={t("brandIntel.audience.motivations")} values={audience.motivations} max={8} onChange={motivations => setAudience({ motivations })} />
        {audience.personas.map((persona, index) => <div key={index} className="rounded-xl border border-[var(--border-subtle)] p-3">
          <div className="flex items-center gap-2">
            <input aria-label={t("brandIntel.audience.personaName")} value={persona.name} maxLength={80} className={`${inputClass} mt-0 font-bold`}
              onChange={event => setAudience({ personas: audience.personas.map((item, position) => position === index ? { ...item, name: event.target.value } : item) })} />
            <button type="button" aria-label={t("onboarding.remove", { item: persona.name })} onClick={() => setAudience({ personas: audience.personas.filter((_, position) => position !== index) })}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:text-rose-400"><Trash2 className="h-4 w-4" /></button>
          </div>
          <textarea aria-label={t("brandIntel.audience.personaDescription")} rows={2} value={persona.description} maxLength={400} className={inputClass}
            onChange={event => setAudience({ personas: audience.personas.map((item, position) => position === index ? { ...item, description: event.target.value } : item) })} />
        </div>)}
        <TagsInput label={t("brandIntel.audience.markets")} values={factList(audience.markets)} max={8} onChange={values => setAudience({ markets: asFacts(values, audience.markets) })} />
        <TagsInput label={t("brandIntel.audience.languages")} values={audience.languages} max={6} onChange={languages => setAudience({ languages })} />
      </More>
    </Section>

    <Section id="voice" icon={MessageSquareQuote} title={t("brandIntel.section.voice")} summary={[toneLabel(voice.tone), ...voice.personality.slice(0, 3)].filter(Boolean).join(" · ")} {...sectionProps("voice")}>
      <fieldset>
        <legend className={labelClass}>{t("onboarding.profile.tone")}</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">{BRAND_TONES.map(tone => <button key={tone} type="button" aria-pressed={voice.tone === tone} onClick={() => setVoice({ tone })} className={chip(voice.tone === tone)}>{toneLabel(tone)}</button>)}</div>
      </fieldset>
      <TagsInput label={t("brandIntel.voice.personality")} values={voice.personality} max={6} onChange={personality => setVoice({ personality })} />
      <label className={labelClass}>{t("brandIntel.voice.writingStyle")}<textarea rows={2} value={voice.writingStyle} maxLength={500} onChange={event => setVoice({ writingStyle: event.target.value })} className={inputClass} /></label>
      <More>
        <TagsInput label={t("brandIntel.voice.preferredTerms")} values={voice.preferredTerms} onChange={preferredTerms => setVoice({ preferredTerms })} />
        <TagsInput label={t("brandIntel.voice.avoid")} values={voice.avoid} accent="bg-rose-500/15 text-rose-300" onChange={avoid => setVoice({ avoid })} />
        <TagsInput label={t("brandIntel.voice.guidelines")} values={voice.guidelines} max={8} onChange={guidelines => setVoice({ guidelines })} />
        <TagsInput label={t("brandIntel.voice.ctas")} values={voice.ctas} max={6} accent="bg-cyan-500/15 text-cyan-300" onChange={ctas => setVoice({ ctas })} />
      </More>
    </Section>

    <Section id="objectives" icon={Target} title={t("brandIntel.section.objectives")} summary={strategy.objectives.map(goalLabel).join(" · ")} open={open.has("objectives")} onToggle={() => toggle("objectives")} edited={false}>
      <fieldset>
        <legend className={labelClass}>{t("onboarding.profile.goals", { max: formatNumber(MAX_GOALS) })}</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">{MARKETING_GOALS.map(goal => {
          const selected = strategy.objectives.includes(goal);
          return <button key={goal} type="button" aria-pressed={selected} disabled={!selected && strategy.objectives.length >= MAX_GOALS} className={`${chip(selected)} disabled:opacity-40`}
            onClick={() => setStrategy({ objectives: selected ? strategy.objectives.filter(item => item !== goal) : [...strategy.objectives, goal] })}>{goalLabel(goal)}</button>;
        })}</div>
      </fieldset>
    </Section>

    <Section id="strategy" icon={Lightbulb} title={t("brandIntel.section.strategy")} summary={strategy.pillars.map(item => item.name).join(" · ")} note={strategyNote ?? t("brandIntel.strategy.suggestions")} {...sectionProps("strategy")}>
      <label className={labelClass}>{t("brandIntel.strategy.summary")}<textarea rows={3} value={strategy.summary} maxLength={1500} onChange={event => setStrategy({ summary: event.target.value })} className={inputClass} /></label>
      <div>
        <p className={labelClass}>{t("brandIntel.strategy.pillars")}</p>
        <div className="mt-1.5 space-y-2">{strategy.pillars.map((pillar, index) => <div key={index} className="flex items-start gap-2">
          <div className="grid min-w-0 flex-1 gap-1 sm:grid-cols-[12rem_1fr]">
            <input aria-label={t("brandIntel.strategy.pillarName")} value={pillar.name} maxLength={80} className={`${inputClass} mt-0 font-bold`}
              onChange={event => setStrategy({ pillars: strategy.pillars.map((item, position) => position === index ? { ...item, name: event.target.value } : item) })} />
            <input aria-label={t("brandIntel.strategy.pillarWhy")} value={pillar.why} maxLength={300} className={`${inputClass} mt-0`}
              onChange={event => setStrategy({ pillars: strategy.pillars.map((item, position) => position === index ? { ...item, why: event.target.value } : item) })} />
          </div>
          <button type="button" aria-label={t("onboarding.remove", { item: pillar.name })} onClick={() => setStrategy({ pillars: strategy.pillars.filter((_, position) => position !== index) })}
            className="mt-1 rounded-lg p-1.5 text-[var(--text-muted)] hover:text-rose-400"><Trash2 className="h-4 w-4" /></button>
        </div>)}
          {strategy.pillars.length < 6 && <button type="button" onClick={() => setStrategy({ pillars: [...strategy.pillars, { name: t("brandIntel.strategy.newPillar"), why: "" }] })}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-violet-300 hover:underline"><Plus className="h-3.5 w-3.5" />{t("brandIntel.strategy.addPillar")}</button>}
        </div>
      </div>
      <TagsInput label={t("onboarding.profile.hashtags")} values={strategy.hashtags} max={12} accent="bg-cyan-500/15 text-cyan-300" onChange={hashtags => setStrategy({ hashtags })} />
      {strategy.channels.length > 0 && <div>
        <p className={labelClass}>{t("brandIntel.strategy.channels")}</p>
        <ul className="mt-1.5 space-y-1.5 text-xs">{strategy.channels.map(channel => <li key={channel.platform} className="flex gap-2">
          <span className="w-20 shrink-0 font-bold">{PLATFORM_NAMES[channel.platform] ?? channel.platform}</span>
          <span className="text-[var(--text-secondary)]">{channel.why}</span>
          {(STRATEGY_PLATFORMS as readonly string[]).includes(channel.platform) && <span className="ml-auto shrink-0 text-[var(--text-muted)]">{strategy.formats.find(item => item.platform === channel.platform)?.formats.join(", ")}</span>}
        </li>)}</ul>
      </div>}
      {strategy.distribution.length > 0 && <div>
        <p className={labelClass}>{t("brandIntel.strategy.distribution")}</p>
        <ul className="mt-1.5 space-y-1 text-xs">{strategy.distribution.map((item, index) => <li key={index} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          <input type="number" min={0} max={14} aria-label={t("brandIntel.strategy.perWeek", { label: item.label })} value={item.perWeek} className="w-16 rounded-lg border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-right tabular-nums"
            onChange={event => setStrategy({ distribution: strategy.distribution.map((entry, position) => position === index ? { ...entry, perWeek: Math.max(0, Math.min(14, Number(event.target.value) || 0)) } : entry) })} />
          <span className="w-16 text-[var(--text-muted)]">{t("brandIntel.strategy.weekly")}</span>
        </li>)}</ul>
        {strategy.frequency && <p className="mt-1.5 text-xs text-[var(--text-secondary)]">{strategy.frequency}</p>}
      </div>}
      <More>
        <TagsInput label={t("brandIntel.strategy.topics")} values={strategy.topics} max={12} onChange={topics => setStrategy({ topics })} />
        {strategy.campaigns.length > 0 && <div>
          <p className={labelClass}>{t("brandIntel.strategy.campaigns")}</p>
          <ul className="mt-1.5 space-y-2 text-xs">{strategy.campaigns.map((campaign, index) => <li key={index} className="rounded-xl border border-[var(--border-subtle)] p-2.5">
            <p className="font-bold">{campaign.name}</p><p className="mt-0.5 text-[var(--text-secondary)]">{campaign.idea}</p>
          </li>)}</ul>
        </div>}
      </More>
    </Section>
  </div>;
}
