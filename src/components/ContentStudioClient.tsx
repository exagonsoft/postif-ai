"use client";

import { useAppLanguage } from "@/i18n/provider";
import React, { useCallback, useEffect, useRef, useState } from "react";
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
import { checkPublication, retryPublication } from "@/lib/publication-client";
import { destinationState, type PublicationResult } from "@/lib/publication-view";
import type { AutomaticMedia } from "./AutomaticMediaSettings";
import { destinationAccounts, type DestinationAccount } from "./DestinationAccounts";
import { StudioOutcome, type StudioOutcomeState } from "./StudioOutcome";
import { StudioPublishPanel } from "./StudioPublishPanel";
import { StudioSubmitDialog, type StudioAction, type StudioSubmission } from "./StudioSubmitDialog";
import { StudioGenerationDialog, type StudioRun } from "./StudioGenerationDialog";
import { StudioStepIndicator, type StudioStep } from "./StudioStepIndicator";
import {
  ArrowLeft,
  ArrowRight,
  Wand2,
  Sparkles,
  RefreshCw,
  Scissors,
  Maximize2,
  Languages,
  Hash,
  MousePointerClick,
  Heart,
  MessageCircle,
  Repeat2,
  Share,
  X,
} from "lucide-react";

/** The media check stops, and offers to check again, after this many failed requests in a row or this long waiting. */
const MAX_FAILED_CHECKS = 6;
const MAX_MEDIA_WAIT_MS = 20 * 60 * 1000;

interface BrandOption {
  id: number;
  name: string;
  tone: string;
  targetAudience: string;
  suggestedHashtags: string[];
  /** Offerings from the brand profile, so a post can be about one of them without explaining it again. */
  offerings?: { id: string; name: string }[];
}

interface StudioProps {
  brands: BrandOption[];
  defaultBrandId: number;
  isTeamWorkspace: boolean;
  memberRole: string;
  /** Connected accounts of the workspace: where each brand's posts can go. */
  accounts?: DestinationAccount[];
  /** False when the workspace cannot generate video or GIFs (its own OpenAI key, or no video provider). */
  videoGeneration?: boolean;
  /** Free workspaces (including the trial) generate text and images; video and GIF need a paid plan. */
  videoNeedsPaidPlan?: boolean;
  /** A generation started earlier (before a reload or in another visit) that is still running. */
  pendingMediaDraft?: { postId: number; assetId: number; title: string } | null;
}

/** "Create another post" starts a clean Studio; the finished post stays in Posts. */
export function ContentStudioClient(props: StudioProps) {
  const [session, setSession] = useState(0);
  return <StudioSession key={session} {...props} pendingMediaDraft={session ? null : props.pendingMediaDraft} onRestart={() => setSession(session + 1)} />;
}

