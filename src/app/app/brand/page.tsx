import { redirect } from "next/navigation";
import Link from "next/link";
import { CircleHelp } from "lucide-react";
import { db } from "@/db";
import { aiConfigurations } from "@/db/schema";
import { getAuthContext } from "@/lib/auth";
import { getServerI18n } from "@/i18n/server";
import { fromLegacyBrand } from "@/lib/brand-intelligence";
import { BrandProfileClient } from "@/components/BrandProfileClient";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t("brandIntel.page.title") };
}

export default async function BrandProfilePage({ searchParams }: { searchParams: Promise<{ brandId?: string }> }) {
  const { t, locale } = await getServerI18n();
  const ctx = await getAuthContext();
  if (!ctx?.workspace) redirect("/login?next=/app/brand");
  const requested = Number((await searchParams).brandId);
  // Only brands of the active workspace can be opened here.
  const brand = ctx.brands.find(item => item.id === requested) ?? ctx.activeBrand;
  if (!brand) redirect("/app/workspaces");
  const [configuration] = await db.find(aiConfigurations, { workspaceId: ctx.workspace.id });
  const aiReady = ctx.workspace.aiBillingMode === "byok" ? !!configuration?.encryptedApiKey : !!process.env.OPENAI_API_KEY && ctx.workspace.aiCreditsBalance > 0;
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{t("brandIntel.page.title")}</h1>
        <p className="mt-1 max-w-3xl text-sm text-[var(--text-secondary)]">{t("brandIntel.page.summary", { brand: brand.name })}</p>
      </div>
      <Link href="/app/help#brand" className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-400 hover:underline"><CircleHelp className="h-4 w-4" aria-hidden="true" />{t("brandIntel.page.help")}</Link>
    </div>
    <BrandProfileClient key={brand.id} brandId={brand.id} brandName={brand.name} websiteUrl={brand.websiteUrl}
      initial={fromLegacyBrand(brand, locale)} canEdit={["owner", "admin"].includes(ctx.memberRole)} aiReady={aiReady} />
  </div>;
}
