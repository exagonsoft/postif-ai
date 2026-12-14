import Link from "next/link";
import {
  Activity, ArrowRight, ArrowUp, BarChart3, Building2, CalendarClock, Coins, Cpu, CreditCard, Fingerprint, Image as ImageIcon,
  LayoutDashboard, LifeBuoy, Lightbulb, LineChart, Megaphone, Package, PenSquare, Rocket, Share2, ShieldCheck, Users, type LucideIcon,
} from "lucide-react";
import { HELP_GUIDES, type HelpAudience } from "@/lib/help-content";

// One picture per topic, so a guide can be found at a glance; the text stays in the translations.
const ICONS: Record<string, LucideIcon> = {
  start: Rocket, channels: Share2, brand: Fingerprint, create: PenSquare, schedule: CalendarClock, campaigns: Megaphone, media: ImageIcon,
  credits: Coins, analytics: BarChart3, team: Users, problems: LifeBuoy,
  daily: LayoutDashboard, payments: CreditCard, plans: Package, aicosts: Cpu, metrics: LineChart, operations: Activity, customers: Building2, security: ShieldCheck,
};
const COLORS = [
  "from-violet-500/25 to-violet-500/5 text-violet-300 ring-violet-500/30",
  "from-cyan-500/25 to-cyan-500/5 text-cyan-300 ring-cyan-500/30",
  "from-emerald-500/25 to-emerald-500/5 text-emerald-300 ring-emerald-500/30",
  "from-amber-500/25 to-amber-500/5 text-amber-300 ring-amber-500/30",
  "from-rose-500/25 to-rose-500/5 text-rose-300 ring-rose-500/30",
  "from-sky-500/25 to-sky-500/5 text-sky-300 ring-sky-500/30",
];

/**
 * A guide page: a grid of illustrated topic cards, then one section per topic with its steps as numbered cards.
 * Nothing is sticky, so no menu can cover the text, and every section leaves room for the app's top bar.
 */
export function HelpGuide({ audience, t }: { audience: HelpAudience; t: (key: string, values?: Record<string, string | number>) => string }) {
  const topics = HELP_GUIDES[audience];
  const key = (id: string, part: string) => `help.${audience}.${id}.${part}`;
  const color = (index: number) => COLORS[index % COLORS.length];
  return <div className="scroll-mt-40 space-y-8" id="help-top">
    <nav aria-label={t("help.contents")}>
      <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {topics.map((topic, index) => {
          const Icon = ICONS[topic.id] ?? Lightbulb;
          return <li key={topic.id}>
            <a href={`#${topic.id}`} className="surface-card group flex h-full items-start gap-3 rounded-2xl p-4 transition-colors hover:border-violet-500/50">
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ring-1 ${color(index)}`}>
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-extrabold group-hover:text-violet-300">{index + 1}. {t(key(topic.id, "title"))}</span>
                <span className="mt-0.5 line-clamp-2 block text-xs text-[var(--text-secondary)]">{t(key(topic.id, "summary"))}</span>
                <span className="mt-1.5 block text-[11px] font-semibold text-[var(--text-muted)]">{t("help.stepsCount", { count: topic.steps })}</span>
              </span>
            </a>
          </li>;
        })}
      </ol>
    </nav>

    {topics.map((topic, index) => {
      const Icon = ICONS[topic.id] ?? Lightbulb;
      return <section key={topic.id} id={topic.id} aria-labelledby={`${topic.id}-title`} className="surface-card scroll-mt-40 overflow-hidden rounded-3xl">
        <header className={`flex flex-wrap items-center gap-4 bg-gradient-to-r p-5 sm:p-6 ${color(index).split(" ").filter(item => item.startsWith("from-") || item.startsWith("to-")).join(" ")}`}>
          <span className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[var(--bg-surface)] ring-1 ${color(index).split(" ").filter(item => item.startsWith("text-") || item.startsWith("ring-")).join(" ")}`}>
            <Icon className="h-7 w-7" aria-hidden="true" />
          </span>
          <div className="min-w-[13rem] flex-1">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">{t("help.topic")} {index + 1}</p>
            <h2 id={`${topic.id}-title`} className="text-lg font-extrabold sm:text-xl">{t(key(topic.id, "title"))}</h2>
            <p className="mt-0.5 max-w-3xl text-sm text-[var(--text-secondary)]">{t(key(topic.id, "summary"))}</p>
          </div>
          {"href" in topic && topic.href && <Link href={topic.href} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-violet-600 max-sm:w-full px-3.5 py-2 text-xs font-bold text-white hover:bg-violet-500">
            {t("help.open")}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>}
        </header>
        <div className="p-5 sm:p-6">
          <ol className="grid gap-3 md:grid-cols-2">
            {Array.from({ length: topic.steps }, (_, step) => <li key={step} className="elevated-card relative flex gap-3 rounded-2xl p-4 text-sm">
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-sm font-extrabold ring-1 ${color(index)}`} aria-hidden="true">{step + 1}</span>
              <span className="pt-1 leading-relaxed">{t(key(topic.id, `step${step + 1}`))}</span>
            </li>)}
          </ol>
          {"tip" in topic && topic.tip && <p className="mt-4 flex gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-sm">
            <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" /><span>{t(key(topic.id, "tip"))}</span>
          </p>}
          <a href="#help-top" className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)]">
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />{t("help.backToTop")}
          </a>
        </div>
      </section>;
    })}
  </div>;
}
