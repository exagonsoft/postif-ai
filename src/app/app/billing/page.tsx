import { translations } from "@/i18n/config";
import React from "react";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { aiConfigurations, aiUsageRecords } from "@/db/schema";
import { eq } from "@/db/filters";
import { getAuthContext } from "@/lib/auth";
import { BillingClient } from "@/components/BillingClient";
import { billingSubscriptions, billingIntents } from "@/db/billing-schema";
import { billingPendingStage } from "@/lib/billing-policy";
import { getWorkspaceEntitlements } from "@/lib/entitlements";
import { getCheckoutReadiness, getPaymentSettings } from "@/lib/payments/settings";
import { getPendingManualRequest } from "@/lib/payments/manual";
import { isManualLedger } from "@/lib/payments/ledger";
import { getCatalogPlans } from "@/lib/billing-catalog";
import { getServerI18n } from "@/i18n/server";
import { CreditPacks } from "@/components/CreditPacks";
import { CREDIT_PACKS, getPendingCreditPack, planCanBuyCredits } from "@/lib/credit-packs";
/** Billing API errors arrive as English text; map them back to keys so the client can translate them. */
function billingMessageKeys() {
  return Object.fromEntries(Object.entries(translations.en).filter(([key]) => key.startsWith("billing.")).map(([key, text]) => [text, key]));
}
export const dynamic = "force-dynamic";
export default async function BillingUsagePage({ searchParams }: { searchParams: Promise<{ paypal?: string | string[] }> }) {
    const { paypal } = await searchParams;
    const { t } = await getServerI18n();
    const ctx = await getAuthContext();
    if (!ctx || !ctx.workspace) {
        redirect("/login");
    }
    const [[aiCfg], usage, [subscription], entitlements, plans, settings, manualRequest, pendingPack] = await Promise.all([
        db.find(aiConfigurations, eq("workspaceId", ctx.workspace.id), {}),
        db.find(aiUsageRecords, eq("workspaceId", ctx.workspace.id), { limit: 15, sort: { createdAt: -1 } }),
        db.find(billingSubscriptions, { workspaceId: ctx.workspace.id }),
        getWorkspaceEntitlements(ctx.workspace.id),
        getCatalogPlans(),
        getPaymentSettings(),
        getPendingManualRequest(ctx.workspace.id),
        getPendingCreditPack(ctx.workspace.id),
    ]);
    const manualLedger = isManualLedger(subscription?.environment);
    const [pendingIntent] = subscription?.pendingIntentId ? await db.find(billingIntents, { id: subscription.pendingIntentId, workspaceId: ctx.workspace.id }) : [];
    const [currentIntent] = subscription?.paypalSubscriptionId && !manualLedger ? await db.find(billingIntents, { paypalSubscriptionId: subscription.paypalSubscriptionId, workspaceId: ctx.workspace.id }) : [];
    const pendingStage = billingPendingStage(pendingIntent, subscription?.paypalSubscriptionId ?? null);
    const refundPendingCents = currentIntent?.upgradeRefund?.state === "due" ? currentIntent.upgradeRefund.cents : null;
    const readiness = await getCheckoutReadiness(settings);
    const mode = ctx.workspace.aiBillingMode;
    return (<div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {t("billing.title")}
        </h1>
        <p className="mt-1 text-xs text-[var(--text-secondary)] sm:text-sm">
          {t("billing.subtitle")}
        </p>
      </div>

      <BillingClient plans={plans} currentPlanSlug={entitlements.plan.slug} currentPlanVersionId={entitlements.plan.catalogVersionId || null} billingCycle={ctx.workspace.billingCycle} aiBillingMode={mode} creditsBalance={ctx.workspace.aiCreditsBalance} creditsAllowance={entitlements.plan.includedMonthlyCredits} keyLast4={aiCfg?.keyLast4 || null} keyValidated={aiCfg?.keyValidated ?? false} preferredModel={aiCfg?.preferredModel || "gpt-4o-mini"}
        subscription={{ status: subscription?.status || "inactive", paidThrough: subscription?.paidThrough?.toISOString() || null, cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd || false, hasCustomer: Boolean(subscription?.paypalSubscriptionId) && !manualLedger, canChange: subscription?.status === "ACTIVE" && entitlements.paid && !manualLedger, pendingPlanSlug: subscription?.pendingPlanSlug || null, pendingInterval: subscription?.pendingInterval || null, pendingEffectiveAt: subscription?.pendingEffectiveAt?.toISOString() || null, pendingReplacement: Boolean(pendingIntent?.replacementPaymentKey), pendingPlanChange: Boolean(pendingIntent?.upgradeFrom || (pendingIntent?.expectedStart && pendingIntent.replacesSubscriptionId)),
          pendingStage, approvalUrl: pendingStage === "approval" ? pendingIntent?.approvalUrl || pendingIntent?.pendingRevision?.approvalUrl || null : null, refundPendingCents }}
        billingReady={readiness.ready} billingMissing={[...readiness.missing, ...readiness.invalid]}
        paymentProvider={settings.provider} manualLedger={manualLedger} paypalReturn={paypal === "returned" || paypal === "cancelled" ? paypal : null}
        manualRequest={manualRequest && { reference: manualRequest.reference, planName: manualRequest.planSnapshot.name, interval: manualRequest.interval, amount: manualRequest.amount, currency: manualRequest.currency, instructions: settings.manualInstructions }}
        isOwner={ctx.memberRole === "owner"} allowsConfigurableAiMode={entitlements.plan.allowsConfigurableAiMode} defaultAiMode={entitlements.plan.defaultAiMode} serverMessageKeys={billingMessageKeys()}
        usageRecords={usage.map((u) => ({
            id: u.id,
            operation: u.operation,
            model: u.model,
            billingMode: u.billingMode,
            creditsUsed: u.creditsUsed,
            tokensEstimate: u.tokensEstimate,
            executionSource: u.executionSource,
            createdAt: u.createdAt.toISOString(),
        }))}/>

      <CreditPacks packs={CREDIT_PACKS} canBuy={planCanBuyCredits(entitlements.plan, entitlements.paid)} isOwner={ctx.memberRole === "owner"}
        provider={settings.provider} billingReady={readiness.ready} creditsBalance={ctx.workspace.aiCreditsBalance} serverMessageKeys={billingMessageKeys()}
        pending={pendingPack && { reference: pendingPack.reference, credits: pendingPack.credits, amount: pendingPack.amount, currency: pendingPack.currency, instructions: settings.manualInstructions }}/>
    </div>);
}
