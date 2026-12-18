"use client";

import { useAppLanguage } from "@/i18n/provider";
import React, { useEffect, useState } from "react";
import { createIdempotentFetcher } from "@/lib/idempotent-fetch";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { useToast } from "./ToastProvider";
import { PulseStatusDot, SPRING_SNAPPY } from "./MotionPrimitives";
import { SOCIAL_PLATFORM_SPECS, SocialPlatformSpec } from "@/lib/social-adapters";
import { PlatformVariant } from "@/db/schema";
import { PostMediaPicker, MediaPreview, PostMedia } from "./PostMediaPicker";
import { TikTokPostControls } from "./TikTokPostControls";
import { tiktokCaption, type TikTokPostInput } from "@/lib/tiktok-post-types";
import { MEDIA_LANGUAGES, type MediaLanguage } from "@/lib/brand-media-brief";
import { formatScheduleInput, scheduleToISO } from "@/lib/schedule-time";
import { nextScheduleSlot } from "@/lib/schedule-slots";
import { ScheduleFields } from "./ScheduleFields";
import { AutomaticMediaSettings, AutomaticMedia } from "./AutomaticMediaSettings";
import { ImmediatePublishingProgress, type ImmediatePublishingJob } from "./ImmediatePublishingProgress";
import {
  Wand2,
  Sparkles,
  RefreshCw,
  Scissors,
  Maximize2,
  Languages,
  Hash,
  MousePointerClick,
  Save,
  Send,
  CalendarClock,
  Ban,
  CheckCircle2,
  Loader2,
  Heart,
  MessageCircle,
  Repeat2,
  Share,
  X,
} from "lucide-react";

interface BrandOption {
  id: number;
  name: string;
  tone: string;
  targetAudience: string;
  suggestedHashtags: string[];
  /** Offerings from the brand profile, so a post can be about one of them without explaining it again. */
  offerings?: { id: string; name: string }[];
}

