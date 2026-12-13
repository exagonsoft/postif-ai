import Link from "next/link";
import { ArrowRight, Lightbulb } from "lucide-react";
import { HELP_GUIDES, type HelpAudience } from "@/lib/help-content";

/** A guide page: a table of contents, then one card per topic with numbered steps and a link to the screen. */
export function HelpGuide({ audience, t }: { audience: HelpAudience; t: (key: string) => string }) {
  const topics = HELP_GUIDES[audience];
  const key = (id: string, part: string) => `help.${audience}.${id}.${part}`;
  return <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
    <nav aria-label={t("help.contents")} className="lg:sticky lg:top-24 lg:self-start">
      <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-[var(--text-muted)]">{t("help.contents")}</p>
      <ol className="flex flex-wrap gap-2 lg:flex-col lg:gap-0.5">
        {topics.map((topic, index) => <li key={topic.id}>
          <a href={`#${topic.id}`} className="block rounded-lg px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-violet-500/10 hover:text-[var(--text-primary)] max-lg:border max-lg:border-[var(--border-subtle)]">
            <span className="mr-1.5 tabular-nums text-[var(--text-muted)]">{index + 1}.</span>{t(key(topic.id, "title"))}
          </a>
        </li>)}
      </ol>
    </nav>
    <div className="min-w-0 space-y-5">
      {topics.map((topic, index) => <section key={topic.id} id={topic.id} aria-labelledby={`${topic.id}-title`} className="surface-card scroll-mt-24 rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-violet-400">{t("help.topic")} {index + 1}</p>
            <h2 id={`${topic.id}-title`} className="mt-0.5 text-lg font-extrabold">{t(key(topic.id, "title"))}</h2>
            <p className="mt-1 max-w-3xl text-sm text-[var(--text-secondary)]">{t(key(topic.id, "summary"))}</p>
          </div>
          {"href" in topic && topic.href && <Link href={topic.href} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold hover:bg-violet-500/10">
            {t("help.open")}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>}
        </div>
        <ol className="mt-4 space-y-2.5">
          {Array.from({ length: topic.steps }, (_, step) => <li key={step} className="flex gap-3 text-sm">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-500/15 text-xs font-bold text-violet-300" aria-hidden="true">{step + 1}</span>
            <span className="pt-0.5 leading-relaxed">{t(key(topic.id, `step${step + 1}`))}</span>
          </li>)}
        </ol>
        {"tip" in topic && topic.tip && <p className="mt-4 flex gap-2.5 rounded-2xl bg-amber-500/10 p-3 text-sm">
          <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" /><span>{t(key(topic.id, "tip"))}</span>
        </p>}
      </section>)}
    </div>
  </div>;
}
