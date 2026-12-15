"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "./ToastProvider";
import type { PlanDefinition } from "@/lib/plans";
import { useAppLanguage } from "@/i18n/provider";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  KeyRound,
  Cpu,
  ShieldCheck,
  Check,
  Trash2,
  CreditCard,
} from "lucide-react";

/** The server quote shown before an upgrade or downgrade of a paid PayPal subscription. */
interface PlanQuote { kind: "upgrade" | "downgrade"; plan: Pick<PlanDefinition, "slug" | "catalogVersionId">; planName: string; currentPlanName: string; interval: "month" | "year"; chargeCents: number; refundCents?: number; netCents?: number; monthlyCredits: number; paidThrough: string }
interface ManualRequest { reference: string; planName: string; interval: string; amount: number; currency: string; instructions: string }

interface UsageRow {
  id: number;
  operation: string;
  model: string;
  billingMode: string;
  creditsUsed: number;
  tokensEstimate: number;
  executionSource: string;
  createdAt: string;
}

export function BillingClient({
  plans,
  currentPlanSlug,
  currentPlanVersionId,
  billingCycle,
  aiBillingMode,
  creditsBalance,
  creditsAllowance,
  keyLast4,
  keyValidated,
  preferredModel,
  usageRecords,
  subscription,
  billingReady,
  billingMissing,
  isOwner,
  allowsConfigurableAiMode,
  defaultAiMode,
  serverMessageKeys = {},
  paymentProvider = "paypal",
  manualLedger = false,
  manualRequest = null,
  paypalReturn = null,
}: {
  plans: PlanDefinition[];
  currentPlanSlug: string;
  currentPlanVersionId: number | null;
  billingCycle: string;
  aiBillingMode: string;
  creditsBalance: number;
  creditsAllowance: number;
  keyLast4: string | null;
  keyValidated: boolean;
  preferredModel: string;
  usageRecords: UsageRow[];
  subscription: { status: string; paidThrough: string | null; cancelAtPeriodEnd: boolean; hasCustomer: boolean; canChange: boolean; pendingPlanSlug: string | null; pendingInterval: string | null; pendingEffectiveAt: string | null; pendingReplacement?: boolean; pendingPlanChange?: boolean;
    /** approval: waits for the buyer in PayPal; confirming: approved, payment not verified yet; scheduled: starts later; revision: applies at renewal. */
    pendingStage?: "approval" | "confirming" | "scheduled" | "revision" | null; approvalUrl?: string | null; refundPendingCents?: number | null };
  billingReady: boolean;
  billingMissing: string[];
  isOwner: boolean;
  allowsConfigurableAiMode: boolean;
  defaultAiMode: "managed" | "byok";
  /** English billing API message -> translation key, built on the server (see billingMessageKeys). */
  serverMessageKeys?: Record<string, string>;
  /** The gateway new purchases go through; existing subscribers keep the one they paid with. */
  paymentProvider?: "paypal" | "manual" | "none";
  /** The workspace's current access was paid manually. */
  manualLedger?: boolean;
  manualRequest?: ManualRequest | null;
  /** Set when PayPal sent the buyer back here after an approval. */
  paypalReturn?: "returned" | "cancelled" | null;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { t, formatDate, formatNumber } = useAppLanguage();
  const message = (value: string | undefined) => {
    const key = value ? serverMessageKeys[value] : undefined;
    return key ? t(key) : value;
  };

  const [selectedMode, setMode] = useState<"managed" | "byok">(
    aiBillingMode === "byok" ? "byok" : "managed"
  );
  const mode = allowsConfigurableAiMode ? selectedMode : defaultAiMode;
  const [model, setModel] = useState(preferredModel || "gpt-4o-mini");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [cycle, setCycle] = useState<"monthly" | "annual">(
    billingCycle === "annual" ? "annual" : "monthly"
  );
  const [saving, setSaving] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [pendingReplacement, setPendingReplacement] = useState<Pick<PlanDefinition, "slug" | "catalogVersionId"> | null>(null);
  const [planQuote, setPlanQuote] = useState<PlanQuote | null>(null);
  const canWithdrawCheckout = currentPlanSlug === "free" && !!subscription.pendingPlanSlug && !subscription.pendingReplacement;
  const hasApprovedSubscription = subscription.hasCustomer && !["inactive", "APPROVAL_PENDING"].includes(subscription.status);
  const cancelledPaid = subscription.status === "CANCELLED" && subscription.hasCustomer && !!subscription.paidThrough && new Date(subscription.paidThrough) > new Date();
  const canReplacePaid = cancelledPaid;
  const [manualPayment, setManualPayment] = useState<ManualRequest | null>(manualRequest);
  const paidNow = !!subscription.paidThrough && new Date(subscription.paidThrough) > new Date();
  // Manual payments can always be requested once nothing else is paid, and a manual subscriber can pay ahead.
  const manualCheckout = paymentProvider === "manual" && (manualLedger || !paidNow);

  const handleSaveAIConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_ai_config",
          mode,
          preferredModel: model,
          apiKey: apiKeyInput,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(t("billing.configError"), data.error || t("billing.keyInvalid"), "error");
        return;
      }
      toast(t("billing.providerUpdated"), message(data.message));
      setApiKeyInput("");
      router.refresh();
    } catch {
      toast(t("billing.configError"), t("billing.serverUnavailable"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleRevokeKey = async () => {
    try {
    const res = await fetch("/api/billing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "revoke_byok" }),
    });
    if (res.ok) {
      toast(t("billing.keyRevoked"), t("billing.keyRemoved"));
      router.refresh();
    } else {
      const data = await res.json();
      toast(t("billing.revokeFailed"), data.error || t("billing.retry"), "error");
    }
    } catch { toast(t("billing.revokeFailed"), t("billing.serverUnavailable"), "error"); }
  };

  const handlePlanSwitch = async (plan: Pick<PlanDefinition, "slug" | "catalogVersionId">) => {
    const replacePaid = plan.slug !== "free" && canReplacePaid;
    const isLocalChange = plan.slug === "free" || (subscription.canChange && paymentProvider === "paypal");
    setRedirecting(true);
    try {
    const res = await fetch(isLocalChange ? "/api/billing" : "/api/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(isLocalChange ? { action: "change_plan" } : {}),
        planSlug: plan.slug,
        catalogVersionId: plan.catalogVersionId,
        billingCycle: cycle,
        ...(replacePaid ? { replacePaid: true } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast(t("billing.switchBlocked"), data.error || t("billing.ownerRequired"), "error");
      return;
    }
    if (data.manual && typeof data.manual.reference === "string") {
      setManualPayment(data.manual);
      toast(t("billing.manualRequested"), t("billing.manualRequestedHelp", { reference: data.manual.reference }));
      router.refresh();
    } else if (typeof data.url === "string") {
      window.location.assign(data.url);
    } else if (isLocalChange) {
      if (plan.slug === "free") setManualPayment(null);
      toast(t("billing.changeSaved"), message(data.message));
      router.refresh();
    } else {
      if (typeof data.url !== "string") throw new Error("Missing redirect URL");
      window.location.assign(data.url);
    }
    } catch {
      toast(t("billing.unavailable"), t("billing.paypalOpenError"), "error");
    } finally { setRedirecting(false); }
  };
  /** A paid PayPal subscriber moving to another plan sees what it costs before PayPal opens. */
  const requestPlanSwitch = async (plan: Pick<PlanDefinition, "slug" | "catalogVersionId">) => {
    if (plan.slug === "free" || !subscription.canChange || paymentProvider !== "paypal") return handlePlanSwitch(plan);
    setRedirecting(true);
    try {
      const res = await fetch("/api/billing", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "quote_change", planSlug: plan.slug, catalogVersionId: plan.catalogVersionId, billingCycle: cycle }) });
      const data = await res.json();
      if (!res.ok) { toast(t("billing.switchBlocked"), message(data.error) || t("billing.retry"), "error"); return; }
      if (data.kind === "upgrade" || data.kind === "downgrade") { setPlanQuote({ ...data, plan }); return; }
    } catch { toast(t("billing.unavailable"), t("billing.serverUnavailable"), "error"); return; }
    finally { setRedirecting(false); }
    await handlePlanSwitch(plan);
  };
  const withdrawPlanChange = async () => {
    setRedirecting(true);
    try {
      const res = await fetch("/api/billing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "withdraw_change" }) });
      const data = await res.json();
      if (!res.ok) { toast(t("billing.switchBlocked"), message(data.error) || t("billing.retry"), "error"); return; }
      toast(t("billing.changeSaved"), message(data.message));
      router.refresh();
    } catch { toast(t("billing.unavailable"), t("billing.serverUnavailable"), "error"); }
    finally { setRedirecting(false); }
  };
  const money = (cents: number) => formatNumber(cents / 100, { style: "currency", currency: "USD" });
  const quoteText = (quote: PlanQuote) => {
    const cycleName = t(quote.interval === "year" ? "common.annual" : "common.monthly");
    return quote.kind === "upgrade"
      ? t("billing.upgradeQuote", { plan: quote.planName, current: quote.currentPlanName, charge: money(quote.chargeCents), cycle: cycleName,
        refund: money(quote.refundCents ?? 0), net: money(quote.netCents ?? quote.chargeCents), credits: formatNumber(quote.monthlyCredits) })
      : t("billing.downgradeQuote", { plan: quote.planName, current: quote.currentPlanName, charge: money(quote.chargeCents), cycle: cycleName,
        date: formatDate(quote.paidThrough) });
  };
  const openPortal = async () => {
    setRedirecting(true);
    try {
      const response = await fetch("/api/billing/portal", { method: "POST" });
      const data = await response.json();
      if (!response.ok || typeof data.url !== "string") { toast(t("billing.unavailable"), data.error || t("billing.paypalOpenFailed"), "error"); return; }
      window.location.assign(data.url);
    } catch { toast(t("billing.unavailable"), t("billing.paypalUnreachable"), "error"); }
    finally { setRedirecting(false); }
  };
  const stage = subscription.pendingStage ?? null;
  // Plan buttons wait until PayPal settles the change already in progress.
  const changeInProgress = stage === "approval" || stage === "confirming" || stage === "scheduled";
  const [confirming, setConfirming] = useState(paypalReturn === "returned");
  const polls = useRef(0);
  const [pollTick, setPollTick] = useState(0);
  const reconcileQuietly = useCallback(async () => {
    try {
      const response = await fetch("/api/billing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "refresh_subscription" }) });
      if (response.ok) router.refresh();
    } catch { /* the next check retries */ }
  }, [router]);
  useEffect(() => {
    if (!paypalReturn) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (paypalReturn === "cancelled") { toast(t("billing.paypalCancelledTitle"), t("billing.paypalCancelled")); return; }
    void reconcileQuietly().finally(() => setConfirming(false));
    // Runs once for the PayPal return this page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paypalReturn]);
  useEffect(() => {
    if (stage !== "confirming" || polls.current >= 12) return;
    // Checks PayPal every 5 s for a minute; the plan switches as soon as the payment is verified.
    const timer = window.setTimeout(() => { polls.current += 1; void reconcileQuietly().finally(() => setPollTick(tick => tick + 1)); }, 5000);
    return () => window.clearTimeout(timer);
  }, [stage, reconcileQuietly, pollTick]);
  const refreshSubscription = async () => {
    setRedirecting(true);
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const response = await fetch("/api/billing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "refresh_subscription" }) });
        const data = await response.json();
        if (response.status === 409 && data.code === "BILLING_BUSY" && attempt < 3) {
          await new Promise(resolve => window.setTimeout(resolve, 2000));
          continue;
        }
        if (!response.ok) { toast(t("billing.reconciliationPending"), data.error || t("billing.retry"), "error"); return; }
        toast(t("billing.statusRefreshed"), message(data.message));
        router.refresh();
        return;
      }
    } catch { toast(t("billing.paypalUnavailable"), t("billing.refreshError"), "error"); }
    finally { setRedirecting(false); }
  };

  return (
    <div className="space-y-8">
      <ConfirmDialog open={pendingReplacement !== null} title={t("dialog.replacePlanTitle")} description={t("billing.confirmReplacement")}
        confirmLabel={t("dialog.continue")} cancelLabel={t("dialog.cancel")}
        onCancel={() => setPendingReplacement(null)} onConfirm={() => {
          if (!pendingReplacement) return;
          const plan = pendingReplacement;
          setPendingReplacement(null);
          void handlePlanSwitch(plan);
        }} />
      <ConfirmDialog open={planQuote !== null} title={planQuote ? t(planQuote.kind === "upgrade" ? "billing.upgradeTitle" : "billing.downgradeTitle", { plan: planQuote.planName }) : ""}
        description={planQuote ? quoteText(planQuote) : ""} confirmLabel={t("dialog.continue")} cancelLabel={t("dialog.cancel")}
        onCancel={() => setPlanQuote(null)} onConfirm={() => {
          if (!planQuote) return;
          const { plan } = planQuote;
          setPlanQuote(null);
          void handlePlanSwitch(plan);
        }} />
      <div className="surface-card rounded-3xl p-6 text-sm">
        <p>{t("billing.currentAccess")} <strong>{currentPlanSlug === "free" ? t("billing.free") : currentPlanSlug.replaceAll("_", " ")}</strong>{currentPlanSlug === "free" && t("billing.freeActive")}</p>
        <p>{t(manualLedger ? "billing.manualStatus" : "billing.paypalStatus")} <strong>{subscription.status}</strong></p>
        <p>{subscription.paidThrough ? t("billing.paidThrough", { date: formatDate(subscription.paidThrough) }) : t("billing.noPaidPeriod")} {subscription.cancelAtPeriodEnd ? t("billing.cancellationScheduled") : ""}</p>
        {subscription.pendingPlanSlug && <div className="mt-3 rounded-xl border border-cyan-400/30 bg-cyan-400/5 p-4">
          {stage && stage !== "revision" && <p data-pending-stage={stage} className="mb-1 flex items-center gap-2 font-bold text-amber-300">
            {stage !== "scheduled" && <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-amber-300" aria-hidden />}
            {t(stage === "approval" ? "billing.stageApproval" : stage === "confirming" ? "billing.stageConfirming" : "billing.stageScheduled",
              { plan: subscription.pendingPlanSlug.replaceAll("_", " "), date: subscription.pendingEffectiveAt ? formatDate(subscription.pendingEffectiveAt) : "" })}</p>}
          <p className="text-cyan-300">{subscription.canChange ? t("billing.pendingChange") : t("billing.pendingCheckout")}: {subscription.pendingPlanSlug.replaceAll("_", " ")} {subscription.pendingInterval === "year" ? t("common.annual") : subscription.pendingInterval === "month" ? t("common.monthly") : ""}{subscription.pendingEffectiveAt ? t("billing.from", { date: formatDate(subscription.pendingEffectiveAt) }) : ""}.</p>
          {stage === "approval" && subscription.approvalUrl && <a href={subscription.approvalUrl} data-continue-paypal
            className="mr-2 mt-3 inline-block rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white">{t("billing.continuePayPal")}</a>}
          {stage === "confirming" ? <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("billing.stageConfirmingHelp")}</p> :
            stage === "scheduled" ? <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("billing.stageScheduledHelp")}</p> :
          canWithdrawCheckout ? <>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("billing.pendingExplanation")}</p>
            <button type="button" disabled={!isOwner || redirecting} onClick={() => handlePlanSwitch({ slug: "free" })} className="mt-3 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold disabled:opacity-50">{t("billing.withdraw")}</button>
          </> : subscription.pendingPlanChange ? <>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">{t(stage === "approval" ? "billing.stageApprovalHelp" : "billing.pendingPlanChange")}</p>
            <button type="button" data-withdraw-change disabled={!isOwner || redirecting} onClick={withdrawPlanChange} className="mt-3 rounded-xl border px-4 py-2 text-xs font-bold disabled:opacity-50">{t("billing.withdrawChange")}</button>
          </> : <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("billing.verifiedTerms")}</p>}
        </div>}
        {confirming && <p role="status" data-paypal-confirming className="mt-3 flex items-center gap-2 font-bold text-amber-300">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-amber-300" aria-hidden />{t("billing.confirmingReturn")}</p>}
        {subscription.refundPendingCents ? <p data-refund-pending className="mt-3 text-xs text-cyan-300">{t("billing.refundInProgress", { amount: money(subscription.refundPendingCents) })}</p> : null}
        <p className="mt-2 text-xs text-[var(--text-secondary)]">{t("billing.paymentPolicy")}</p>
        <p className="mt-2 text-xs text-[var(--text-secondary)]">{t("billing.refundPolicy")}</p>
        {hasApprovedSubscription && <p className="mt-2 text-xs text-[var(--text-secondary)]">{t("billing.revisionPolicy")}</p>}
        {!billingReady && <p className="mt-2 text-amber-400">{t("billing.billingUnavailable")} {billingMissing.length ? t("billing.configurationRequired", { fields: billingMissing.join(", ") }) : t("billing.disabled")}</p>}
        {subscription.status === "ACTIVE" && hasApprovedSubscription && <button type="button" disabled={!isOwner || redirecting} onClick={openPortal} className="mt-3 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold disabled:opacity-50">{t("billing.managePayments")}</button>}
        {subscription.pendingPlanSlug && stage !== "scheduled" && <button type="button" disabled={!isOwner || redirecting || confirming} onClick={refreshSubscription} className="ml-2 mt-3 rounded-xl border px-4 py-2 text-xs font-bold disabled:opacity-50">{t("billing.refresh")}</button>}
        {!isOwner && <p className="mt-2 text-xs">{t("billing.onlyOwner")}</p>}
      </div>
      {manualPayment && <section aria-label={t("billing.manualTitle")} className="surface-card rounded-3xl border border-cyan-400/30 p-6 text-sm">
        <h2 className="text-lg font-extrabold">{t("billing.manualTitle")}</h2>
        <p className="mt-2">{t("billing.manualSummary", { plan: manualPayment.planName, cycle: t(manualPayment.interval === "year" ? "common.annual" : "common.monthly"),
          amount: formatNumber(manualPayment.amount / 100, { style: "currency", currency: manualPayment.currency }) })}</p>
        <p className="mt-2">{t("billing.manualReference")} <strong className="font-mono text-cyan-400">{manualPayment.reference}</strong></p>
        <p className="mt-4 whitespace-pre-wrap rounded-xl bg-[var(--bg-elevated)] p-4 text-[var(--text-secondary)]">{manualPayment.instructions}</p>
        <p className="mt-3 text-xs text-[var(--text-secondary)]">{t("billing.manualActivation")}</p>
        <button type="button" disabled={!isOwner || redirecting} onClick={() => handlePlanSwitch({ slug: "free" })} className="mt-3 rounded-xl border px-4 py-2 text-xs font-bold disabled:opacity-50">{t("billing.manualWithdraw")}</button>
      </section>}
      {/* Dimension 1: AI Consumption Model (BYOK vs Managed AI) */}
      <div className="surface-card rounded-3xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold">{t("billing.providerTitle")}</h2>
            <p className="text-xs text-[var(--text-secondary)]">{t("billing.providerDescription")}</p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-bold text-emerald-400">
            <ShieldCheck className="h-4 w-4" />{t("billing.noSecrets")}</span>
        </div>

        <form onSubmit={handleSaveAIConfig} className="mt-6 space-y-5">
          <div className="grid gap-4 md:grid-cols-2">
            <button
              type="button"
              disabled={!allowsConfigurableAiMode && defaultAiMode !== "managed"}
              onClick={() => setMode("managed")}
              className={`rounded-2xl p-5 text-left transition-all ${
                mode === "managed"
                  ? "border-2 border-cyan-400 bg-cyan-500/10"
                  : "elevated-card"
              }`}
            >
              <div className="flex items-center justify-between">
                <Cpu className="h-6 w-6 text-cyan-400" />
                <span className="text-xs font-extrabold text-cyan-300">
                  {formatNumber(creditsBalance)} / {formatNumber(creditsAllowance)} {t("billing.credits")}</span>
              </div>
              <div className="mt-3 text-base font-extrabold">{t("billing.managedTitle")}</div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("billing.managedDescription")}</p>
            </button>

            <button
              type="button"
              disabled={!allowsConfigurableAiMode && defaultAiMode !== "byok"}
              onClick={() => setMode("byok")}
              className={`rounded-2xl p-5 text-left transition-all ${
                mode === "byok"
                  ? "border-2 border-violet-500 bg-violet-500/10"
                  : "elevated-card"
              }`}
            >
              <div className="flex items-center justify-between">
                <KeyRound className="h-6 w-6 text-violet-400" />
                {keyValidated && keyLast4 && (
                  <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                    {t("billing.vaultKey")} ••••{keyLast4}
                  </span>
                )}
              </div>
              <div className="mt-3 text-base font-extrabold">{t("billing.byokTitle")}</div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">{t("billing.byokDescription")}</p>
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-bold uppercase text-[var(--text-muted)]">{t("billing.preferredModel")}</label>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="elevated-card mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-xs font-bold"
              >
                <option value="gpt-4o-mini">{t("billing.modelMini")}</option>
                <option value="gpt-4o">{t("billing.modelFlagship")}</option>
                <option value="o3-mini">{t("billing.modelStrategy")}</option>
              </select>
            </div>

            {mode === "byok" && (
              <div>
                <label className="block text-[11px] font-bold uppercase text-[var(--text-muted)]">
                  {keyLast4
                    ? t("billing.replaceKey", { last4: keyLast4 })
                    : t("billing.enterKey")}
                </label>
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="sk-proj-..."
                  className="elevated-card mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-xs"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-gradient-to-r from-violet-600 to-cyan-500 px-5 py-2.5 text-xs font-extrabold text-white shadow-lg"
              >{t("billing.saveConfig")}</button>

              {mode === "managed" && <span className="self-center text-xs text-[var(--text-muted)]">{t("billing.topupsHint")}</span>}
            </div>

            {keyLast4 && (
              <button
                type="button"
                onClick={handleRevokeKey}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-rose-400 hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />{t("billing.revokeKey")}</button>
            )}
          </div>
        </form>
      </div>

      {/* Dimension 2: Platform Subscription Tiers */}
      <div className="surface-card rounded-3xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-violet-400" />
            <div>
              <h2 className="text-lg font-extrabold">{t("billing.planTitle")}</h2>
              <p className="text-xs text-[var(--text-secondary)]">{t("billing.planDescription")}</p>
            </div>
          </div>

          <div className="flex gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-1">
            <button
              type="button"
              onClick={() => setCycle("monthly")}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                cycle === "monthly" ? "bg-violet-600 text-white" : "text-[var(--text-secondary)]"
              }`}
            >{t("billing.monthly")}</button>
            <button
              type="button"
              onClick={() => setCycle("annual")}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                cycle === "annual" ? "bg-violet-600 text-white" : "text-[var(--text-secondary)]"
              }`}
            >{t("billing.annual")}</button>
          </div>
        </div>

        {changeInProgress && <p role="status" data-plan-change-locked className="mt-4 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-xs text-amber-300">
          {t(stage === "scheduled" ? "billing.lockedScheduled" : "billing.lockedPending")}</p>}
        <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {plans.map((plan) => {
            const isCurrent = plan.slug === currentPlanSlug && (plan.slug === "free" || cycle === billingCycle) && (!currentPlanVersionId || currentPlanVersionId === plan.catalogVersionId);
            const canWithdrawFromCard = plan.slug === "free" && canWithdrawCheckout;
            const price = cycle === "annual" ? plan.annualMonthlyPrice : plan.monthlyPrice;
            return (
              <div
                key={plan.slug}
                className={`rounded-2xl p-5 ${
                  isCurrent
                    ? "border-2 border-cyan-400 bg-cyan-500/10"
                    : "elevated-card"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-base font-extrabold">{plan.name}</span>
                  <span className="text-lg font-extrabold text-cyan-400">{t("billing.price", { amount: formatNumber(price, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</span>
                </div>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">{plan.tagline}</p>
                {cycle === "annual" && plan.slug !== "free" && <p className="mt-1 text-xs">{t("billing.annualPrice", { amount: formatNumber(plan.annualMonthlyPrice * 12, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</p>}
                <ul className="mt-4 space-y-1.5 text-xs text-[var(--text-secondary)]">
                  {plan.features.slice(0, 4).map((f) => (
                    <li key={f} className="flex items-center gap-1.5">
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  disabled={(isCurrent && !canWithdrawFromCard && !canReplacePaid && !(manualCheckout && plan.slug !== "free")) || !isOwner || redirecting || confirming || (changeInProgress && !canWithdrawFromCard) || (plan.slug !== "free" && (!billingReady || !plan.purchasable || (paidNow && !manualCheckout && !subscription.canChange && !canReplacePaid)))}
                  onClick={() => plan.slug !== "free" && canReplacePaid ? setPendingReplacement(plan) : void requestPlanSwitch(plan)}
                  className={`mt-5 w-full rounded-xl py-2 text-xs font-bold ${
                    isCurrent
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-violet-600 text-white hover:bg-violet-500"
                  }`}
                >
                  {canWithdrawFromCard ? t("billing.withdraw") : manualCheckout && plan.slug !== "free" && plan.purchasable ? t(isCurrent ? "billing.manualRenew" : "billing.manualRequest", { name: plan.name }) : isCurrent && !canReplacePaid ? t("billing.currentPlan") : plan.slug === "free" ? t("billing.stopRenewals") : !plan.purchasable ? t("billing.notPublished") : subscription.canChange ? t("billing.changePlan", { name: plan.name, cycle: t(cycle === "annual" ? "common.annual" : "common.monthly") }) : t("billing.checkoutPlan", { name: plan.name })}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* AI Usage Ledger */}
      <div className="surface-card rounded-3xl p-6">
        <h3 className="text-base font-extrabold">{t("billing.ledger")}</h3>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[11px] uppercase text-[var(--text-muted)]">
                <th className="py-2.5 pr-4">{t("billing.operation")}</th>
                <th className="py-2.5 pr-4">{t("billing.model")}</th>
                <th className="py-2.5 pr-4">{t("billing.mode")}</th>
                <th className="py-2.5 pr-4">{t("billing.charged")}</th>
                <th className="py-2.5 pr-4">{t("billing.tokens")}</th>
                <th className="py-2.5">{t("billing.source")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {usageRecords.map((u) => (
                <tr key={u.id}>
                  <td className="py-2.5 pr-4 font-semibold">{u.operation}</td>
                  <td className="py-2.5 pr-4 font-mono text-cyan-400">{u.model}</td>
                  <td className="py-2.5 pr-4 uppercase">{u.billingMode === "managed" ? t("billing.managed") : u.billingMode}</td>
                  <td className="py-2.5 pr-4 font-bold">{formatNumber(u.creditsUsed)}</td>
                  <td className="py-2.5 pr-4">{formatNumber(u.tokensEstimate)}</td>
                  <td className="py-2.5 text-[var(--text-muted)]">{u.executionSource}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
