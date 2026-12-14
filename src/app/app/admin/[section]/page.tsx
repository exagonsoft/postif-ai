import { notFound, redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth";
import { getAdminDirectory, getFlagRegistry, getWorkerSummary, parseAdminQuery, type DirectoryKind } from "@/lib/platform-admin";
import { getAdminCatalog, getCatalogPlans } from "@/lib/billing-catalog";
import { getPaymentGatewayAdmin } from "@/lib/payments/settings";
import { getManualPaymentsOverview } from "@/lib/payments/manual";
import { getCreditPacksOverview } from "@/lib/credit-packs";
import { getAiCostReport } from "@/lib/ai-costs";
import { PaymentGatewayAdmin } from "@/components/PaymentGatewayAdmin";
import { PlatformAdminDirectory } from "@/components/PlatformAdminDirectory";
import { PlatformWorkerSummary } from "@/components/PlatformWorkerSummary";
import { PlatformIncidents } from "@/components/PlatformIncidents";
import { listIncidents } from "@/lib/platform-incidents";
import { PlatformAdministratorsClient } from "@/components/PlatformAdministratorsClient";
import { BillingCatalogAdmin } from "@/components/BillingCatalogAdmin";
import { AdminConsoleClient } from "@/components/AdminConsoleClient";
import { AiCostsAdmin } from "@/components/AiCostsAdmin";
import { AdminPostMetrics } from "@/components/AdminPostMetrics";
import { HelpGuide } from "@/components/HelpGuide";
import { getPlatformPostMetrics } from "@/lib/platform-post-metrics";
import { AdminPageHeader } from "@/components/AdminPageHeader";
import { WorkflowError } from "@/lib/post-policy";
import { getServerI18n } from "@/i18n/server";

export const dynamic = "force-dynamic";
const sections: Record<DirectoryKind, string> = {
  customers: "admin.sections.customers", workspaces: "admin.sections.workspaces", subscriptions: "admin.sections.subscriptions",
  operations: "admin.sections.operations", audit: "admin.sections.audit", admins: "admin.sections.admins",
};
/** Pages that are not directories. */
const pages = { catalog: "admin.sections.catalog", payments: "admin.sections.payments", "ai-costs": "admin.sections.aiCosts", metrics: "admin.sections.metrics", help: "admin.sections.help" } as const;
function isDirectory(section: string): section is DirectoryKind { return Object.hasOwn(sections, section); }
function titleKey(section: string) {
  return Object.hasOwn(pages, section) ? pages[section as keyof typeof pages] : isDirectory(section) ? sections[section] : "admin.overview.title";
}
export async function generateMetadata({ params }: { params: Promise<{ section: string }> }) {
  const { t } = await getServerI18n();
  const { section } = await params;
  return { title: t(titleKey(section)) };
}
export default async function AdminSectionPage({ params, searchParams }: {
  params: Promise<{ section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { t } = await getServerI18n();
  const actor = await getAuthContext();
  if (actor?.user.systemRole !== "operator") redirect("/app");
  const { section } = await params;
  const header = <AdminPageHeader title={t(titleKey(section))} description={t(`admin.descriptions.${section}`)} />;
  if (section === "catalog") return <div className="space-y-6">{header}<BillingCatalogAdmin initialCatalog={await getAdminCatalog(actor)} /></div>;
  if (section === "help") return <div className="space-y-6">{header}<HelpGuide audience="admin" t={t} /></div>;
  if (section === "metrics") return <div className="space-y-6">{header}<AdminPostMetrics data={await getPlatformPostMetrics(actor)} /></div>;
  if (section === "ai-costs") return <div className="space-y-6">{header}<AiCostsAdmin initial={await getAiCostReport(actor)} /></div>;
  if (section === "payments") {
    const [gateway, manual, packs, plans] = await Promise.all([getPaymentGatewayAdmin(actor), getManualPaymentsOverview(actor), getCreditPacksOverview(actor), getCatalogPlans()]);
    // Manual payments sell the locally published catalog; with another gateway active this list is only a fallback.
    const local = gateway.provider === "manual" ? plans.filter(plan => plan.slug !== "free" && plan.purchasable) : [];
    return <div className="space-y-6">{header}
      <PaymentGatewayAdmin initial={{ gateway, manual, packs }} plans={local.map(plan => ({ slug: plan.slug, name: plan.name }))} /></div>;
  }
  if (!isDirectory(section)) notFound();
  const result = await (async () => getAdminDirectory(actor, section, parseAdminQuery(await searchParams)))().then(data => ({ data })).catch(error => {
    if (!(error instanceof WorkflowError)) throw error;
    return { message: error.message };
  });
  if ("message" in result) return <div role="alert" className="surface-card rounded-2xl p-6">{t("admin.directory.invalidQuery")}</div>;
  const data = result.data;
  return <div className="space-y-6">
    {header}
    {section === "admins" && <PlatformAdministratorsClient />}
    {section === "operations" && <PlatformIncidents initial={(await listIncidents()).map(incident => ({ id: incident.id, key: incident.key, source: incident.source,
      message: incident.message, count: incident.count, firstAt: incident.firstAt.toISOString(), lastAt: incident.lastAt.toISOString() }))} />}
    {section === "operations" && <PlatformWorkerSummary workers={await getWorkerSummary(actor)} />}
    {section === "audit" && <AdminConsoleClient flags={await getFlagRegistry(actor)} />}
    <PlatformAdminDirectory data={data} path={`/app/admin/${section}`} statuses={section === "subscriptions" ? ["ACTIVE", "CANCELLED", "SUSPENDED", "EXPIRED", "APPROVED", "APPROVAL_PENDING", "inactive"] :
      section === "operations" ? ["queued", "processing", "completed", "failed", "retrying", "uncertain", "cancelled"] : []} />
  </div>;
}