export function ContentStudioClient({
  brands,
  defaultBrandId,
  isTeamWorkspace,
  memberRole,
  videoGeneration = true,
  videoNeedsPaidPlan = false,
  pendingMediaDraft = null,
}: {
  brands: BrandOption[];
  defaultBrandId: number;
  isTeamWorkspace: boolean;
  memberRole: string;
  /** False when the workspace cannot generate video or GIFs (its own OpenAI key, or no video provider). */
  videoGeneration?: boolean;
  /** Free workspaces (including the trial) generate text and images; video and GIF need a paid plan. */
  videoNeedsPaidPlan?: boolean;
  /** A generation started earlier (before a reload or in another visit) that is still running. */
  pendingMediaDraft?: { postId: number; assetId: number; title: string } | null;
}) {
  const { t, formatNumber } = useAppLanguage();

  const displayLabel = (value: string) => ({
    "Educational Post": t("customer.text.262"),
    "Product Promotion": t("customer.text.406"),
    "Announcement": t("customer.text.407"),
    "Storytelling Content": t("customer.text.408"),
    "Community Engagement": t("customer.text.409"),
    "Carousel Copy": t("customer.text.410"),
    "Short Video Script": t("customer.text.411"),
    "Professional & Visionary": t("customer.text.415"),
    "Authoritative": t("customer.text.416"),
    "Conversational": t("customer.text.417"),
    "Energetic & Bold": t("customer.text.418"),
    "Educational": t("customer.text.419"),
    "English": t("customer.text.421"),
    "Spanish": t("customer.text.422"),
    "French": t("customer.text.423"),
    "German": t("customer.text.424"),
    "Portuguese": t("customer.text.425"),
    "Short": t("customer.text.427"),
    "Medium": t("customer.text.428"),
    "Long-Form": t("customer.text.429")
  } as Record<string, string>)[value] ?? value;
  const displayAction = (value: string) => ({"rewrite": t("customer.text.441"), "improve": t("customer.text.442"), "shorten": t("customer.text.443"), "expand": t("customer.text.444"), "translate": t("customer.text.445"), "hashtags": t("customer.text.446"), "cta": t("customer.text.447")} as Record<string, string>)[value] ?? value;
  const router = useRouter();
  const { toast } = useToast();

  const initialBrand = brands.find((b) => b.id === defaultBrandId) || brands[0];

  const [brandId, setBrandId] = useState<number>(initialBrand?.id || 0);
  const [offeringId, setOfferingId] = useState("");
  const brandOfferings = brands.find(b => b.id === brandId)?.offerings ?? [];
  const [mediaIds, setMediaIds] = useState<number[]>([]);
  // Media this Studio session generated: a new generation replaces it instead of piling up attachments.
  const [generatedIds, setGeneratedIds] = useState<number[]>([]);
  const [mediaAssets, setMediaAssets] = useState<PostMedia[]>([]);
  const [tiktokSelection, setTikTokSelection] = useState<{ revision: string; options: TikTokPostInput }>();
  const [requiresApproval, setRequiresApproval] = useState(isTeamWorkspace);
  const teamReviewRequired = isTeamWorkspace && !["owner", "admin", "approver"].includes(memberRole);
  const [notifyOnPublish, setNotifyOnPublish] = useState(true);
  const [automaticMedia, setAutomaticMedia] = useState<AutomaticMedia>(null);
  // `resumed` holds the post title when the generation was picked up from an earlier visit: its result belongs to that
  // saved draft, not to whatever is being edited now.
  const [mediaDraft, setMediaDraft] = useState<{ postId: number; assetId: number; resumed?: string } | null>(
    pendingMediaDraft ? { postId: pendingMediaDraft.postId, assetId: pendingMediaDraft.assetId, resumed: pendingMediaDraft.title } : null);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [pendingMediaRequest, setPendingMediaRequest] = useState<string | null>(null);
  const [mediaMessage, setMediaMessage] = useState(pendingMediaDraft ? t("customer.mediaDraft.resuming", { title: pendingMediaDraft.title }) : "");
  const [topic, setTopic] = useState("");
  const [prompt, setPrompt] = useState("");
  // The creative brief also directs generated media, so a detailed request reaches the image or video model.
  const [endCard, setEndCard] = useState(true);
  // The product, call to action and closing-card choice travel with the media so a video can name and show them.
  const withBrief = (media: NonNullable<AutomaticMedia>) => ({ ...media, ...(prompt.trim() ? { brief: prompt.trim().slice(0, 2000) } : {}),
    ...(offeringId ? { offeringId } : {}), ...(cta.trim() ? { cta: cta.trim().slice(0, 120) } : {}), ...(media.kind === "video" && !endCard ? { endCard: false } : {}) });
  const [objective, setObjective] = useState(t("customer.text.362"));
  const [audience, setAudience] = useState(
    initialBrand?.targetAudience || ""
  );
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
  const [tone, setTone] = useState(initialBrand?.tone || "Professional");
  const [language, setLanguage] = useState<MediaLanguage>("English");
  const [contentType, setContentType] = useState("Educational Post");
  const [length, setLength] = useState("Medium");
  const [keywords, setKeywords] = useState(initialBrand?.suggestedHashtags.join(", ") || "");
  const [cta, setCta] = useState("");

  const [activeTab, setActiveTab] = useState<string>("linkedin");
  const [variants, setVariants] = useState<Record<string, PlatformVariant>>({});

  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [scheduledAt, setScheduledAt] = useState(() => {
    const d = nextScheduleSlot(new Date(Date.now() + 24 * 3600 * 1000), timezone);
    return formatScheduleInput(d, timezone);
  });

  const [generating, setGenerating] = useState(false);
  const [transforming, setTransforming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [immediateJobs, setImmediateJobs] = useState<ImmediatePublishingJob[]>([]);
  const [lastExecutionBadge, setLastExecutionBadge] = useState<string>("");
  const [requestAi] = useState(createIdempotentFetcher);

  useEffect(() => {
    if (!mediaDraft) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      let continuePolling = true;
      try {
        const response = await fetch("/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "advance_media_draft", postId: mediaDraft.postId }) });
        const data = await response.json();
        if (!response.ok) {
          if (response.status < 500) continuePolling = false;
          throw new Error(data.error || t("customer.mediaDraft.checkFailed"));
        }
        const post = data.post;
        if (!post) throw new Error(t("customer.mediaDraft.notFound"));
        if (!active) return;
        if (post.status === "draft" && post.mediaIds.includes(mediaDraft.assetId) && mediaDraft.resumed) {
          setMediaMessage(t("customer.mediaDraft.resumedReady", { title: mediaDraft.resumed }));
          setMediaDraft(null);
          router.refresh();
          continuePolling = false;
        } else if (post.status === "draft" && post.mediaIds.includes(mediaDraft.assetId)) {
          setMediaIds((ids) => [...new Set([...ids, mediaDraft.assetId])]);
          setGeneratedIds((ids) => [...ids, mediaDraft.assetId]);
          setMediaMessage(t("customer.mediaDraft.ready"));
          setMediaDraft(null);
          router.refresh();
          continuePolling = false;
        } else if (["publishing", "published", "failed"].includes(post.status)) {
          setMediaDraft(null);
          setMediaMessage("");
          router.refresh();
          continuePolling = false;
        } else if (post.status === "media_failed" || post.status === "cancelled") {
          setMediaMessage(post.approvalNote || t("customer.mediaDraft.failed"));
          setMediaDraft(null);
          router.refresh();
          continuePolling = false;
        } else if (post.status !== "waiting_media") {
          setMediaMessage(t("customer.mediaDraft.failed"));
          setMediaDraft(null);
          router.refresh();
          continuePolling = false;
        }
      } catch (error) {
        if (active) setMediaMessage(error instanceof Error ? error.message : t("customer.mediaDraft.checkFailed"));
      } finally {
        if (active && continuePolling) timer = setTimeout(() => void check(), 5000);
      }
    };
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [mediaDraft, router, t]);

  const startMediaDraft = async (payload: string) => {
    setPendingMediaRequest(payload);
    try {
      const response = await requestAi("/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: payload });
      const data = await response.json();
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500) setPendingMediaRequest(null);
        throw new Error(data.error || t("customer.mediaDraft.failed"));
      }
      setDraftId(data.post.id);
      setAutomaticMedia(null);
      if (data.post.status === "draft" && data.post.mediaIds.includes(data.mediaAssetId)) {
        setMediaIds(data.post.mediaIds);
        setGeneratedIds((ids) => [...ids, data.mediaAssetId]);
        setMediaMessage(t("customer.mediaDraft.ready"));
      } else if (data.post.status === "waiting_media" && data.post.automaticMediaId) {
        setMediaDraft({ postId: data.post.id, assetId: data.post.automaticMediaId });
        setMediaMessage(t("customer.mediaDraft.queued"));
      } else {
        setMediaMessage(data.post.approvalNote || t("customer.mediaDraft.failed"));
      }
      setPendingMediaRequest(null);
      router.refresh();
    } catch (error) {
      setMediaMessage(`${t("customer.mediaDraft.notQueued")} ${error instanceof Error ? error.message : t("customer.mediaDraft.failed")}`);
    }
  };

  const togglePlatform = (id: string) => {
    setSelectedPlatforms((prev) => {
      const next = prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id];
      if (next.length > 0 && !next.includes(activeTab)) {
        setActiveTab(next[0]);
      }
      return next;
    });
  };

  const handleGenerate = async () => {
    if (!topic.trim() && !prompt.trim()) {
      toast(t("customer.text.368"), t("customer.text.369"), "error");
      return;
    }
    if (selectedPlatforms.length === 0) {
      toast(t("customer.text.370"), t("customer.text.371"), "error");
      return;
    }
    setGenerating(true);
    try {
      if (automaticMedia) {
        const check = await fetch(`/api/media/generate?kind=${encodeURIComponent(automaticMedia.kind)}&brandId=${brandId}&duration=${automaticMedia.duration ?? 5}`, { cache: "no-store" });
        const readiness = await check.json();
        if (!check.ok) throw new Error(readiness.error || t("customer.mediaDraft.failed"));
      }
      const brandObj = brands.find((b) => b.id === brandId);
      const res = await requestAi("/api/ai/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "generate",
          brandName: brandObj?.name || "Brand",
          brandId: brandObj?.id,
          ...(offeringId ? { offeringId } : {}),
          topic,
          prompt,
          objective,
          audience,
          platforms: selectedPlatforms,
          tone,
          language,
          contentType,
          length,
          keywords,
          cta,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(t("customer.text.373"), data.error || t("customer.text.374"), "error");
        return;
      }
      setVariants(data.variants);
      if (!selectedPlatforms.includes(activeTab)) {
        setActiveTab(selectedPlatforms[0]);
      }
      setLastExecutionBadge(
        t("customer.executionBadge", { source: data.meta.executionSource, model: data.meta.model, count: formatNumber(data.meta.creditsCharged) })
      );
      if (automaticMedia) {
        const primary = data.variants[selectedPlatforms[0]];
        const keptMediaIds = mediaIds.filter(id => !generatedIds.includes(id));
        setMediaIds(keptMediaIds);
        const payload = JSON.stringify({
          action: "create_media_draft", brandId, title: topic.trim() || prompt.trim().slice(0, 100) || t("customer.text.386"),
          topic, baseContent: primary?.content || data.baseContent, contentType, tone, platforms: selectedPlatforms,
          variants: data.variants, mediaIds: keptMediaIds, automaticMedia: withBrief(automaticMedia), mediaLanguage: language, requiresApproval, notifyOnPublish, timezone,
        });
        await startMediaDraft(payload);
      } else {
        setDraftId(null);
        setMediaMessage("");
        toast(t("customer.text.375"), t("customer.tailoredCopy", { count: formatNumber(selectedPlatforms.length) }));
      }
      router.refresh();
    } catch (error) {
      toast(t("customer.text.376"), error instanceof Error ? error.message : t("customer.text.60"), "error");
    } finally {
      setGenerating(false);
    }
  };

  const handleTransform = async (
    action: "rewrite" | "improve" | "shorten" | "expand" | "translate" | "hashtags" | "cta"
  ) => {
    const currentVariant = variants[activeTab];
    if (!currentVariant) return;

    setTransforming(true);
    try {
      const res = await requestAi("/api/ai/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "transform",
          text: currentVariant.content,
          action,
          targetTone: tone,
          targetLanguage: language === "English" ? "Spanish" : language,
          platform: activeTab,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(t("customer.text.380"), data.error || t("customer.text.381"), "error");
        return;
      }
      setVariants((prev) => ({
        ...prev,
        [activeTab]: {
          ...prev[activeTab],
          content: data.transformedText,
          hashtags: data.hashtags?.length ? data.hashtags : prev[activeTab].hashtags,
          cta: data.cta || prev[activeTab].cta,
          characterCount: data.transformedText.length,
        },
      }));
      toast(t("customer.appliedAction", { action: displayAction(action), platform: activeTab.toUpperCase() }));
      router.refresh();
    } catch (error) {
      toast(t("customer.text.382"), error instanceof Error ? error.message : t("customer.text.60"), "error");
    } finally {
      setTransforming(false);
    }
  };

  const hasTikTok = selectedPlatforms.includes("tiktok");
  const postTitle = topic.trim() || prompt.trim().slice(0, 100) || t("customer.text.386");
  const postBaseContent = variants[selectedPlatforms[0]]?.content || prompt;
  const tiktokTargetKey = JSON.stringify([brandId, selectedPlatforms, mediaIds]);
  const tiktokRevision = JSON.stringify([tiktokTargetKey, postTitle, postBaseContent, variants.tiktok?.content, variants.tiktok?.hashtags]);
  const tiktokOptions = tiktokSelection?.revision === tiktokRevision ? tiktokSelection.options : undefined;

  const handleSavePost = async (
    status: "draft" | "pending_approval" | "scheduled" | "published"
  ) => {
    if (selectedPlatforms.length === 0) {
      toast(t("customer.text.384"), t("customer.text.385"), "error");
      return;
    }
    if (hasTikTok && status !== "draft" && (!tiktokOptions || (status !== "published" && automaticMedia))) return;
    setSaving(true);
    try {
      const primaryVariant = variants[selectedPlatforms[0]];
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: draftId ? "update" : "create",
          ...(draftId ? { postId: draftId } : {}),
          brandId,
          title: topic.trim() || prompt.trim().slice(0, 100) || t("customer.text.386"),
          topic,
          baseContent: primaryVariant?.content || prompt,
          contentType,
          tone,
          status,
          scheduledAt: ["scheduled", "pending_approval"].includes(status) && scheduledAt ? scheduleToISO(scheduledAt, timezone) : null,
          requiresApproval,
          notifyOnPublish,
          mediaIds,
          automaticMedia: status === "published" || !automaticMedia ? null : withBrief(automaticMedia),
          mediaLanguage: language,
          timezone,
          platforms: selectedPlatforms,
          variants,
          ...(hasTikTok && tiktokOptions ? { tiktokOptions } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(t("customer.text.387"), data.code === "TIKTOK_OPTIONS" ? t("social.tiktok.reviewRequired") : data.error || t("customer.text.388"), "error");
        return;
      }
      const statusLabels: Record<typeof status, string> = {
        draft: t("customer.text.61"),
        pending_approval: isTeamWorkspace ? t("customer.text.390") : t("customer.text.391"),
        scheduled: t("customer.text.392"),
        published: t("customer.status.published"),
      };
      const immediate = status === "published" && data.publishing;
      if (immediate) setImmediateJobs(current => [...current, ...data.publishing.filter((job: ImmediatePublishingJob) => ["queued", "processing", "blocked", "failed", "uncertain"].includes(job.status))]);
      const issue = immediate && data.publishing.find((job: { status: string }) => ["failed", "blocked", "uncertain"].includes(job.status));
      toast(statusLabels[data.post.status as typeof status] || t("customer.text.394"), data.post.status === "waiting_media" ? t("customer.text.395") : data.post.status === "pending_approval" ? (isTeamWorkspace ? t("customer.text.396") : t("customer.text.397")) : immediate ? (issue ? `${t("customer.publish.problem")} ${issue.errorMessage || ""}` : data.post.status === "published" ? t("customer.publish.confirmed") : t("customer.publish.pending")) : data.post.status === "scheduled" ? t("customer.text.569") : t("customer.text.570"), issue ? "error" : undefined);
      if (status === "published") {
        setMediaDraft(null);
        setAutomaticMedia(null);
        setMediaMessage("");
      }
      router.refresh();
      setDraftId(data.post.id);
    } catch (error) {
      toast(t("customer.text.387"), error instanceof Error ? error.message : t("customer.text.400"), "error");
    } finally {
      setSaving(false);
    }
  };

  const currentVariant = variants[activeTab] || {
    content: "",
    hashtags: [],
    cta: "",
    formatLabel: t("customer.text.401"),
    characterCount: 0,
  };
  const activeSpec =
    SOCIAL_PLATFORM_SPECS[activeTab as SocialPlatformSpec["id"]] ||
    SOCIAL_PLATFORM_SPECS.linkedin;

  return (
    <div className="grid gap-6 xl:grid-cols-12">
      {immediateJobs.length > 0 && <div className="space-y-2 xl:col-span-12">{immediateJobs.map(job => <ImmediatePublishingProgress key={job.id} job={job} />)}</div>}
      {/* Left Configuration & Generation Controls */}
      <div className="surface-card space-y-5 rounded-3xl p-6 xl:col-span-5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-extrabold">{t("customer.text.402")}</h2>
          {lastExecutionBadge && (
            <span className="rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
              {lastExecutionBadge}
            </span>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.403")}
            </label>
            <select
              value={brandId}
              onChange={(e) => { setBrandId(Number(e.target.value)); setOfferingId(""); }}
              className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs font-semibold"
            >
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            {brandOfferings.length > 0 && <>
              <label htmlFor="studio-offering" className="mt-3 block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{t("brandIntel.studio.offering")}</label>
              <select id="studio-offering" value={offeringId} onChange={(e) => setOfferingId(e.target.value)} className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs font-semibold">
                <option value="">{t("brandIntel.studio.wholeBrand")}</option>
                {brandOfferings.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </>}
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.404")}
            </label>
            <select
              value={contentType}
              onChange={(e) => setContentType(e.target.value)}
              className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs font-semibold"
            >
              {[
                "Educational Post",
                "Product Promotion",
                "Announcement",
                "Storytelling Content",
                "Community Engagement",
                "Carousel Copy",
                "Short Video Script",
              ].map((ct) => (
                <option key={ct} value={ct}>
                  {displayLabel(ct)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            {t("customer.text.412")}
          </label>
          <input
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            className="elevated-card mt-1.5 w-full rounded-xl px-3.5 py-2 text-sm font-semibold"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            {t("customer.text.413")}
          </label>
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="elevated-card mt-1.5 w-full rounded-xl p-3 text-xs leading-relaxed"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.414")}
            </label>
            <select
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              className="elevated-card mt-1 w-full rounded-xl px-2.5 py-2 text-xs font-semibold"
            >
              {[
                "Professional & Visionary",
                "Authoritative",
                "Conversational",
                "Energetic & Bold",
                "Educational",
              ].map((t) => (
                <option key={t} value={t}>
                  {displayLabel(t)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.420")}
            </label>
            <select
              value={language}
              onChange={(e) => {
                const selected = MEDIA_LANGUAGES.find(option => option === e.target.value);
                if (selected) setLanguage(selected);
              }}
              className="elevated-card mt-1 w-full rounded-xl px-2.5 py-2 text-xs font-semibold"
            >
              {MEDIA_LANGUAGES.map((lang) => (
                <option key={lang} value={lang}>
                  {displayLabel(lang)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.426")}
            </label>
            <select
              value={length}
              onChange={(e) => setLength(e.target.value)}
              className="elevated-card mt-1 w-full rounded-xl px-2.5 py-2 text-xs font-semibold"
            >
              {["Short", "Medium", "Long-Form"].map((l) => (
                <option key={l} value={l}>
                  {displayLabel(l)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.430")}
            </label>
            <input
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              className="elevated-card mt-1 w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.431")}
            </label>
            <input
              value={audience}
              onChange={(e) => setAudience(e.target.value)}
              className="elevated-card mt-1 w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.432")}
            </label>
            <input
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              className="elevated-card mt-1 w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.text.433")}
            </label>
            <input
              value={cta}
              onChange={(e) => setCta(e.target.value)}
              className="elevated-card mt-1 w-full rounded-xl px-3 py-2 text-xs"
            />
          </div>
        </div>

        {/* Target Social Platforms */}
        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            {t("customer.text.434")}
          </label>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {Object.values(SOCIAL_PLATFORM_SPECS).map((p) => {
              const selected = selectedPlatforms.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => togglePlatform(p.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-all ${
                    selected
                      ? "bg-violet-600 text-white shadow-md shadow-violet-600/20"
                      : "elevated-card text-[var(--text-secondary)]"
                  }`}
                >
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>

        <fieldset className="space-y-2 rounded-2xl border border-[var(--border-subtle)] p-4">
          <legend className="px-2 text-sm font-bold">{t("customer.mediaDraft.choose")}</legend>
          <div className="flex flex-wrap gap-3">
            {([["none", t("customer.text.285")], ["image", t("customer.text.286")], ["video", t("customer.text.287")], ["gif", t("customer.text.288")]] as const).map(([kind, label]) => (
              <label key={kind} className="cursor-pointer text-sm"><input type="radio" name="studio-generation-media" checked={(automaticMedia?.kind || "none") === kind} disabled={generating || !!mediaDraft || !!pendingMediaRequest || (!videoGeneration && (kind === "video" || kind === "gif"))} onChange={() => setAutomaticMedia(kind === "none" ? null : { kind })} className="mr-2" />{label}</label>
            ))}
          </div>
          <p className="text-xs text-[var(--text-secondary)]">{t("customer.mediaDraft.explanation")}</p>
          {videoGeneration && automaticMedia?.kind === "video" && <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label={t("customer.mediaDraft.duration")}>
            <span className="text-xs font-bold">{t("customer.mediaDraft.duration")}</span>
            {([5, 10] as const).map(seconds => <label key={seconds} className="cursor-pointer text-xs"><input type="radio" name="studio-video-duration" data-duration={seconds} checked={(automaticMedia.duration ?? 5) === seconds} disabled={generating || !!mediaDraft || !!pendingMediaRequest} onChange={() => setAutomaticMedia({ ...automaticMedia, duration: seconds })} className="mr-1.5" />{t("customer.mediaDraft.durationOption", { seconds, credits: 120 * (seconds / 5) })}</label>)}
          </div>}
          {videoGeneration && automaticMedia?.kind === "video" && <label className="flex items-start gap-2 text-xs"><input type="checkbox" data-end-card checked={endCard} disabled={generating || !!mediaDraft || !!pendingMediaRequest} onChange={event => setEndCard(event.target.checked)} className="mt-0.5" /><span><span className="font-bold">{t("customer.mediaDraft.endCard")}</span> {t("customer.mediaDraft.endCardHint")}</span></label>}
          {videoGeneration && automaticMedia && automaticMedia.kind !== "image" && <p className="text-xs text-[var(--text-secondary)]" data-video-direction>{t("customer.mediaDraft.videoDirection")}</p>}
          {!videoGeneration && <p className="text-xs text-amber-400" data-video-unavailable>{t(videoNeedsPaidPlan ? "customer.mediaDraft.videoNeedsPlan" : "customer.mediaDraft.videoNeedsManaged")}</p>}
          {selectedPlatforms.includes("facebook") && automaticMedia && automaticMedia.kind !== "image" && <p role="status" className="text-xs text-amber-400">{t("customer.mediaDraft.facebookUnsupported")}</p>}
        </fieldset>
        {mediaMessage && <p role="status" className="text-sm">{mediaMessage}</p>}
        {mediaIds.length > 0 && <div className="space-y-1.5" data-attachments>
          <p className="text-xs font-bold">{t("customer.mediaDraft.attached")}</p>
          {mediaIds.map(id => { const asset = mediaAssets.find(item => item.id === id); return <div key={id} className="elevated-card flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs" data-attachment={id}>
            <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 font-bold text-violet-300">{asset ? t(`customer.status.${asset.assetType}`) : "…"}</span>
            <span className="min-w-0 flex-1 truncate">{asset?.title || `#${id}`}</span>
            <button type="button" onClick={() => setMediaIds(ids => ids.filter(item => item !== id))} disabled={!!mediaDraft} aria-label={t("customer.mediaDraft.remove")} title={t("customer.mediaDraft.remove")} className="rounded-full p-1 hover:bg-rose-500/20 hover:text-rose-400 disabled:opacity-40"><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
          </div>; })}
        </div>}
        {pendingMediaRequest && <button type="button" disabled={generating} onClick={async () => { setGenerating(true); try { await startMediaDraft(pendingMediaRequest); } finally { setGenerating(false); } }} className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-bold">{t("customer.mediaDraft.retry")}</button>}
        <button
          type="button"
          disabled={generating || !!mediaDraft || !!pendingMediaRequest}
          onClick={handleGenerate}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-cyan-500 py-3.5 text-sm font-extrabold text-white shadow-xl shadow-violet-600/25 transition-all hover:opacity-95 disabled:opacity-60"
        >
          {generating ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Wand2 className="h-4 w-4" />
          )}
          {t("customer.text.436")}
        </button>
      </div>

      {/* Right Platform Editor + Realistic Preview + Publishing Lifecycle */}
      <div className="space-y-6 xl:col-span-7">
        <details className="surface-card rounded-2xl p-4">
          <summary className="cursor-pointer text-sm font-semibold">{t("customer.text.437")}</summary>
          <PostMediaPicker uploadOnly selected={mediaIds} onChange={setMediaIds} onAssets={setMediaAssets} />
        </details>
        <div className="surface-card rounded-3xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
            <div className="flex flex-wrap gap-1.5">
              {selectedPlatforms.map((platId) => {
                const spec = SOCIAL_PLATFORM_SPECS[platId as SocialPlatformSpec["id"]];
                const isSelected = activeTab === platId;
                return (
                  <button
                    key={platId}
                    type="button"
                    onClick={() => setActiveTab(platId)}
                    className={`relative rounded-xl px-3.5 py-2 text-xs font-bold transition-colors ${
                      isSelected
                        ? "text-slate-950"
                        : "elevated-card text-[var(--text-secondary)]"
                    }`}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="studioPlatformTabPill"
                        transition={SPRING_SNAPPY}
                        className="absolute inset-0 rounded-xl bg-cyan-500"
                      />
                    )}
                    <span className="relative z-10">{spec?.name || platId.toUpperCase()}</span>
                  </button>
                );
              })}
            </div>

            <span
              className={`text-xs font-bold ${
                currentVariant.content.length > activeSpec.maxChars
                  ? "text-rose-400"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {formatNumber(currentVariant.content.length)} / {formatNumber(activeSpec.maxChars)} {t("customer.text.83")}
            </span>
          </div>

          {/* AI Editorial Transformation Toolbar */}
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-bold uppercase text-[var(--text-muted)]">
              {t("customer.text.440")}
            </span>
            {(
              [
                { id: "rewrite", label: t("customer.text.441"), icon: RefreshCw },
                { id: "improve", label: t("customer.text.442"), icon: Sparkles },
                { id: "shorten", label: t("customer.text.443"), icon: Scissors },
                { id: "expand", label: t("customer.text.444"), icon: Maximize2 },
                { id: "translate", label: t("customer.text.445"), icon: Languages },
                { id: "hashtags", label: t("customer.text.446"), icon: Hash },
                { id: "cta", label: t("customer.text.447"), icon: MousePointerClick },
              ] as const
            ).map((btn) => {
              const Icon = btn.icon;
              return (
                <button
                  key={btn.id}
                  type="button"
                  disabled={transforming}
                  onClick={() => handleTransform(btn.id)}
                  className="elevated-card inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors hover:border-violet-500/50 disabled:opacity-50"
                >
                  <Icon className="h-3 w-3 text-cyan-400" />
                  {btn.label}
                </button>
              );
            })}
          </div>

          {/* Editable Variant Textarea */}
          <textarea
            rows={7}
            value={currentVariant.content}
            onChange={(e) => {
              const val = e.target.value;
              setVariants((prev) => ({
                ...prev,
                [activeTab]: {
                  ...(prev[activeTab] || {
                    hashtags: [],
                    cta: "",
                    formatLabel: activeSpec.supportedFormats[0],
                  }),
                  content: val,
                  characterCount: val.length,
                },
              }));
            }}
            className="elevated-card mt-4 w-full rounded-2xl p-4 font-sans text-sm leading-relaxed focus:border-violet-500 focus:outline-none"
          />

          <div className="mt-3 flex flex-wrap gap-1.5">
            {(currentVariant.hashtags || []).map((tag) => (
              <span
                key={tag}
                className="rounded-lg bg-violet-500/15 px-2.5 py-1 text-xs font-semibold text-violet-300"
              >
                {tag}
              </span>
            ))}
          </div>
        </div>

        {/* Realistic Social Media Post Preview */}
        <div className="surface-card rounded-3xl p-6">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-[var(--text-muted)]">
              {t("customer.studio.preview", { platform: activeSpec.name, format: currentVariant.formatLabel })}
            </h3>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-bold text-emerald-400">
              <PulseStatusDot color="emerald" />
              {t("customer.text.450")}
            </span>
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2 }}
              className="elevated-card mx-auto mt-4 max-w-xl rounded-2xl p-5"
            >
            <div className="flex items-center gap-3">
              <div
                className="flex h-10 w-10 items-center justify-center rounded-full text-xs font-extrabold text-slate-950"
                style={{ backgroundColor: activeSpec.accentColor }}
              >
                {activeSpec.shortLabel}
              </div>
              <div>
                <div className="text-sm font-bold">
                  {brands.find((b) => b.id === brandId)?.name || t("customer.text.451")}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {t("customer.text.452")}
                </div>
              </div>
            </div>

            <p className="mt-4 whitespace-pre-wrap text-sm leading-relaxed">
              {currentVariant.content}
            </p>
            <div className="mt-3 space-y-3">{mediaAssets.filter(asset => mediaIds.includes(asset.id)).map(asset => <div key={asset.id} className="relative" data-attached-media={asset.id}>
              <MediaPreview asset={asset} />
              <button type="button" onClick={() => setMediaIds(ids => ids.filter(id => id !== asset.id))} aria-label={t("customer.mediaDraft.remove")} title={t("customer.mediaDraft.remove")} className="absolute right-2 top-2 rounded-full bg-black/70 p-1.5 text-white hover:bg-rose-600"><X className="h-4 w-4" aria-hidden="true" /></button>
            </div>)}</div>
            {currentVariant.hashtags?.length > 0 && (
              <p className="mt-2 text-xs font-semibold text-cyan-400">
                {currentVariant.hashtags.join(" ")}
              </p>
            )}

            <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-xs text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1">
                <Heart className="h-3.5 w-3.5" /> {t("customer.text.453")}
              </span>
              <span className="inline-flex items-center gap-1">
                <MessageCircle className="h-3.5 w-3.5" /> {t("customer.text.454")}
              </span>
              <span className="inline-flex items-center gap-1">
                <Repeat2 className="h-3.5 w-3.5" /> {t("customer.text.455")}
              </span>
              <span className="inline-flex items-center gap-1">
                <Share className="h-3.5 w-3.5" /> {t("customer.text.456")}
              </span>
            </div>
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Scheduling & Lifecycle Action Bar */}
        <div className="surface-card rounded-3xl p-6">
          <h3 className="mb-3 font-bold">{t("customer.text.457")}</h3>
          {hasTikTok && <div className="mb-4"><TikTokPostControls key={tiktokTargetKey} brandId={brandId} media={mediaAssets} mediaIds={mediaIds}
            title={postTitle} caption={tiktokCaption(postBaseContent, variants.tiktok)} revision={tiktokRevision}
            onChange={options => setTikTokSelection(options ? { revision: tiktokRevision, options } : undefined)} /></div>}
          <AutomaticMediaSettings value={automaticMedia} onChange={setAutomaticMedia} disabled={generating || !!mediaDraft || !!pendingMediaRequest} />
          {hasTikTok && automaticMedia && <p role="status" className="mb-3 text-sm text-amber-400">{t("social.tiktok.scheduleNeedsReadyMedia")}</p>}
          <label className="mb-3 block text-sm">{isTeamWorkspace ? t("customer.text.458") : t("customer.text.459")}
            <select disabled={teamReviewRequired} value={requiresApproval ? "review" : "automatic"} onChange={event => setRequiresApproval(event.target.value === "review")} className="elevated-card mt-2 w-full rounded-xl p-3">
              <option value="automatic">{t("customer.text.460")}</option>
              <option value="review">{isTeamWorkspace ? t("customer.text.461") : t("customer.text.462")}</option>
            </select>
          </label>
          <label className="mb-3 block text-sm"><input type="checkbox" checked={notifyOnPublish} onChange={event => setNotifyOnPublish(event.target.checked)} className="mr-2" />{t("customer.text.463")}</label>
          <p className="mb-4 text-xs text-[var(--text-secondary)]">{t("customer.text.464")}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t("customer.text.465")}
              </label>
              <ScheduleFields value={scheduledAt} onChange={setScheduledAt} />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t("customer.text.466")}
              </label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="elevated-card mt-1.5 w-full rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                {!["America/Montevideo", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Tokyo"].includes(timezone) && <option value={timezone}>{timezone}</option>}
                <option value="America/Montevideo">America/Montevideo (UTC−3)</option>
                <option value="America/New_York">America/New_York (EST/EDT)</option>
                <option value="America/Los_Angeles">America/Los_Angeles (PST/PDT)</option>
                <option value="Europe/London">Europe/London (GMT/BST)</option>
                <option value="Europe/Paris">Europe/Paris (CET)</option>
                <option value="Asia/Tokyo">Asia/Tokyo (JST)</option>
              </select>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={saving || generating || !!mediaDraft || !!pendingMediaRequest}
              onClick={() => handleSavePost("draft")}
              className="elevated-card inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold hover:border-violet-500/40"
            >
              <Save className="h-3.5 w-3.5" /> {t("customer.text.473")}
            </button>

            {isTeamWorkspace && <button
              type="button"
              disabled={saving || generating || !!mediaDraft || !!pendingMediaRequest || (hasTikTok && (!tiktokOptions || !!automaticMedia))}
              onClick={() => handleSavePost("pending_approval")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/20 px-4 py-2.5 text-xs font-bold text-amber-300 hover:bg-amber-500/30"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> {t("customer.text.474")}
            </button>}

            <button
              type="button"
              disabled={saving || generating || !!mediaDraft || !!pendingMediaRequest || (hasTikTok && (!tiktokOptions || !!automaticMedia))}
              onClick={() => handleSavePost(requiresApproval ? "pending_approval" : "scheduled")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-bold text-white shadow-lg"
            >
              <CalendarClock className="h-3.5 w-3.5" /> {requiresApproval ? (isTeamWorkspace ? t("customer.text.475") : t("customer.text.476")) : t("customer.text.477")}
            </button>

            <span title={hasTikTok && !tiktokOptions ? t("social.tiktok.reviewRequired") : undefined}>
              <button
                type="button"
                disabled={saving || generating || !!pendingMediaRequest || (hasTikTok && !tiktokOptions)}
                aria-label={hasTikTok && !tiktokOptions ? `${t("customer.text.478")}: ${t("social.tiktok.reviewRequired")}` : undefined}
                onClick={() => handleSavePost("published")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-5 py-2.5 text-xs font-bold text-slate-950 shadow-lg"
              >
                {hasTikTok && !tiktokOptions ? <Ban className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />} {t("customer.text.478")}
              </button>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