function StudioSession({
  brands,
  defaultBrandId,
  isTeamWorkspace,
  memberRole,
  videoGeneration = true,
  videoNeedsPaidPlan = false,
  pendingMediaDraft = null,
  accounts,
  onRestart,
}: StudioProps & { onRestart: () => void }) {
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
  // Step 1: media generated together with the text. The choice is kept, so going back shows what was asked for.
  const [generationMedia, setGenerationMedia] = useState<AutomaticMedia>(null);
  // Step 2: media created later, when the post is scheduled. Separate, so scheduling never repeats a finished generation.
  const [automaticMedia, setAutomaticMedia] = useState<AutomaticMedia>(null);
  // `resumed` holds the post title when the generation was picked up from an earlier visit: its result belongs to that
  // saved draft, not to whatever is being edited now.
  const [mediaDraft, setMediaDraft] = useState<{ postId: number; assetId: number; resumed?: string } | null>(
    pendingMediaDraft ? { postId: pendingMediaDraft.postId, assetId: pendingMediaDraft.assetId, resumed: pendingMediaDraft.title } : null);
  const [checkStopped, setCheckStopped] = useState(false);
  const [draftId, setDraftId] = useState<number | null>(null);
  // Saved draft whose media failed: a new attempt goes into it instead of creating a second post.
  const [failedDraftId, setFailedDraftId] = useState<number | null>(null);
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

  const [step, setStep] = useState<StudioStep>("setup");
  // The generation in progress, or the one that stopped with an error. Null when there is nothing to finish.
  const [run, setRun] = useState<StudioRun | null>(null);
  const generating = !!run && !run.error;
  const failRun = useCallback((error: string) => setRun(current => current && { ...current, error }), []);
  // State updates arrive after a render; the ref stops a second click in the same moment.
  const busy = useRef(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const shownStep = useRef<string>(step);
  const [transforming, setTransforming] = useState(false);
  // Step 2's action is only a choice until it is confirmed. The submission is the confirmed request in progress.
  const [action, setAction] = useState<StudioAction | null>(null);
  const [submission, setSubmission] = useState<StudioSubmission | null>(null);
  const [outcome, setOutcome] = useState<StudioOutcomeState | null>(null);
  const [draftSaved, setDraftSaved] = useState<{ postId: number; content: string } | null>(null);
  const [accountIds, setAccountIds] = useState<number[]>([]);
  const [lastExecutionBadge, setLastExecutionBadge] = useState<string>("");
  const [requestAi] = useState(createIdempotentFetcher);

  const screen = outcome ? "outcome" : step;
  useEffect(() => {
    if (shownStep.current === screen) return;
    shownStep.current = screen;
    workspaceRef.current?.focus({ preventScroll: true });
    workspaceRef.current?.scrollIntoView?.({ block: "start" });
  }, [screen]);

  /** Last stage: the finished file is loaded before Step 2 opens, so its previews never start empty. */
  const attachMedia = useCallback(async (assetId: number) => {
    setRun(current => current && { ...current, stage: "attach", assetId, error: undefined, dismissed: false });
    try {
      const response = await fetch("/api/media", { cache: "no-store" });
      const data = await response.json();
      const assets: PostMedia[] = response.ok ? data.assets : [];
      if (!assets.some(asset => asset.id === assetId && asset.generationStatus === "ready")) throw new Error();
      setMediaAssets(assets);
      setMediaMessage(t("customer.mediaDraft.ready"));
      setRun(null);
      setStep("review");
    } catch {
      failRun(t("studioFlow.attachFailed"));
    }
  }, [failRun, t, setMediaAssets]);

  useEffect(() => {
    if (!mediaDraft) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let failedChecks = 0;
    const startedAt = Date.now();
    const { resumed } = mediaDraft;
    // A resumed generation belongs to an earlier post: it reports in the workspace and never opens the dialog.
    const report = (message: string) => resumed ? setMediaMessage(message) : failRun(message);
    const check = async () => {
      let continuePolling = true;
      try {
        const response = await fetch("/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "advance_media_draft", postId: mediaDraft.postId }) });
        const data = await response.json();
        if (!active) return;
        if (response.status === 404) {
          // The draft was deleted: there is nothing left to wait for.
          continuePolling = false;
          if (!resumed) setDraftId(null);
          setMediaDraft(null);
          throw new Error(data.error || t("customer.mediaDraft.notFound"));
        }
        if (!response.ok) {
          if (response.status < 500) continuePolling = false;
          throw new Error(data.error || t("customer.mediaDraft.checkFailed"));
        }
        const post = data.post;
        if (!post) throw new Error(t("customer.mediaDraft.notFound"));
        failedChecks = 0;
        if (post.status === "waiting_media") {
          if (Date.now() - startedAt > MAX_MEDIA_WAIT_MS) {
            continuePolling = false;
            setCheckStopped(true);
            report(t("studioFlow.timedOut"));
          }
          return;
        }
        continuePolling = false;
        setMediaDraft(null);
        if (post.status === "draft" && post.mediaIds.includes(mediaDraft.assetId)) {
          if (resumed) setMediaMessage(t("customer.mediaDraft.resumedReady", { title: resumed }));
          else {
            setMediaIds(post.mediaIds);
            setGeneratedIds((ids) => [...ids, mediaDraft.assetId]);
            void attachMedia(mediaDraft.assetId);
          }
        } else if (["publishing", "published", "failed"].includes(post.status)) {
          setMediaMessage("");
          if (!resumed) { setRun(null); setStep("review"); }
        } else {
          if (!resumed) setFailedDraftId(post.status === "media_failed" ? post.id : null);
          report(post.approvalNote || t("customer.mediaDraft.failed"));
        }
        router.refresh();
      } catch (error) {
        if (!active) return;
        // Brief interruptions are retried quietly; the generation continues on the server meanwhile.
        if (continuePolling && ++failedChecks < MAX_FAILED_CHECKS) return;
        continuePolling = false;
        setCheckStopped(true);
        report(error instanceof Error && error.message ? error.message : t("customer.mediaDraft.checkFailed"));
      } finally {
        if (active && continuePolling) timer = setTimeout(() => void check(), 5000);
      }
    };
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [mediaDraft, router, t, failRun, attachMedia]);

  /** Follows the same generation again; it never starts or charges another one. */
  const checkAgain = () => {
    setCheckStopped(false);
    if (mediaDraft?.resumed) setMediaMessage(t("customer.mediaDraft.resuming", { title: mediaDraft.resumed }));
    setMediaDraft(current => current && { ...current });
  };

  const mediaPayload = (media: NonNullable<AutomaticMedia>, text: Record<string, PlatformVariant>, baseContent: string) => JSON.stringify({
    action: "create_media_draft", ...(failedDraftId ? { postId: failedDraftId } : {}), brandId, title: topic.trim() || prompt.trim().slice(0, 100) || t("customer.text.386"),
    topic, baseContent, contentType, tone, platforms: selectedPlatforms,
    variants: text, mediaIds: mediaIds.filter(id => !generatedIds.includes(id)), automaticMedia: withBrief(media), mediaLanguage: language, requiresApproval, notifyOnPublish, timezone,
  });

  const startMediaDraft = async (payload: string, kind: NonNullable<StudioRun["kind"]>) => {
    setPendingMediaRequest(payload);
    setRun({ kind, stage: "request" });
    try {
      const response = await requestAi("/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: payload });
      const data = await response.json();
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500) setPendingMediaRequest(null);
        // The failed draft was deleted, or changed elsewhere: another attempt needs a new one.
        if ([404, 412].includes(response.status)) { setFailedDraftId(null); setDraftId(null); }
        throw new Error(data.error || t("customer.mediaDraft.failed"));
      }
      setPendingMediaRequest(null);
      setDraftId(data.post.id);
      setFailedDraftId(null);
      setAutomaticMedia(null);
      if (data.post.status === "draft" && data.post.mediaIds.includes(data.mediaAssetId)) {
        setMediaIds(data.post.mediaIds);
        setGeneratedIds((ids) => [...ids, data.mediaAssetId]);
        await attachMedia(data.mediaAssetId);
      } else if (data.post.status === "waiting_media" && data.post.automaticMediaId) {
        setRun({ kind, stage: "media" });
        setCheckStopped(false);
        setMediaDraft({ postId: data.post.id, assetId: data.post.automaticMediaId });
      } else {
        if (data.post.status === "media_failed") setFailedDraftId(data.post.id);
        setRun({ kind, stage: "media", error: data.post.approvalNote || t("customer.mediaDraft.failed") });
      }
      router.refresh();
    } catch (error) {
      failRun(`${t("customer.mediaDraft.notQueued")} ${error instanceof Error ? error.message : t("customer.mediaDraft.failed")}`);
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
    if (busy.current || generating || mediaDraft || pendingMediaRequest) return;
    if (!topic.trim() && !prompt.trim()) {
      toast(t("customer.text.368"), t("customer.text.369"), "error");
      return;
    }
    if (selectedPlatforms.length === 0) {
      toast(t("customer.text.370"), t("customer.text.371"), "error");
      return;
    }
    busy.current = true;
    setRun({ kind: generationMedia?.kind ?? null, stage: generationMedia ? "check" : "text" });
    try {
      if (generationMedia) {
        const check = await fetch(`/api/media/generate?kind=${encodeURIComponent(generationMedia.kind)}&brandId=${brandId}&duration=${generationMedia.duration ?? 5}`, { cache: "no-store" });
        const readiness = await check.json();
        if (!check.ok) throw new Error(readiness.error || t("customer.mediaDraft.failed"));
        setRun({ kind: generationMedia.kind, stage: "text" });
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
        failRun(data.error || t("customer.text.374"));
        return;
      }
      setVariants(data.variants);
      if (!selectedPlatforms.includes(activeTab)) {
        setActiveTab(selectedPlatforms[0]);
      }
      setLastExecutionBadge(
        t("customer.executionBadge", { source: data.meta.executionSource, model: data.meta.model, count: formatNumber(data.meta.creditsCharged) })
      );
      // New text is a new draft, except when the last one is still waiting for media that failed.
      setDraftId(failedDraftId);
      setMediaMessage("");
      if (generationMedia) {
        await startMediaDraft(mediaPayload(generationMedia, data.variants, data.variants[selectedPlatforms[0]]?.content || data.baseContent), generationMedia.kind);
      } else {
        setRun(null);
        setStep("review");
        toast(t("customer.text.375"), t("customer.tailoredCopy", { count: formatNumber(selectedPlatforms.length) }));
      }
      router.refresh();
    } catch (error) {
      failRun(error instanceof Error ? error.message : t("customer.text.60"));
    } finally {
      busy.current = false;
    }
  };

  /** Repeats only the stage that failed; everything before it is kept. */
  const retryRun = async () => {
    if (!run?.error || busy.current) return;
    if (run.stage === "check" || run.stage === "text") return handleGenerate();
    busy.current = true;
    try {
      if (run.stage === "attach" && run.assetId) await attachMedia(run.assetId);
      else if (mediaDraft) {
        setRun({ ...run, error: undefined, dismissed: false });
        checkAgain();
      } else if (run.kind) {
        // An unconfirmed request is repeated exactly, with its idempotency key; a rejected or failed one uses the current text.
        const media = generationMedia ?? { kind: run.kind };
        await startMediaDraft(pendingMediaRequest ?? mediaPayload(media, variants, variants[selectedPlatforms[0]]?.content || prompt), pendingMediaRequest ? run.kind : media.kind);
      }
    } finally {
      busy.current = false;
    }
  };
  // While the media of this post may still be generating, Step 2 stays closed: the post is not complete.
  const mediaUnresolved = (!!mediaDraft && !mediaDraft.resumed) || !!pendingMediaRequest;
  const hasContent = Object.keys(variants).length > 0;
  const canOpenReview = !generating && !mediaUnresolved && selectedPlatforms.length > 0;
  const retryLabel = t(run?.stage === "media" && mediaDraft ? "studioFlow.checkAgain" : run?.stage === "media" ? "studioFlow.retryMedia" : "studioFlow.retry");
  const dismissRun = () => setRun(current => current && (current.stage === "check" || current.stage === "text" ? null : { ...current, dismissed: true }));
  const openStep = (next: StudioStep) => {
    if (next === "review" && !canOpenReview) {
      if (selectedPlatforms.length === 0) toast(t("customer.text.370"), t("customer.text.371"), "error");
      return;
    }
    // TikTok consent is given on screen, so leaving that screen asks for it again.
    if (next === "setup") { setTikTokSelection(undefined); if (!mediaDraft) setMediaMessage(""); }
    setStep(next);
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

  const chosenAccounts = accounts && destinationAccounts(accounts, brandId, selectedPlatforms, accountIds);
  // Existing media is reused as it is. Media can be left for later only when the post has none.
  const deferredMedia = action === "schedule" && !mediaIds.length ? automaticMedia : null;
  let scheduledISO: string | null = null;
  let scheduleError: string | null = null;
  if (action === "schedule") {
    try {
      scheduledISO = scheduledAt ? scheduleToISO(scheduledAt, timezone) : null;
      // A team can approve a post first and give it a date later.
      if (!scheduledISO && (!isTeamWorkspace || !requiresApproval || deferredMedia)) scheduleError = t("studioSubmit.dateRequired");
    } catch { scheduleError = t("studioSubmit.dateInvalid"); }
  }
  const draftContent = JSON.stringify([postTitle, variants, mediaIds, selectedPlatforms, brandId, chosenAccounts?.ids]);

  /** Follows one destination from its real request to its saved status. */
  const sendDestination = async (result: PublicationResult) => {
    if (destinationState(result.status) !== "pending") return result;
    const show = (next: PublicationResult) => setSubmission(current => current && { ...current, results: current.results.map(item => item.id === next.id ? next : item) });
    show({ ...result, status: "processing" });
    let latest = result;
    try { latest = (await checkPublication(result.id, t("publication.checkFailed"))).publication ?? result; }
    // The request was lost, not the publication: the results keep following it.
    catch { latest = { ...result, status: "processing" }; }
    show(latest);
    return latest;
  };

  /** Runs the chosen action. A repeated confirmation of the same content is the same request, so it cannot publish twice. */
  const confirmAction = async () => {
    if (!action || busy.current) return;
    if (selectedPlatforms.length === 0) {
      toast(t("customer.text.384"), t("customer.text.385"), "error");
      return;
    }
    if (action === "schedule" && scheduledISO && Date.parse(scheduledISO) <= Date.now()) {
      toast(t("customer.text.387"), t("studioSubmit.dateFuture"), "error");
      return;
    }
    busy.current = true;
    setDraftSaved(null);
    setSubmission({ kind: action, stage: "save", results: [] });
    const status = action === "draft" ? "draft" : action === "publish" ? "published" : requiresApproval ? "pending_approval" : "scheduled";
    try {
      const res = await requestAi("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: draftId ? "update" : "create",
          ...(draftId ? { postId: draftId } : {}),
          brandId,
          title: postTitle,
          topic,
          baseContent: postBaseContent,
          contentType,
          tone,
          status,
          ...(action === "publish" ? { deferPublishing: true } : {}),
          scheduledAt: scheduledISO,
          requiresApproval,
          notifyOnPublish,
          mediaIds,
          automaticMedia: deferredMedia ? withBrief(deferredMedia) : null,
          mediaLanguage: language,
          timezone,
          platforms: selectedPlatforms,
          variants,
          ...(chosenAccounts ? { accountIds: chosenAccounts.ids } : {}),
          ...(hasTikTok && action !== "draft" && tiktokOptions ? { tiktokOptions } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.code === "TIKTOK_OPTIONS" ? t("social.tiktok.reviewRequired") : data.error || t("customer.text.388"));
      const postId: number = data.post.id;
      setDraftId(postId);
      setFailedDraftId(null);
      setRun(null);
      setMediaMessage("");
      if (action === "publish") {
        setAutomaticMedia(null);
        const queued: PublicationResult[] = data.publishing ?? [];
        setSubmission({ kind: "publish", stage: "send", results: queued });
        const results = await Promise.all(queued.map(sendDestination));
        setOutcome({ kind: "publish", postId, results });
      } else if (action === "schedule") {
        setOutcome({ kind: "schedule", postId, status: data.post.status, scheduledAt: data.post.scheduledAt ?? scheduledISO, timezone, review: requiresApproval,
          destinations: selectedPlatforms.flatMap((platform): { platform: string; account: string | null }[] => {
            const row = chosenAccounts?.rows.find(item => item.platform === platform);
            const selected = platform === "tiktok" ? row?.options.filter(item => item.id === tiktokOptions?.accountId) : row?.selected;
            return selected?.length ? selected.map(item => ({ platform, account: item.accountName })) : [{ platform, account: null }];
          }) });
      } else {
        setDraftSaved({ postId, content: draftContent });
        toast(t("customer.text.61"), t("studioSubmit.draftSaved"));
      }
      setSubmission(null);
      router.refresh();
    } catch (error) {
      setSubmission(current => current && { ...current, error: error instanceof Error ? error.message : t("customer.text.400") });
    } finally {
      busy.current = false;
    }
  };

  /** Sends one failed destination again; the others are not part of the request. */
  const retryDestination = async (failed: PublicationResult) => {
    if (busy.current) return;
    busy.current = true;
    const original = { ...failed };
    setSubmission({ kind: "retry", stage: "send", results: [{ ...failed, status: "processing" }] });
    try {
      const { publication } = await retryPublication(failed.id, t("publication.retryFailed"));
      updateOutcome(publication ?? original);
      setSubmission(null);
      router.refresh();
    } catch (error) {
      setSubmission({ kind: "retry", stage: "send", results: [original], error: error instanceof Error ? error.message : t("publication.retryFailed") });
    } finally {
      busy.current = false;
    }
  };
  const updateOutcome = (result: PublicationResult) => setOutcome(current => current?.kind === "publish" ? { ...current, results: current.results.map(item => item.id === result.id ? result : item) } : current);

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
    <div ref={workspaceRef} tabIndex={-1} className="scroll-mt-20 space-y-6 outline-none">
      <StudioStepIndicator step={step} canOpenSetup={(!run || !!run.dismissed) && !submission && !outcome} canOpenReview={(!run || !!run.dismissed) && hasContent && canOpenReview} onSelect={openStep} />
      {run?.error && run.dismissed && <div role="status" data-run-notice className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
        <span className="min-w-0 flex-1 basis-60">{run.error}</span>
        <button type="button" onClick={() => void retryRun()} className="rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white">{retryLabel}</button>
      </div>}
      {mediaMessage && <div role="status" className="flex flex-wrap items-center gap-3 text-sm">
        <span>{mediaMessage}</span>
        {mediaDraft?.resumed && checkStopped && <button type="button" onClick={checkAgain} className="elevated-card rounded-xl px-3 py-1.5 text-xs font-bold">{t("studioFlow.checkAgain")}</button>}
      </div>}

      <div className="relative">
        {step === "setup" && <div inert={!!run && !run.dismissed} className="surface-card space-y-6 rounded-3xl p-5 sm:p-6 lg:p-8" data-studio-setup>
          <h2 className="text-base font-extrabold">{t("customer.text.402")}</h2>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t("customer.text.403")}
              </label>
              <select
                value={brandId}
                onChange={(e) => { setBrandId(Number(e.target.value)); setOfferingId(""); setAccountIds([]); }}
                className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs font-semibold"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            {brandOfferings.length > 0 && <div>
              <label htmlFor="studio-offering" className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{t("brandIntel.studio.offering")}</label>
              <select id="studio-offering" value={offeringId} onChange={(e) => setOfferingId(e.target.value)} className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs font-semibold">
                <option value="">{t("brandIntel.studio.wholeBrand")}</option>
                {brandOfferings.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </div>}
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
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t("customer.text.414")}
              </label>
              <select
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                className="elevated-card mt-1.5 w-full rounded-xl px-2.5 py-2 text-xs font-semibold"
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
                className="elevated-card mt-1.5 w-full rounded-xl px-2.5 py-2 text-xs font-semibold"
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
                className="elevated-card mt-1.5 w-full rounded-xl px-2.5 py-2 text-xs font-semibold"
              >
                {["Short", "Medium", "Long-Form"].map((l) => (
                  <option key={l} value={l}>
                    {displayLabel(l)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-x-6 gap-y-4 lg:grid-cols-2">
            <div className="space-y-4">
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
                  rows={7}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  className="elevated-card mt-1.5 w-full rounded-xl p-3 text-xs leading-relaxed"
                />
              </div>
            </div>
            <div className="grid content-start gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("customer.text.430")}
                </label>
                <input
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("customer.text.431")}
                </label>
                <input
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                  className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("customer.text.432")}
                </label>
                <input
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {t("customer.text.433")}
                </label>
                <input
                  value={cta}
                  onChange={(e) => setCta(e.target.value)}
                  className="elevated-card mt-1.5 w-full rounded-xl px-3 py-2 text-xs"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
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
              </div>
            </div>
          </div>

          <fieldset className="space-y-2 rounded-2xl border border-[var(--border-subtle)] p-4">
            <legend className="px-2 text-sm font-bold">{t("customer.mediaDraft.choose")}</legend>
            <div className="flex flex-wrap gap-3">
              {([["none", t("customer.text.285")], ["image", t("customer.text.286")], ["video", t("customer.text.287")], ["gif", t("customer.text.288")]] as const).map(([kind, label]) => (
                <label key={kind} className="cursor-pointer text-sm"><input type="radio" name="studio-generation-media" checked={(generationMedia?.kind || "none") === kind} disabled={generating || !!mediaDraft || !!pendingMediaRequest || (!videoGeneration && (kind === "video" || kind === "gif"))} onChange={() => setGenerationMedia(kind === "none" ? null : { kind })} className="mr-2" />{label}</label>
              ))}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">{t("customer.mediaDraft.explanation")}</p>
            {videoGeneration && generationMedia?.kind === "video" && <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label={t("customer.mediaDraft.duration")}>
              <span className="text-xs font-bold">{t("customer.mediaDraft.duration")}</span>
              {([5, 10] as const).map(seconds => <label key={seconds} className="cursor-pointer text-xs"><input type="radio" name="studio-video-duration" data-duration={seconds} checked={(generationMedia.duration ?? 5) === seconds} disabled={generating || !!mediaDraft || !!pendingMediaRequest} onChange={() => setGenerationMedia({ ...generationMedia, duration: seconds })} className="mr-1.5" />{t("customer.mediaDraft.durationOption", { seconds, credits: 120 * (seconds / 5) })}</label>)}
            </div>}
            {videoGeneration && generationMedia?.kind === "video" && <label className="flex items-start gap-2 text-xs"><input type="checkbox" data-end-card checked={endCard} disabled={generating || !!mediaDraft || !!pendingMediaRequest} onChange={event => setEndCard(event.target.checked)} className="mt-0.5" /><span><span className="font-bold">{t("customer.mediaDraft.endCard")}</span> {t("customer.mediaDraft.endCardHint")}</span></label>}
            {videoGeneration && generationMedia && generationMedia.kind !== "image" && <p className="text-xs text-[var(--text-secondary)]" data-video-direction>{t("customer.mediaDraft.videoDirection")}</p>}
            {!videoGeneration && <p className="text-xs text-amber-400" data-video-unavailable>{t(videoNeedsPaidPlan ? "customer.mediaDraft.videoNeedsPlan" : "customer.mediaDraft.videoNeedsManaged")}</p>}
            {selectedPlatforms.includes("facebook") && generationMedia && generationMedia.kind !== "image" && <p role="status" className="text-xs text-amber-400">{t("customer.mediaDraft.facebookUnsupported")}</p>}
          </fieldset>

          <div className="flex flex-col-reverse gap-3 border-t border-[var(--border-subtle)] pt-5 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              data-studio-skip
              disabled={generating || mediaUnresolved}
              onClick={() => openStep("review")}
              className="inline-flex items-center justify-center gap-1.5 rounded-2xl px-4 py-3 text-xs font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              {hasContent ? t("studioFlow.toReview") : t("studioFlow.withoutAi")} <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={generating || !!mediaDraft || !!pendingMediaRequest}
              onClick={handleGenerate}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-cyan-500 px-8 py-3.5 text-sm font-extrabold text-white shadow-xl shadow-violet-600/25 transition-all hover:opacity-95 disabled:opacity-60 sm:w-auto"
            >
              <Wand2 className="h-4 w-4" />
              {t("customer.text.436")}
            </button>
          </div>
        </div>}

        {outcome && <div inert={!!submission}><StudioOutcome outcome={outcome} canPublish={memberRole !== "viewer"} canRetry={["owner", "admin", "approver"].includes(memberRole)}
          onRetry={result => void retryDestination(result)} onChange={updateOutcome} onNew={onRestart}
          onEdit={() => { setTikTokSelection(undefined); setAction(outcome.kind); setOutcome(null); }} /></div>}

        {step === "review" && !outcome && <div inert={(!!run && !run.dismissed) || !!submission} className="space-y-6" data-studio-review>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" data-studio-back disabled={generating} onClick={() => openStep("setup")} className="elevated-card inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold hover:border-violet-500/40">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> {t("studioFlow.back")}
            </button>
            {lastExecutionBadge && (
              <span className="rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                {lastExecutionBadge}
              </span>
            )}
          </div>
          <div className="grid items-start gap-6 xl:grid-cols-12">
            <div className="min-w-0 space-y-6 xl:col-span-7">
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
              {mediaIds.length > 0 && <div className="space-y-1.5" data-attachments>
                <p className="text-xs font-bold">{t("customer.mediaDraft.attached")}</p>
                {mediaIds.map(id => { const asset = mediaAssets.find(item => item.id === id); return <div key={id} className="elevated-card flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs" data-attachment={id}>
                  <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 font-bold text-violet-300">{asset ? t(`customer.status.${asset.assetType}`) : "…"}</span>
                  <span className="min-w-0 flex-1 truncate">{asset?.title || `#${id}`}</span>
                  <button type="button" onClick={() => setMediaIds(ids => ids.filter(item => item !== id))} disabled={!!mediaDraft} aria-label={t("customer.mediaDraft.remove")} title={t("customer.mediaDraft.remove")} className="rounded-full p-1 hover:bg-rose-500/20 hover:text-rose-400 disabled:opacity-40"><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
                </div>; })}
              </div>}
              <details className="surface-card rounded-2xl p-4">
                <summary className="cursor-pointer text-sm font-semibold">{t("customer.text.437")}</summary>
                <PostMediaPicker uploadOnly selected={mediaIds} onChange={setMediaIds} onAssets={setMediaAssets} />
              </details>
            </div>
            <div className="min-w-0 xl:col-span-5">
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
            </div>
          </div>
          <StudioPublishPanel action={action} onConfirm={() => void confirmAction()} blocked={generating || mediaUnresolved || !!submission}
            onAction={next => { if (next === "draft") setTikTokSelection(undefined); setDraftSaved(null); setAction(next); }}
            draftSaved={draftSaved?.content === draftContent ? draftSaved.postId : null}
            brandId={brandId} platforms={selectedPlatforms} accounts={accounts} accountIds={accountIds} onAccounts={setAccountIds}
            tiktokReady={!hasTikTok || !!tiktokOptions}
            tiktokControls={hasTikTok && <TikTokPostControls key={tiktokTargetKey} brandId={brandId} media={mediaAssets} mediaIds={mediaIds}
              title={postTitle} caption={tiktokCaption(postBaseContent, variants.tiktok)} revision={tiktokRevision}
              onChange={options => setTikTokSelection(options ? { revision: tiktokRevision, options } : undefined)} />}
            hasMedia={mediaIds.length > 0} automaticMedia={automaticMedia} onAutomaticMedia={setAutomaticMedia}
            isTeamWorkspace={isTeamWorkspace} teamReviewRequired={teamReviewRequired} requiresApproval={requiresApproval} onRequiresApproval={setRequiresApproval}
            notifyOnPublish={notifyOnPublish} onNotifyOnPublish={setNotifyOnPublish}
            scheduledAt={scheduledAt} onScheduledAt={setScheduledAt} scheduleError={scheduleError} timezone={timezone} onTimezone={setTimezone} />
        </div>}

        {run && !run.dismissed && <StudioGenerationDialog run={run} retryLabel={retryLabel} chargesAgain={run.stage === "media" && !mediaDraft}
          onRetry={() => void retryRun()} onBack={() => { dismissRun(); openStep("setup"); }}
          onContinue={run.kind && !["check", "text"].includes(run.stage) && !mediaUnresolved ? () => { dismissRun(); openStep("review"); } : undefined} />}
        {submission && <StudioSubmitDialog submission={submission} onBack={() => setSubmission(null)}
          onRetry={() => { if (submission.kind === "retry") void retryDestination(submission.results[0]); else void confirmAction(); }} />}
      </div>
    </div>
  );
}
