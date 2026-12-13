"use client";

import React, { useState } from "react";
import { useAppLanguage } from "@/i18n/provider";
import type { PaymentGatewayAdmin as Gateway } from "@/lib/payments/settings";
import type { ManualPaymentsOverview } from "@/lib/payments/manual";
import type { CreditPacksOverview } from "@/lib/credit-packs";

type Snapshot = { gateway: Gateway; manual: ManualPaymentsOverview; packs: CreditPacksOverview };
type Provider = Gateway["provider"];
const providers: Provider[] = ["paypal", "manual", "none"];
const field = "elevated-card w-full rounded-xl px-3 py-2 text-sm";
const primary = "rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const secondary = "rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold disabled:opacity-50";

export function PaymentGatewayAdmin({ initial, plans }: { initial: Snapshot; plans: Array<{ slug: string; name: string }> }) {
  const { t, formatDate, formatNumber } = useAppLanguage();
  const [snapshot, setSnapshot] = useState(initial);
  const [provider, setProvider] = useState<Provider>(initial.gateway.provider);
  const [instructions, setInstructions] = useState(initial.gateway.manualInstructions);
  const [references, setReferences] = useState<Record<number, string>>({});
  const [voidReasons, setVoidReasons] = useState<Record<string, string>>({});
  const [direct, setDirect] = useState({ workspaceId: "", planSlug: plans[0]?.slug ?? "", interval: "month", externalReference: "" });
  const [payPal, setPayPal] = useState({ clientId: "", secret: "", webhookId: "" });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const { gateway, manual, packs } = snapshot;
  const [packReferences, setPackReferences] = useState<Record<number, string>>({});
  const pending = manual.requests.length + packs.requests.length;
  type Tab = "requests" | "history" | "record" | "settings";
  // Open on what needs doing: pending requests first, otherwise the gateway settings.
  const [tab, setTab] = useState<Tab>(pending ? "requests" : "settings");
  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: "requests", label: t("admin.payments.tabRequests"), count: pending },
    { key: "history", label: t("admin.payments.tabHistory") },
    { key: "record", label: t("admin.payments.tabRecord") },
    { key: "settings", label: t("admin.payments.tabSettings") },
  ];
  const money = (cents: number, currency: string) => formatNumber(cents / 100, { style: "currency", currency });
  const cycle = (interval: string) => t(interval === "year" ? "common.annual" : "common.monthly");

  async function send(action: string, input: unknown, success: string) {
    setBusy(true); setFeedback(null);
    try {
      const response = await fetch("/api/admin/payments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, input }) });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : t("admin.payments.failed"));
      setSnapshot(data);
      setFeedback({ ok: true, text: success });
      return true;
    } catch (error) {
      setFeedback({ ok: false, text: error instanceof Error ? error.message : t("admin.payments.failed") });
      return false;
    } finally { setBusy(false); }
  }

  return <div className="space-y-6">
    {feedback && <p role={feedback.ok ? "status" : "alert"} className={feedback.ok ? "text-emerald-400" : "text-rose-400"}>{feedback.text}</p>}
    <div role="tablist" aria-label={t("admin.payments.tabs")} className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-3">
      {tabs.map(item => <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} onClick={() => setTab(item.key)}
        className={`rounded-xl px-4 py-2 text-sm font-semibold ${tab === item.key ? "bg-violet-600 text-white" : "text-[var(--text-secondary)] hover:bg-violet-500/10"}`}>
        {item.label}{!!item.count && <span className="ml-2 rounded-full bg-amber-500/25 px-2 py-0.5 text-[10px] font-bold text-amber-300">{item.count}</span>}
      </button>)}
    </div>
    {tab === "requests" && <>
    <section className="surface-card space-y-4 rounded-3xl p-6">
      <h2 className="text-xl font-bold">{t("admin.payments.requestsTitle", { count: formatNumber(manual.requests.length) })}</h2>
      <p className="text-sm text-[var(--text-secondary)]">{t("admin.payments.requestsHelp")}</p>
      {!manual.requests.length && <p className="text-sm text-[var(--text-muted)]">{t("admin.payments.noRequests")}</p>}
      {manual.requests.map(request => <article key={request.id} className="elevated-card space-y-2 rounded-2xl p-4 text-sm">
        <p><strong>{request.workspaceName}</strong> · {request.planName} · {cycle(request.interval)} · <strong>{money(request.amount, request.currency)}</strong></p>
        <p className="text-xs text-[var(--text-secondary)]">{t("admin.payments.requestMeta", { reference: request.reference, who: request.requestedBy, date: formatDate(request.createdAt) })}</p>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label={t("admin.payments.externalReference")} placeholder={t("admin.payments.externalReference")} maxLength={120} className={`${field} max-w-xs`}
            value={references[request.id] ?? ""} onChange={event => setReferences(previous => ({ ...previous, [request.id]: event.target.value }))} />
          <button type="button" className={primary} disabled={busy || !(references[request.id] ?? "").trim()}
            onClick={() => void send("record_payment", { requestId: request.id, externalReference: references[request.id] }, t("admin.payments.recorded", { workspace: request.workspaceName }))}>{t("admin.payments.record")}</button>
        </div>
      </article>)}
    </section>

    <section className="surface-card space-y-4 rounded-3xl p-6">
      <h2 className="text-xl font-bold">{t("admin.payments.packsTitle", { count: formatNumber(packs.requests.length) })}</h2>
      <p className="text-sm text-[var(--text-secondary)]">{t("admin.payments.packsHelp")}</p>
      {!packs.requests.length && <p className="text-sm text-[var(--text-muted)]">{t("admin.payments.noRequests")}</p>}
      {packs.requests.map(request => <article key={request.id} className="elevated-card space-y-2 rounded-2xl p-4 text-sm">
        <p><strong>{request.workspaceName}</strong> · {t("billing.packCredits", { credits: formatNumber(request.credits) })} · <strong>{money(request.amount, request.currency)}</strong></p>
        <p className="text-xs text-[var(--text-secondary)]">{t("admin.payments.requestMeta", { reference: request.reference, who: request.requestedBy, date: formatDate(request.createdAt) })}</p>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label={t("admin.payments.externalReference")} placeholder={t("admin.payments.externalReference")} maxLength={120} className={`${field} max-w-xs`}
            value={packReferences[request.id] ?? ""} onChange={event => setPackReferences(previous => ({ ...previous, [request.id]: event.target.value }))} />
          <button type="button" className={primary} disabled={busy || !(packReferences[request.id] ?? "").trim()}
            onClick={() => void send("record_pack_payment", { orderId: request.id, externalReference: packReferences[request.id] }, t("admin.payments.recorded", { workspace: request.workspaceName }))}>{t("admin.payments.record")}</button>
        </div>
      </article>)}
    </section>
    </>}
    {tab === "history" && <>
    <section className="surface-card space-y-4 rounded-3xl p-6">
      <h2 className="text-xl font-bold">{t("admin.payments.historyTitle")}</h2>
      {!manual.payments.length && <p className="text-sm text-[var(--text-muted)]">{t("admin.payments.noPayments")}</p>}
      {manual.payments.map(payment => <article key={payment.paymentKey} className={`elevated-card space-y-2 rounded-2xl p-4 text-sm ${payment.voided ? "opacity-60" : ""}`}>
        <p><strong>{payment.workspaceName}</strong> · {payment.planName} · {cycle(payment.interval)} · <strong>{money(payment.amount, payment.currency)}</strong>{payment.voided && ` · ${t("admin.payments.voided")}`}</p>
        <p className="text-xs text-[var(--text-secondary)]">{t("admin.payments.paymentMeta", { reference: payment.reference, start: formatDate(payment.periodStart), end: formatDate(payment.periodEnd), date: formatDate(payment.recordedAt) })}</p>
        {!payment.voided && <div className="flex flex-wrap items-center gap-2">
          <input aria-label={t("admin.payments.voidReason")} placeholder={t("admin.payments.voidReason")} maxLength={200} className={`${field} max-w-xs`}
            value={voidReasons[payment.paymentKey] ?? ""} onChange={event => setVoidReasons(previous => ({ ...previous, [payment.paymentKey]: event.target.value }))} />
          <button type="button" className={secondary} disabled={busy || !(voidReasons[payment.paymentKey] ?? "").trim()}
            onClick={() => void send("void_payment", { paymentKey: payment.paymentKey, reason: voidReasons[payment.paymentKey] }, t("admin.payments.voidedDone"))}>{t("admin.payments.void")}</button>
        </div>}
      </article>)}
    </section>

    <section className="surface-card space-y-4 rounded-3xl p-6">
      <h2 className="text-xl font-bold">{t("admin.payments.packsHistory")}</h2>
      {!packs.payments.length && <p className="text-sm text-[var(--text-muted)]">{t("admin.payments.noPayments")}</p>}
      {packs.payments.map(payment => <article key={payment.id} className={`elevated-card space-y-2 rounded-2xl p-4 text-sm ${payment.reversed ? "opacity-60" : ""}`}>
        <p><strong>{payment.workspaceName}</strong> · {t("billing.packCredits", { credits: formatNumber(payment.credits) })} · <strong>{money(payment.amount, payment.currency)}</strong> · {payment.provider === "paypal" ? "PayPal" : t("admin.payments.packManual")}{payment.reversed && ` · ${t("admin.payments.voided")}`}</p>
        <p className="text-xs text-[var(--text-secondary)]">{t("admin.payments.packMeta", { reference: payment.reference, date: payment.paidAt ? formatDate(payment.paidAt) : "—" })}</p>
        {payment.provider === "manual" && !payment.reversed && payment.paymentKey && <div className="flex flex-wrap items-center gap-2">
          <input aria-label={t("admin.payments.voidReason")} placeholder={t("admin.payments.voidReason")} maxLength={200} className={`${field} max-w-xs`}
            value={voidReasons[payment.paymentKey] ?? ""} onChange={event => setVoidReasons(previous => ({ ...previous, [payment.paymentKey!]: event.target.value }))} />
          <button type="button" className={secondary} disabled={busy || !(voidReasons[payment.paymentKey] ?? "").trim()}
            onClick={() => void send("void_pack_payment", { paymentKey: payment.paymentKey, reason: voidReasons[payment.paymentKey!] }, t("admin.payments.voidedDone"))}>{t("admin.payments.void")}</button>
        </div>}
      </article>)}
    </section>
    </>}
    {tab === "record" && <>
    <section className="surface-card space-y-4 rounded-3xl p-6">
      <h2 className="text-xl font-bold">{t("admin.payments.directTitle")}</h2>
      <p className="text-sm text-[var(--text-secondary)]">{t("admin.payments.directHelp")}</p>
      {!plans.length ? <p className="text-sm text-amber-400">{t("admin.payments.noLocalPlans")}</p> : <form className="grid gap-3 md:grid-cols-5" onSubmit={async event => {
        event.preventDefault();
        const ok = await send("record_payment", { workspaceId: Number(direct.workspaceId), planSlug: direct.planSlug, interval: direct.interval, externalReference: direct.externalReference },
          t("admin.payments.recorded", { workspace: `#${direct.workspaceId}` }));
        if (ok) setDirect(previous => ({ ...previous, workspaceId: "", externalReference: "" }));
      }}>
        <input aria-label={t("admin.payments.workspaceId")} placeholder={t("admin.payments.workspaceId")} inputMode="numeric" pattern="[0-9]+" required className={field}
          value={direct.workspaceId} onChange={event => setDirect(previous => ({ ...previous, workspaceId: event.target.value }))} />
        <select aria-label={t("admin.payments.plan")} className={field} value={direct.planSlug} onChange={event => setDirect(previous => ({ ...previous, planSlug: event.target.value }))}>
          {plans.map(plan => <option key={plan.slug} value={plan.slug}>{plan.name}</option>)}
        </select>
        <select aria-label={t("admin.payments.interval")} className={field} value={direct.interval} onChange={event => setDirect(previous => ({ ...previous, interval: event.target.value }))}>
          <option value="month">{t("common.monthly")}</option><option value="year">{t("common.annual")}</option>
        </select>
        <input aria-label={t("admin.payments.externalReference")} placeholder={t("admin.payments.externalReference")} required maxLength={120} className={field}
          value={direct.externalReference} onChange={event => setDirect(previous => ({ ...previous, externalReference: event.target.value }))} />
        <button type="submit" className={primary} disabled={busy}>{t("admin.payments.record")}</button>
      </form>}
    </section>
    </>}
    {tab === "settings" && <>
    <section className="surface-card space-y-4 rounded-3xl p-6">
      <h2 className="text-xl font-bold">{t("admin.payments.gatewayTitle")}</h2>
      <p className="text-sm text-[var(--text-secondary)]">{t("admin.payments.gatewayHelp")}</p>
      <fieldset disabled={busy} className="grid gap-3 md:grid-cols-3">
        <legend className="sr-only">{t("admin.payments.gatewayTitle")}</legend>
        {providers.map(option => <label key={option} className={`cursor-pointer rounded-2xl p-4 text-sm ${provider === option ? "border-2 border-cyan-400 bg-cyan-500/10" : "elevated-card"}`}>
          <input type="radio" name="provider" value={option} checked={provider === option} onChange={() => setProvider(option)} className="mr-2" />
          <strong>{t(`admin.payments.provider.${option}`)}</strong>
          <span className="mt-1 block text-xs text-[var(--text-secondary)]">{t(`admin.payments.providerHelp.${option}`, { environment: gateway.payPalEnvironment })}</span>
        </label>)}
      </fieldset>
      <label className="block text-sm font-semibold">{t("admin.payments.instructions")}
        <textarea value={instructions} onChange={event => setInstructions(event.target.value)} maxLength={4000} rows={6} disabled={busy}
          placeholder={t("admin.payments.instructionsPlaceholder")} className={`${field} mt-2 font-normal`} />
        <span className="mt-1 block text-xs font-normal text-[var(--text-muted)]">{t("admin.payments.instructionsHelp")}</span>
      </label>
      <p className="text-sm">{t("admin.payments.status")} <strong className={gateway.readiness.ready ? "text-emerald-400" : "text-amber-400"}>{t(gateway.readiness.ready ? "admin.payments.ready" : "admin.payments.notReady")}</strong>
        {!gateway.readiness.enabled && ` ${t("admin.payments.billingDisabled")}`}
        {!!gateway.readiness.missing.length && ` ${t("admin.payments.missing", { names: [...gateway.readiness.missing, ...gateway.readiness.invalid].join(", ") })}`}</p>
      {gateway.updatedAt && <p className="text-xs text-[var(--text-muted)]">{t("admin.payments.updated", { who: gateway.updatedBy ?? "-", date: formatDate(gateway.updatedAt) })}</p>}
      <button type="button" className={primary} disabled={busy || (provider === gateway.provider && instructions === gateway.manualInstructions)}
        onClick={() => void send("save_settings", { provider, manualInstructions: instructions }, t("admin.payments.saved"))}>{t("admin.payments.save")}</button>
    </section>

    <section className="surface-card space-y-4 rounded-3xl p-6">
      <h2 className="text-xl font-bold">{t("admin.payments.paypalTitle", { environment: gateway.payPalEnvironment })}</h2>
      <p className="text-sm text-[var(--text-secondary)]">{t("admin.payments.paypalHelp")}</p>
      <p className="text-sm">{t("admin.payments.paypalSource")} <strong>{gateway.payPal.source === "panel" ? t("admin.payments.paypalPanel", { hint: gateway.payPal.clientIdHint ?? "" }) : t("admin.payments.paypalEnvironment")}</strong></p>
      {gateway.payPal.unreadable && <p role="alert" className="text-sm text-amber-400">{t("admin.payments.paypalUnreadable")}</p>}
      <form className="grid gap-3 md:grid-cols-3" autoComplete="off" onSubmit={async event => {
        event.preventDefault();
        if (await send("save_paypal", payPal, t("admin.payments.paypalSaved"))) setPayPal({ clientId: "", secret: "", webhookId: "" });
      }}>
        <input aria-label={t("admin.payments.paypalClientId")} placeholder={t("admin.payments.paypalClientId")} required maxLength={2048} className={field}
          value={payPal.clientId} onChange={event => setPayPal(previous => ({ ...previous, clientId: event.target.value }))} />
        <input type="password" aria-label={t("admin.payments.paypalSecret")} placeholder={t("admin.payments.paypalSecret")} required maxLength={2048} className={field}
          autoComplete="new-password" value={payPal.secret} onChange={event => setPayPal(previous => ({ ...previous, secret: event.target.value }))} />
        <input aria-label={t("admin.payments.paypalWebhookId")} placeholder={t("admin.payments.paypalWebhookId")} required maxLength={2048} className={field}
          value={payPal.webhookId} onChange={event => setPayPal(previous => ({ ...previous, webhookId: event.target.value }))} />
        <div className="flex flex-wrap gap-2 md:col-span-3">
          <button type="submit" className={primary} disabled={busy}>{t("admin.payments.paypalSave")}</button>
          {gateway.payPal.clientIdHint && <button type="button" className={secondary} disabled={busy}
            onClick={() => void send("clear_paypal", {}, t("admin.payments.paypalCleared"))}>{t("admin.payments.paypalClear")}</button>}
        </div>
      </form>
    </section>
    </>}
  </div>;
}
