import assert from "node:assert/strict";
import { test } from "node:test";
import "./register-ts.mjs";
const { hasCurrentTikTokConsent, issueTikTokCreatorProof, queryTikTokCreatorInfo, validateTikTokConsent } = await import("../src/lib/tiktok-post-options.ts");

process.env.ENCRYPTION_SECRET = "tiktok-test-encryption-secret-not-for-production";
const owner = 42;
const account = { id: 8, externalAccountId: "creator-external" };
const post = { workspaceId: 1, brandId: 2, title: "Video title", baseContent: "Base", platforms: ["tiktok"], variants: { tiktok: { content: "Caption", hashtags: ["#one"] } }, mediaIds: [9] };
const asset = { id: 9, workspaceId: 1, mimeType: "video/mp4", assetType: "video", storageKey: "test/video.mp4", generationStatus: "ready" };
const creator = { creatorUsername: "test", creatorNickname: "Test Creator", privacyLevelOptions: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"], commentDisabled: true, duetDisabled: false, stitchDisabled: true, maxVideoPostDurationSec: 60 };
function input(mode = "direct", overrides = {}) {
  const creatorProof = issueTikTokCreatorProof({
    ...creator, mode, workspaceId: 1, brandId: 2, userId: owner, accountId: account.id, externalAccountId: account.externalAccountId,
    duration: mode === "direct" ? 30 : null, ...overrides,
  }, [9], [asset]);
  return { mode, creatorProof, accountId: account.id, privacyLevel: mode === "direct" ? "SELF_ONLY" : null, allowComment: false,
    allowDuet: false, allowStitch: false, brandOrganic: false, brandContent: false, aiGenerated: false, consent: true };
}

test("creator query fetches current settings and does not expose provider details on a cap error", async () => {
  const info = await queryTikTokCreatorInfo("mock-token", async (url, options) => {
    assert.match(url, /\/creator_info\/query\/$/);
    assert.equal(options.headers.Authorization, "Bearer mock-token");
    assert.equal(options.cache, "no-store");
    return Response.json({ error: { code: "ok" }, data: {
      creator_username: "test", creator_nickname: "Test Creator", privacy_level_options: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"],
      comment_disabled: true, duet_disabled: false, stitch_disabled: true, max_video_post_duration_sec: 60,
    } });
  });
  assert.deepEqual(info, creator);
  await assert.rejects(queryTikTokCreatorInfo("mock-token", async () => Response.json({
    error: { code: "spam_risk_too_many_posts", message: "do not leak", log_id: "do-not-leak" },
  })), error => error.code === "limited" && error.status === 429 && !error.message.includes("leak"));
});

test("requires explicit allowed privacy, interactions, disclosures and trusted duration in direct mode", () => {
  for (const invalid of [{ privacyLevel: null }, { privacyLevel: "FOLLOWER_OF_CREATOR" }, { allowComment: true }, { brandContent: true }]) {
    assert.throws(() => validateTikTokConsent(post, account, [asset], owner, { ...input(), ...invalid }), /valid TikTok privacy/);
  }
  assert.throws(() => validateTikTokConsent(post, account, [asset], owner, input("direct", { duration: 61 })), /Review the video/);
  assert.throws(() => validateTikTokConsent(post, account, [asset], owner, input("direct", { maxVideoPostDurationSec: 0 })), /Review the video/);
  const options = validateTikTokConsent(post, account, [asset], owner, { ...input(), allowDuet: true });
  assert.equal(options.allowDuet, true);
  assert.equal(options.consentedBy, owner);
  assert.equal("creatorProof" in options, false);
});

test("creator info can omit the video limit for photo posts", async () => {
  const info = await queryTikTokCreatorInfo("mock-token", async () => Response.json({
    error: { code: "ok" }, data: { creator_username: "test", creator_nickname: "Test", privacy_level_options: ["SELF_ONLY"],
      comment_disabled: false, duet_disabled: false, stitch_disabled: false },
  }));
  assert.equal(info.maxVideoPostDurationSec, 0);
});

test("generated media requires direct AI disclosure but inbox consent is independent", () => {
  const generated = { ...asset, generationStartedAt: new Date() };
  const selection = mode => ({ ...input(mode), creatorProof: issueTikTokCreatorProof({
    ...creator, mode, workspaceId: 1, brandId: 2, userId: owner, accountId: account.id, externalAccountId: account.externalAccountId,
    duration: mode === "direct" ? 30 : null,
  }, [9], [generated]) });
  assert.throws(() => validateTikTokConsent(post, account, [generated], owner, selection("direct")), /Disclose AI-generated media/);
  assert.equal(validateTikTokConsent(post, account, [generated], owner, { ...selection("direct"), aiGenerated: true }).aiGenerated, true);
  assert.equal(validateTikTokConsent(post, account, [generated], owner, selection("inbox")).mode, "inbox");
});

test("rejects a proof reused across accounts, workspaces, viewers, media and modes", () => {
  const selection = input();
  assert.throws(() => validateTikTokConsent(post, account, [asset], owner + 1, selection), /Reload/);
  assert.throws(() => validateTikTokConsent(post, { ...account, externalAccountId: "another" }, [asset], owner, selection), /Reload/);
  assert.throws(() => validateTikTokConsent({ ...post, workspaceId: 2 }, account, [{ ...asset, workspaceId: 2 }], owner, selection), /Reload/);
  assert.throws(() => validateTikTokConsent(post, account, [{ ...asset, storageKey: "new.mp4" }], owner, selection), /Reload/);
  assert.throws(() => validateTikTokConsent(post, account, [asset], owner, { ...selection, mode: "inbox" }), /Reload/);
});

test("stored consent is invalidated by changes to content, media, options or destination", () => {
  const saved = { ...post, tiktokOptions: validateTikTokConsent(post, account, [asset], owner, input()) };
  assert.equal(hasCurrentTikTokConsent(saved, account, [asset]), true);
  assert.equal(hasCurrentTikTokConsent({ ...saved, baseContent: "Different" }, account, [asset]), false);
  assert.equal(hasCurrentTikTokConsent({ ...saved, variants: { tiktok: { content: "Other caption", hashtags: [] } } }, account, [asset]), false);
  assert.equal(hasCurrentTikTokConsent({ ...saved, tiktokOptions: { ...saved.tiktokOptions, allowDuet: true } }, account, [asset]), false);
  assert.equal(hasCurrentTikTokConsent(saved, account, [{ ...asset, storageKey: "new.mp4" }]), false);
  assert.equal(hasCurrentTikTokConsent(saved, { ...account, id: account.id + 1 }, [asset]), false);
  assert.equal(hasCurrentTikTokConsent(post, account, [asset]), false);
});

test("inbox needs consent but not direct-post privacy, interactions, or duration", () => {
  const selection = input("inbox", { privacyLevelOptions: [], maxVideoPostDurationSec: null });
  assert.equal(validateTikTokConsent(post, account, [asset], owner, selection).privacyLevel, null);
  assert.throws(() => validateTikTokConsent(post, account, [asset], owner, { ...selection, privacyLevel: "SELF_ONLY" }), /valid TikTok privacy/);
});

test("ready JPEG/WebP photos preserve order and require no video duration, Duet, or Stitch", () => {
  const first = { ...asset, id: 11, storageKey: "test/first.webp", assetType: "image", mimeType: "image/webp" };
  const second = { ...first, id: 12, storageKey: "test/second.jpg", mimeType: "image/jpeg" };
  const media = [second, first];
  const photo = { ...post, mediaIds: [first.id, second.id] };
  const selection = { ...input(), creatorProof: issueTikTokCreatorProof({
    ...creator, mode: "direct", workspaceId: 1, brandId: 2, userId: owner, accountId: account.id, externalAccountId: account.externalAccountId,
    duration: null, maxVideoPostDurationSec: null,
  }, photo.mediaIds, media) };
  const options = validateTikTokConsent(photo, account, media, owner, selection);
  assert.equal(hasCurrentTikTokConsent({ ...photo, tiktokOptions: options }, account, media), true);
  assert.equal(hasCurrentTikTokConsent({ ...photo, tiktokOptions: options, mediaIds: [...photo.mediaIds].reverse() }, account, media), false);
  assert.throws(() => validateTikTokConsent(photo, account, media, owner, { ...selection, allowDuet: true }), /valid TikTok privacy/);
  assert.throws(() => validateTikTokConsent(photo, account, [first, { ...second, mimeType: "image/png" }], owner, selection), /Reload the TikTok creator/, "A photo format change invalidates existing consent");
  assert.throws(() => validateTikTokConsent(photo, account, [first, { ...second, mimeType: "image/gif" }], owner, selection), /ready JPEG, WebP, or PNG/);
  assert.throws(() => validateTikTokConsent(photo, account, media, owner, { ...selection, consent: false }), /Explicit TikTok consent/);
});
