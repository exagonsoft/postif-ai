"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "./ToastProvider";
import { useAppLanguage } from "@/i18n/provider";

/** Operator support action: return credits to a workspace with a recorded reason. */
export function AdminReturnCredits({ workspaceId }: { workspaceId: number }) {
  const { t } = useAppLanguage();
  const router = useRouter(), { toast } = useToast();
  const [credits, setCredits] = useState("120");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "return_credits", workspaceId, credits: Number(credits), reason }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t("admin.returnCredits.failed"));
      toast(t("admin.returnCredits.done"), t("admin.registry.recorded"));
      setReason("");
      router.refresh();
    } catch (error) {
      toast(t("admin.returnCredits.failed"), error instanceof Error ? error.message : t("admin.refreshRetry"), "error");
    } finally { setBusy(false); }
  }
  const field = "elevated-card rounded-xl px-3 py-2 text-sm";
  return <form onSubmit={submit} className="surface-card space-y-3 rounded-3xl p-6" data-return-credits>
    <h2 className="font-bold">{t("admin.returnCredits.title")}</h2>
    <p className="text-xs text-[var(--text-muted)]">{t("admin.returnCredits.help")}</p>
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-xs">{t("admin.returnCredits.credits")}<input type="number" min={1} max={2000} required value={credits} onChange={event => setCredits(event.target.value)} className={`${field} mt-1 block w-28`} /></label>
      <label className="min-w-0 flex-1 text-xs">{t("admin.returnCredits.reason")}<input type="text" minLength={5} maxLength={300} required value={reason} onChange={event => setReason(event.target.value)} className={`${field} mt-1 block w-full`} /></label>
      <button type="submit" disabled={busy} className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{t("admin.returnCredits.action")}</button>
    </div>
  </form>;
}
