import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth";
import { getServerI18n } from "@/i18n/server";
import { HelpGuide } from "@/components/HelpGuide";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t("help.user.title") };
}
export default async function HelpPage() {
  const { t } = await getServerI18n();
  const ctx = await getAuthContext();
  if (!ctx) redirect("/login");
  // Operators have their own guide inside the console.
  if (ctx.user.systemRole === "operator") redirect("/app/admin/help");
  return <div className="space-y-6">
    <div>
      <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{t("help.user.title")}</h1>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">{t("help.user.summary")}</p>
    </div>
    <HelpGuide audience="user" t={t} />
  </div>;
}
