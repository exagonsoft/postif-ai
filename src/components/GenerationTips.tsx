"use client";

import { useEffect, useState } from "react";
import { Lightbulb } from "lucide-react";
import { useAppLanguage } from "@/i18n/provider";
import { HELP_GUIDES } from "@/lib/help-content";

// The tips are the Help guide's own, already translated: there is no second list to maintain.
const TIP_TOPICS = HELP_GUIDES.user.filter(topic => "tip" in topic && topic.tip);
const ROTATION_MS = 8000;

export function GenerationTips() {
  const { t } = useAppLanguage();
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setIndex(current => (current + 1) % TIP_TOPICS.length), ROTATION_MS);
    return () => clearInterval(timer);
  }, []);
  return <p data-generation-tip className="flex min-h-20 items-start gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-left text-sm">
    <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
    <span><strong>{t("studioFlow.tip")}:</strong> {t(`help.user.${TIP_TOPICS[index].id}.tip`)}</span>
  </p>;
}
