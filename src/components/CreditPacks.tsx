"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { useToast } from "./ToastProvider";

/** Credits each media generation costs (see media-generation.ts), used to show what a pack buys. */
const VIDEO_CREDITS = 120;
const IMAGE_CREDITS = 40;

interface Pack { id: string; credits: number; priceCents: number }
interface PendingRequest { reference: string; credits: number; amount: number; currency: string; instructions: string }

export function CreditPacks({ packs, canBuy, isOwner, provider, billingReady, creditsBalance, pending, serverMessageKeys = {} }: {
  packs: readonly Pack[];
  canBuy: boolean;
  isOwner: boolean;
  provider: "paypal" | "manual" | "none";
  billingReady: boolean;
  creditsBalance: number;
  pending: PendingRequest | null;
  serverMessageKeys?: Record<string, string>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { t, formatNumber } = useAppLanguage();
  const [busy, setBusy] = useState<string | null>(null);
  const [request, setRequest] = useState<PendingRequest | null>(pending);
  const message = (value: string | undefined) => {
    const key = value ? serverMessageKeys[value] : undefined;
    return key ? t(key) : value || t("billing.serverUnavailable");
  };
  const money = (cents: number, currency = "USD") => formatNumber(cents / 100, { style: "currency", currency });

  // Back from PayPal: ?credit_pack=<id>&token=<order id> after approval, ?credit_pack_cancelled=1 after cancelling.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("token");
    const cancelled = params.has("credit_pack_cancelled");
    if (!cancelled && !(params.has("credit_pack") && orderId)) return;
    const clean = () => window.history.replaceState(null, "", window.location.pathname);
    if (cancelled) {
      clean();
      toast(t("billing.packCancelled"), t("billing.packCancelledHelp"));
      return;
    }
    toast(t("billing.packProcessing"), t("billing.packCompleting"));
    void (async () => {
      try {
        const res = await fetch("/api/billing/credits", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "complete", orderId }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) toast(t("billing.packFailed"), message(data.error), "error");
        else if (data.status === "paid") toast(t("billing.packAdded"), t("billing.packAddedHelp", { credits: formatNumber(data.credits) }));
        else toast(t("billing.packProcessing"), t("billing.packProcessingHelp"));
      } catch {
        toast(t("billing.packFailed"), t("billing.serverUnavailable"), "error");
      } finally {
        clean();
        router.refresh();
      }
    })();
    // Runs once per visit: the return parameters are removed right after they are handled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const buy = async (packId: string) => {
    setBusy(packId);
    try {
      const res = await fetch("/api/billing/credits", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "buy", packId }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(t("billing.packFailed"), message(data.error), "error"); return; }
      if (data.url) { window.location.assign(data.url); return; }
      if (data.manual) {
        setRequest(data.manual);
        toast(t("billing.manualRequested"), t("billing.packRequestedHelp", { reference: data.manual.reference }));
      }
    } catch {
      toast(t("billing.packFailed"), t("billing.serverUnavailable"), "error");
    } finally {
      setBusy(prev => (prev === packId ? null : prev));
    }
  };

  const withdraw = async () => {
    setBusy("withdraw");
    try {
      const res = await fetch("/api/billing/credits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "withdraw" }) });
      if (res.ok) setRequest(null);
      else toast(t("billing.packFailed"), message((await res.json().catch(() => ({}))).error), "error");
    } finally {
      setBusy(null);
    }
  };

  const unavailable = !canBuy ? t("billing.packsPaidOnly") : provider === "none" || !billingReady ? t("billing.packsPaused") : !isOwner ? t("billing.packsOwnerOnly") : null;

  return (
    <section aria-labelledby="credit-packs-title" className="surface-card rounded-3xl p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="credit-packs-title" className="flex items-center gap-2 text-lg font-extrabold"><Sparkles className="h-5 w-5 text-cyan-400" />{t("billing.packsTitle")}</h2>
          <p className="mt-1 max-w-2xl text-xs text-[var(--text-secondary)]">{t("billing.packsDescription")}</p>
        </div>
        <span className="rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-400">{t("billing.packsBalance", { credits: formatNumber(creditsBalance) })}</span>
      </div>

      {request && (
        <div className="mt-5 rounded-2xl border border-cyan-400/30 p-4 text-sm">
          <p>{t("billing.packManualSummary", { credits: formatNumber(request.credits), amount: money(request.amount, request.currency) })}</p>
          <p className="mt-2">{t("billing.manualReference")} <strong className="font-mono text-cyan-400">{request.reference}</strong></p>
          <p className="mt-3 whitespace-pre-wrap rounded-xl bg-[var(--bg-elevated)] p-3 text-[var(--text-secondary)]">{request.instructions}</p>
          <p className="mt-2 text-xs text-[var(--text-secondary)]">{t("billing.packManualActivation")}</p>
          <button type="button" disabled={!isOwner || !!busy} onClick={withdraw} className="mt-3 rounded-xl border px-4 py-2 text-xs font-bold disabled:opacity-50">{t("billing.manualWithdraw")}</button>
        </div>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        {packs.map(pack => (
          <div key={pack.id} className="elevated-card flex flex-col rounded-2xl p-4">
            <div className="text-xl font-extrabold">{t("billing.packCredits", { credits: formatNumber(pack.credits) })}</div>
            <div className="mt-1 text-sm font-bold text-cyan-400">{money(pack.priceCents)}</div>
            <p className="mt-2 flex-1 text-xs text-[var(--text-secondary)]">
              {t("billing.packEquivalent", { videos: formatNumber(Math.floor(pack.credits / VIDEO_CREDITS)), images: formatNumber(Math.floor(pack.credits / IMAGE_CREDITS)) })}
            </p>
            <button type="button" disabled={!!unavailable || !!busy} onClick={() => buy(pack.id)}
              className="mt-4 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-500 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
              {busy === pack.id ? t("billing.packStarting") : t(provider === "manual" ? "billing.packRequest" : "billing.packBuy")}
            </button>
          </div>
        ))}
      </div>
      {unavailable && <p className="mt-3 text-xs text-[var(--text-secondary)]">{unavailable}</p>}
    </section>
  );
}
