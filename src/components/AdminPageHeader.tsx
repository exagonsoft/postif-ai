import React from "react";

/** Title row shared by every operator console page: what the page is, one line of context, optional actions. */
export function AdminPageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
          {title}
        </h1>
        {description && (
          <p className="mt-1.5 max-w-3xl text-sm text-[var(--text-secondary)]">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** A labelled figure; `tone` highlights values that need attention. */
export function AdminStat({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: "default" | "good" | "warn" | "bad";
}) {
  const color = {
    default: "text-[var(--text-primary)]",
    good: "text-emerald-400",
    warn: "text-amber-400",
    bad: "text-rose-400",
  }[tone];
  return (
    <div className="elevated-card rounded-2xl p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-(--text-muted)">
        {label}
      </p>
      <p className={`mt-1.5 text-2xl font-extrabold tabular-nums ${color}`}>
        {value}
      </p>
      {hint && (
        <p className="mt-1 text-xs text-(--text-secondary)">{hint}</p>
      )}
    </div>
  );
}
