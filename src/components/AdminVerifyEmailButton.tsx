"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "./ToastProvider";
import { ConfirmDialog } from "./ConfirmDialog";
import { useAppLanguage } from "@/i18n/provider";

export function AdminVerifyEmailButton({ userId }: { userId: number }) {
  const { t } = useAppLanguage();
  const router = useRouter(), { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  async function verify() {
    setConfirming(false);
    setBusy(true);
    try {
      const response = await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_email_verified", userId }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t("admin.verifyEmail.failed"));
      toast(t("admin.verifyEmail.done"), t("admin.registry.recorded"));
      router.refresh();
    } catch (error) {
      toast(t("admin.verifyEmail.failed"), error instanceof Error ? error.message : t("admin.refreshRetry"), "error");
    } finally { setBusy(false); }
  }
  return <>
    <ConfirmDialog open={confirming} title={t("admin.verifyEmail.action")} description={t("admin.verifyEmail.confirm")}
      confirmLabel={t("dialog.continue")} cancelLabel={t("dialog.cancel")} onCancel={() => setConfirming(false)} onConfirm={() => void verify()} />
    <button type="button" disabled={busy} onClick={() => setConfirming(true)}
    className="surface-card rounded-xl px-4 py-3 text-sm font-semibold text-amber-300 disabled:opacity-50">
    {t("admin.verifyEmail.action")}
    </button>
  </>;
}
