"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";

type LibraryImage = { id: number; title: string; url: string };

// One request for every picker on the page (a brand can list a dozen products).
let images: Promise<LibraryImage[]> | null = null;
function libraryImages() {
  images ??= fetch("/api/media", { cache: "no-store" })
    .then(response => response.ok ? response.json() : { assets: [] })
    .then((data: { assets?: { id: number; title: string; url: string; assetType: string; generationStatus: string }[] }) =>
      (data.assets ?? []).filter(asset => asset.assetType === "image" && asset.generationStatus === "ready").map(({ id, title, url }) => ({ id, title, url })))
    .catch(() => { images = null; return []; });
  return images;
}

/** Picks a logo from the media library images; the closing card of generated videos shows it. */
export function LogoPicker({ label, value, onChange }: { label: string; value: number | null | undefined; onChange: (id: number | null) => void }) {
  const { t } = useAppLanguage();
  const [options, setOptions] = useState<LibraryImage[] | null>(null);
  useEffect(() => {
    let active = true;
    void libraryImages().then(list => { if (active) setOptions(list); });
    return () => { active = false; };
  }, []);
  const selected = options?.find(image => image.id === value);
  return <div className="mt-2 flex items-center gap-3" data-logo-picker>
    <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {/* eslint-disable-next-line @next/next/no-img-element -- media library content, served by the app */}
      {selected ? <img src={selected.url} alt="" className="h-full w-full object-contain" /> : <ImageIcon className="h-5 w-5 text-[var(--text-muted)]" aria-hidden="true" />}
    </span>
    <label className="min-w-0 flex-1 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{label}
      <select value={value ?? ""} onChange={event => onChange(event.target.value ? Number(event.target.value) : null)}
        className="elevated-card mt-1 block w-full rounded-xl px-3 py-2 text-xs font-semibold normal-case tracking-normal text-[var(--text-primary)]">
        <option value="">{t("brandIntel.logo.none")}</option>
        {(options ?? []).map(image => <option key={image.id} value={image.id}>{image.title || `#${image.id}`}</option>)}
      </select>
      <span className="mt-1 block font-normal normal-case tracking-normal">
        {options && options.length === 0 ? t("brandIntel.logo.empty") : t("brandIntel.logo.hint")}{" "}
        <Link href="/app/media" className="font-semibold text-cyan-400 hover:underline">{t("brandIntel.logo.library")}</Link>
      </span>
    </label>
  </div>;
}
