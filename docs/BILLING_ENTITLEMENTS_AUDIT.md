# POSTIF-AI Billing and Feature Entitlement Audit

Audit date: 2026-11-15 (user local time).
Audited application revision: `c73dae1`.
Scope: current repository implementation, not a Stripe account or deployed database inspection.

> **Status update, re-verified against the code on 2026-12-13.** The audit below predates the PayPal
> integration and is kept as history; where it disagrees with this section, this section is current.
> Verification was by code inspection and the automated suites, not a live PayPal transaction.

### Original release blockers

| # | Blocker (original audit) | Current state | Evidence |
| --- | --- | --- | --- |
| 1 | Publishing limits only checked when saving | **Resolved.** The worker re-checks entitlement and consumes the reservation inside the publishing transaction. | `src/lib/publishing-worker.ts` (`assertPublishingEntitlement`), `src/lib/entitlements.ts` |
| 2 | No monthly reset, allowance grant or paid expiry | **Resolved.** Usage is counted per period; paid access requires a PayPal subscription in the current environment with `paidThrough` in the future; credits follow UTC anniversary months. | `src/lib/entitlements.ts` (`usagePeriod`, `getWorkspaceEntitlements`), `src/lib/billing-policy.ts` |
| 3 | No central entitlement resolver | **Largely resolved.** `getWorkspaceEntitlements`, `assertFeature` and `assertBrandEntitlement` are used by AI, media, uploads and publishing. Not re-audited route by route. | `src/lib/entitlements.ts`, `src/lib/ai-engine.ts` |
| 4 | Brand-limit race; channel limit bypass on refresh | **Resolved.** Brand checks run inside transactions; the channel limit only exempts the account being reconnected. | `src/lib/entitlements.ts`, `src/lib/social-lifecycle.ts` |
| 5 | Image billing mode not bound to the credential used | **Resolved.** Media reservations store billing mode and credential version, as text requests do. | `src/lib/media-generation.ts`, `src/lib/ai-request-policy.ts` |
| 6 | Paid access from a stored plan string; unknown plans became Pro AI | **Resolved.** Paid access depends on verified PayPal state; unknown plan slugs fall back to Free. | `src/lib/entitlements.ts`, `src/lib/plans.ts` (`getPlanDefinition`) |
| 7 | No payment provider integration | **Replaced by PayPal.** Checkout, portal and a verified webhook exist; Stripe is no longer planned. | `src/app/api/billing/{checkout,portal,webhook}`, `src/lib/paypal.ts` |

### Still open

- **Credit top-ups** are deliberately disabled (HTTP 501) until pricing is decided.
- **Live analytics ingestion**: no writer pulls metrics from the social networks; only recorded snapshots are shown.
- **Production PayPal verification**: a real purchase, renewal, cancellation and refund in the live environment, checking the workspace plan after each, has not been performed.
- **Per-workspace AI rate limit** (30 requests/minute) and **per-IP registration limit** (10/hour) were added on 2026-12-13; abuse limits for other endpoints are not yet reviewed.

---


## 1. Executive summary

**POSTIF-AI is not ready to accept subscription payments. Configuring Stripe credentials alone will not enable billing.**

There are six centrally defined commercial plans and a billing interface, but no Stripe SDK dependency, customer creation, Checkout, Customer Portal, webhook receiver, invoice handling, subscription synchronization, or recurring allowance process. Plan changes and credit top-ups deliberately return HTTP 501. No working payment flow was found.

The application does contain meaningful protections: authenticated workspace selection, owner/admin authorization for billing configuration, encrypted workspace-specific OpenAI keys, transactional credit debits, media reservations/refunds, publishing approval policies, and some server-side limits. These do not constitute a complete subscription or entitlement system.

The principal release blockers are:

1. Publishing limits are checked when saving a scheduled post, not when the worker publishes. Queued posts and automatic-media reconciliation can exceed the advertised allowance.
2. There is no monthly publishing reset, monthly AI allowance grant, renewal anchor, or paid-entitlement expiration.
3. AI-mode restrictions, team-plan flags, analytics/campaign access, and assisted-agent access are not centrally enforced.
4. Brand-limit checks race; social-account refresh can restore connections without checking the channel limit.
5. Image generation does not bind the charged billing mode to the credential/payer later used by its worker.
6. Paid access relies on the stored plan string, not verified subscription state. Unknown plan names fall back to Pro AI.
7. Stripe integration and the durable billing/event/credit records needed to reconcile it are missing.

**No current public API path was found that successfully assigns a paid plan or adds purchased credits directly from a client's request.** That is a positive control, not evidence that the remaining entitlement checks are complete.

### Classification and evidence rules

| Classification | Meaning in this report |
| --- | --- |
| IMPLEMENTED AND VERIFIED | A narrowly specified behavior has observed execution evidence. The verification scope is stated. |
| IMPLEMENTED BUT UNVERIFIED | Relevant implementation exists; its runtime/integration behavior was not established within the stated evidence. |
| PARTIAL | Some components exist, but required enforcement, lifecycle handling, or reconciliation is incomplete. |
| MISSING | No implementation was found after examining the canonical routes, services, models, configuration, and relevant references. |
| BLOCKED | An end-to-end verification or configuration decision cannot currently proceed because prerequisites are absent. |

Static inspection establishes what the code does and omits. It is not a successful live payment, production deployment check, or reproduction of every identified race.

### Audit boundaries and verification

During this audit:

- Inspected application APIs, relevant UI/server pages, services, workers, MongoDB definitions/repository, manifests, configuration validation, and test sources.
- Ran `npm test`: **13/13 passed**. These are pure workflow/policy, scheduling, and media-byte tests, not billing integration tests.
- Ran an in-memory TypeScript-module probe: loaded all six plans, printed monthly and annual-equivalent values, and asserted that an unknown plan resolves to `pro_ai`. No database or provider calls were made.
- Did not run database initialization, migration, seed, integration runners, workers, authenticated production probes, or payment requests.
- Did not inspect secret values or a live Stripe account. No application code, prices, environment files, or database records were changed.

Repository note: `.gitignore:15` ignores the entire `docs` directory. This requested report was written locally at the specified path; ignore rules and the Git index were left unchanged.

Immediately before this audit, the preceding task in this conversation successfully ran the production build, type-check, lint, and `npm run test:db -- --http` against an isolated database. That earlier execution included mocked-provider/media tests and actual local HTTP assertions for Free/BYOK registration, blocked plan/top-up requests, and onboarding. It is identified below as **prior local regression evidence**; it was not rerun during the read-only audit and is not live Stripe/OpenAI/Runway verification.

## 2. Current plan matrix

### 2.1 Prices and numerical allowances

The canonical definition is `src\lib\plans.ts:1-153`. Prices are displayed with `$`; **an ISO currency is not defined**. Values below are catalog/display amounts, not configured Stripe Prices.

There is no standalone annual-total field. Annual totals are derived as `annualMonthlyPrice * 12`; the UI describes those rates as billed annually.

| Slug | Display name | Monthly price | Annual monthly equivalent | Implied annual total | Max brands | Max connected accounts | Published posts/month | Included AI credits |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `free` | Free | $0 | $0 | $0 | 1 | 2 | 5 | 50 |
| `starter_byok` | Starter BYOK | $9 | $7 | $84 | 1 | 3 | 30 | 0 |
| `starter_ai` | Starter AI | $19 | $15 | $180 | 1 | 3 | 30 | 300 |
| `pro_byok` | Pro BYOK | $24 | $19 | $228 | 3 | 8 | 150 | 0 |
| `pro_ai` | Pro AI | $49 | $39 | $468 | 3 | 8 | 150 | 1,000 |
| `agency` | Agency | $99 | $79 | $948 | 15 | 40 | 1,000 | 3,500 |

**Catalog loading/prices: IMPLEMENTED AND VERIFIED**, limited to the read-only module probe and source inspection. **Actual collection of every price: MISSING. Actual grant/reset of these allowances: MISSING.**

The Free definition labels its 50 credits both as an included allowance and as **trial** credits. Whether they are one-time or monthly is unresolved; neither grant is implemented.

### 2.2 Modes and feature permissions

| Plan | Catalog AI default | Configurable AI-mode flag | Automation flag | Team flag | Analytics entitlement | Campaign entitlement |
| --- | --- | --- | --- | --- | --- | --- |
| Free | Managed | No | Disabled | No | Not defined | Not defined |
| Starter BYOK | BYOK | No | Disabled | No | Not defined | Not defined |
| Starter AI | Managed | No | Disabled | No | Not defined | Not defined |
| Pro BYOK | BYOK | Yes | Enabled | Yes | Mentioned in feature copy; no structured gate | Not defined |
| Pro AI | Managed | Yes | Enabled; copy promises full Autopilot | Yes | Not defined | Not defined |
| Agency | Managed | Yes | Enabled | Yes | Not defined | Not defined |

Source: `src\lib\plans.ts:19-153`.

Important qualifications:

- `autopilotEnabled` is not a working recurring-Autopilot entitlement. Autopilot is disabled in the API for **every** plan, while manual/assisted planning is not gated by plan.
- There are no analytics/campaign permission fields, seat limits, retention limits, or storage quotas in `PlanDefinition`.
- `allowsConfigurableAiMode` and `teamCollaboration` are declared but not consumed by entitlement-enforcement paths.
- Runtime analytics and campaign routes/pages are available to authenticated workspaces regardless of plan.
- Workspace count per account is not capped. Explicit additional-workspace creation creates another Free workspace. Whether commercial allowances are per workspace or per customer must be documented before Stripe mapping; multiple Free workspaces currently aggregate allowances.

### 2.3 Inconsistencies across layers

| Inconsistency | Actual evidence | Assessment |
| --- | --- | --- |
| Free advertises Managed AI plus 50 credits; registration creates BYOK with zero balance/allowance | `src\lib\plans.ts:20-40`; `src\app\api\auth\route.ts:74-105` | PARTIAL; contradictory product contract |
| Plan says AI mode cannot change on Free/Starter; billing API permits either mode | `src\lib\plans.ts:27,49,71`; `src\app\api\billing\route.ts:20-34` | MISSING mode-entitlement enforcement |
| Pro AI promises full Autopilot; API returns 501 and UI locks it for everyone | `src\lib\plans.ts:108-129`; `src\app\api\agent\route.ts:19-21`; `src\components\AgentWorkspaceClient.tsx:225-239` | MISSING recurring feature |
| Published catalog credits never populate recurring allowance fields | `src\lib\plans.ts:31-142`; `src\db\schema.ts:56-79`; registration/onboarding | MISSING recurring grants |
| Annual rates look actionable but only change display/request payload | `src\app\pricing\page.tsx:29-115`; `src\components\BillingClient.tsx:102-118,282-349` | PARTIAL UI; no billing-cycle change |
| Billing UI calls itself Stripe-ready and offers demo top-ups | `src\components\BillingClient.tsx:245-278` | Placeholder language, not working Stripe integration |
| Existing database strings can disagree with catalog/defaults | `src\db\schema.ts:56-79`; `src\lib\plans.ts:165-169` | No enum/catalog reconciliation; unknown values fail open |
| Catalog implies a monthly Free allowance; landing page also advertises included Free monthly credits | `src\app\page.tsx:247`; Free trial wording above | Requires a single approved policy |

The frontend generally imports the same catalog rather than maintaining a second price table. The principal inconsistencies are between that catalog, server behavior, marketing labels, and persisted mutable metadata. There is no database plan catalog or server-side Stripe Price mapping.

## 3. Implemented functionality

| Capability | Classification | Evidence and limits |
| --- | --- | --- |
| Six-plan catalog and monthly/annual-equivalent display | IMPLEMENTED AND VERIFIED | Read-only plan probe; `src\lib\plans.ts`; pricing and billing components |
| Authenticated workspace selection | IMPLEMENTED BUT UNVERIFIED | `src\lib\auth.ts:7-51`; derives accessible workspaces from ownership/active memberships, not posted billing workspace IDs |
| Free/BYOK registration, zero credits, no automatic paid grant | IMPLEMENTED AND VERIFIED | Prior local regression evidence, `scripts\test-integration.mjs:23-35`; `src\app\api\auth\route.ts:49-126` |
| Reject self-service plan changes/top-ups before payments exist | IMPLEMENTED AND VERIFIED | Prior local HTTP 501 assertions, `scripts\test-integration.mjs:54-60`; billing API line 14 |
| Billing/AI-key write authorization | IMPLEMENTED BUT UNVERIFIED | Owner/admin check, `src\app\api\billing\route.ts:9-11`; not a complete billing RBAC audit by execution |
| BYOK key encryption and workspace-scoped storage | IMPLEMENTED BUT UNVERIFIED | `src\lib\crypto.ts:3-35`; billing API; unique AI configuration per workspace. No live OpenAI-key validation performed |
| Model-access check before saving AI settings | IMPLEMENTED BUT UNVERIFIED | OpenAI model lookup, billing API lines 24-27; does not establish generation endpoint compatibility or pricing |
| Text AI credit debit and ordinary failure refund | PARTIAL | `src\lib\ai-engine.ts:17-49`; lacks a durable reservation lifecycle |
| Media credit reservation, queue, cancellation and failure refunds | PARTIAL | `src\lib\media-generation.ts:27-64,67-145`; payer snapshot/reconciliation gaps remain |
| Publishing approval policy | IMPLEMENTED AND VERIFIED | Current `npm test` pure policy cases; `src\lib\post-policy.ts:5-47`. This is role/state enforcement, not a subscription check |
| Brand/channel limits | PARTIAL | Brand API precheck; transactional social connect check; bypasses in section 10 |
| AI usage display | PARTIAL | Last 15 records, not a complete reconciled financial ledger; `src\app\app\billing\page.tsx:14-38` |

## 4. Missing functionality

| Requirement | Classification | Consequence |
| --- | --- | --- |
| Stripe payment integration, customer and subscription provisioning | MISSING | No subscriptions can be purchased through the app |
| Checkout/Portal/webhooks and invoice reconciliation | MISSING | Cannot establish paid entitlement from Stripe |
| Server-trusted Price-to-plan mapping and currency | MISSING | No authoritative commercial integration contract |
| Paid entitlement start/end and status policy | MISSING | Stored plan strings, not paid validity, drive current limits |
| Monthly publishing periods/reset | MISSING | Counter does not represent a renewable monthly bucket |
| Monthly credit grant/reset, including annual subscribers | MISSING | Advertised recurring credits never arrive automatically |
| Durable idempotent grants, reservations and refunds | PARTIAL | Local credit operations exist but are not a complete ledger |
| Central feature-entitlement resolver across APIs/services/workers | MISSING | Per-route checks are inconsistent |
| Downgrade handling for excess brands/accounts/seats/jobs | MISSING | No documented or enforced transition policy |
| Team invitation delivery/acceptance and plan-gated seats | PARTIAL | Invite rows/role updates exist; no acceptance/linking flow found |
| Recurring autonomous planning | MISSING | Explicitly unavailable even for premium plans |
| Live analytics ingestion | MISSING | Existing non-sample snapshots can be displayed; no runtime ingestion writer found |
| Stripe test-mode and production end-to-end verification | BLOCKED | Payment implementation and account/configuration evidence are absent |

## 5. Simulated or placeholder functionality

**There is no active simulated payment-success backend in the audited billing route.** Unsupported payment actions fail closed with 501.

There are misleading or dormant UI elements:

- Plan-switch buttons post `change_plan`; the backend rejects the action. The component retains a success toast for a hypothetical successful response.
- Annual/monthly buttons change React state and the submitted `billingCycle`, not a subscription.
- The button labeled **Top Up +500 Demo Credits** calls an unsupported action. Its handler only handles success, so the 501 is not surfaced to the user.
- The BYOK revocation handler says it reverted to Managed AI, but the server only clears key fields. It does **not** change configuration/workspace mode. A BYOK workspace is therefore left without its key.
- Display strings such as "Current Active Plan" are based on `currentPlanSlug`, not `subscriptionStatus`.
- `scripts\fixtures\seed.ts:6-7,25-51` contains fake customer/subscription IDs and premium balances. Loading is guarded by `MONGO_TEST_DATABASE === "true"` plus an explicit force argument. These are isolated fixtures, not Stripe provisioning. This audit did not execute them or establish whether historical fixture-like records exist in production.
- Analytics deliberately excludes sample rows and shows an empty-state warning. Recorded analytics, not live ingestion, is implemented.

Sources: `src\components\BillingClient.tsx:89-130,245-349`; `src\app\api\billing\route.ts:14-17`; `src\components\AnalyticsClient.tsx:24-85`.

## 6. Feature-by-feature entitlement enforcement matrix

No server-action entitlement implementation was found; mutations are implemented as API routes and service/repository calls. MongoDB validators enforce basic shapes/references, **not subscription business rules**.

| Feature | UI/server page | API enforcement | Service/background enforcement | Database enforcement | Classification |
| --- | --- | --- | --- | --- | --- |
| Paid plan selection/top-up | Buttons remain visible | Owner/admin; always 501 | No payment service | No paid grant logic | PARTIAL; rejection verified locally before audit |
| Brands | Count/max displayed | Cached brand-count comparison | No shared atomic quota service | No maximum count | PARTIAL |
| Initial workspace/brand setup | Authenticated onboarding; paid choices disabled | Owner check for configuring existing workspace; paid `planSlug` rejected | Transactional reuse and completion marker | Unique workspace slug, not an account workspace cap | PARTIAL |
| Additional workspaces | Explicit wizard path | Authenticated; new Free workspace | Creates membership/configurations | No per-customer workspace quota | IMPLEMENTED BUT UNVERIFIED as an account-wide commercial policy |
| Social connect | Role-hidden management UI; connected count shown | Owner/admin; brand ownership; cap inside locked workspace transaction | Verification before persistence | No database count cap | PARTIAL |
| Social refresh | Owner/admin action | Workspace scoped, but no cap on restoring connected status | No common slot allocator | No count cap | PARTIAL; bypass identified |
| Draft creation/duplication | Available workspace workflow | Role and brand/media ownership checks through `savePost` | Drafts do not consume published-post allowance | No draft quota | IMPLEMENTED BUT UNVERIFIED for commercial policy |
| Schedule/Publish Now/approval | Workflow UI | `savePost` checks completed-publish counter when resulting state is scheduled | No reservation of future publishing slots | No monthly bucket/limit | PARTIAL |
| Automatic-media scheduling | Available to permitted post writers | Normal post save initially enters `waiting_media` and skips scheduled-state quota check | Reconciler creates scheduled jobs without quota check | No quota invariant | PARTIAL |
| Due publication/retries | Job controls require approval permission | `run_due`/retry role and workspace checks | Worker checks approval, account, job state; not plan, allowance, or subscription status | Increments counter after all platform jobs complete | PARTIAL |
| Text generation/transform/repurpose | Available in AI tools | Authenticated workspace; no viewer exclusion or plan gate | Checks key and managed balance only | Atomic debit, not feature entitlement | PARTIAL |
| AI campaign blueprint | UI can call campaign AI mode | Authenticated workspace; no campaign entitlement/role gate | Flat AI cost; no plan check | No feature constraint | PARTIAL |
| Campaign CRUD/draft expansion | Visible to authenticated workspaces | No subscription gate or writer-role check; accepts brand ID without tenant validation | Inserts campaign-linked drafts directly, not through `savePost` | Global brand existence only, not workspace/brand pair | PARTIAL |
| Images | Non-viewer generation API | Prompt/type validation; no plan gate | Balance check, BYOK or Managed credential; no immutable payer binding | Queue/debit transaction | PARTIAL |
| Videos/GIFs | Video API; GIF through scheduled automatic media | Non-viewer generation or post roles | Platform Runway key; 120 managed credits even in OpenAI BYOK mode | Reservation fields; no plan gate | PARTIAL |
| Uploaded/S3 media | Role restrictions and library | Non-viewer, byte/MIME limit and workspace scope | Storage checks tenancy, not subscription | No aggregate storage entitlement | PARTIAL; commercial storage quota undefined |
| Assisted weekly agent planning | Available regardless of tier | Non-viewer; no plan flag | Key/credit check and weekly slot bounds | No subscription check | PARTIAL |
| Recurring Autopilot | Disabled for everyone | Explicit 501 for Autopilot mode | No recurring planner | Flag is not an entitlement invariant | MISSING |
| Analytics/CSV | Any authenticated workspace; client CSV export | No separate analytics API gate | Server page scopes snapshots by workspace only | No plan rule | PARTIAL; live ingestion MISSING |
| Team invitations/role updates | Role UI; owner-role select disabled in UI | Owner/admin, but no team-plan flag, seat cap, or role allowlist | Team detection counts actual active users, regardless of plan | No seat cap or unique membership/invite identity | PARTIAL |
| BYOK/Managed mode selection | Both options exposed | Owner/admin and provider-key check, not `allowsConfigurableAiMode` | Engines use saved mode, not plan mode permissions | Arbitrary string fields | PARTIAL |
| Existing paid access/expiration | Plan name and features remain visible | No shared status/expiry check | No paid validity check before provider work | No period-end fields | MISSING |

Primary references: `src\app\api\workspaces\route.ts:15-84`; `src\app\api\social\route.ts:14-63`; `src\lib\post-workflow.ts:34-150`; `src\lib\automatic-post-media.ts:7-36`; `src\lib\publishing-worker.ts:10-95`; `src\app\api\ai\generate\route.ts:9-118`; `src\app\api\campaigns\route.ts:7-88`; `src\app\api\agent\route.ts:10-105`; `src\app\api\media\generate\route.ts:6-15`; `src\app\api\media\upload\route.ts:7-29`; `src\app\app\analytics\page.tsx:8-14`.

### Publishing allowance semantics

The current counter increments **once per parent post**, only when every non-cancelled selected-platform job completes. It does not increment per channel. If one platform succeeds and another remains failed/uncertain, real external publication has occurred but the counter has not increased. Product policy must define whether allowance means parent posts, platform deliveries, or attempted deliveries.

Reserving/scheduling many posts while the counter is below the limit works around the cap even without simultaneous requests. On final dispatch, the worker has no quota check. Retrying existing jobs also does not recheck entitlement.

## 7. Stripe integration status

| Requirement | Classification | Current finding |
| --- | --- | --- |
| Stripe SDK or direct Stripe API client | MISSING | No `stripe` dependency in `package.json`/lockfile; no Stripe network integration found |
| Customer creation | MISSING | Nullable customer ID field only |
| Checkout sessions | MISSING | No session creation API, return verification, or Checkout redirect |
| Subscription Price IDs | MISSING | No `price_...` mappings or Stripe Price environment variables found |
| Customer Portal | MISSING | No portal-session endpoint or link |
| Webhook endpoint | MISSING | No Stripe webhook among current API routes |
| Signature verification | MISSING | No raw-body Stripe signature verifier or signing-secret use |
| Subscription created/updated/deleted processing | MISSING | No handlers or synchronization writes |
| Invoice success/failure processing | MISSING | No handlers, dunning, or allowance grant |
| Webhook event deduplication | MISSING | No event-ID inbox/index; audit logs are not an event ledger |
| Out-of-order event handling/reconciliation | MISSING | No canonical Stripe subscription refresh or repair job |
| Customer/workspace association integrity | PARTIAL | Two nullable strings; no unique Stripe association or verified mapping |
| Billing-cycle changes/proration | MISSING | UI/request field only |
| Cancellation, renewal and resumption | MISSING | No endpoint, lifecycle processing, or effective-date policy |
| Duplicate subscription prevention | MISSING | No provisioning path or durable one-subscription-per-billing-unit invariant |
| Stripe production configuration validation | MISSING | `validateRuntimeConfig` has no Stripe readiness check |
| Live Stripe connectivity/payment verification | BLOCKED | No implemented integration or inspected Stripe account/configuration |

Evidence: `package.json:7-42`; `src\app\api\billing\route.ts:7-39`; `src\db\schema.ts:56-79,553`; `src\lib\runtime-config.ts:3-18`; complete API route enumeration and scoped Stripe-reference searches.

Setting `STRIPE_SECRET_KEY` currently has no effect: no application consumer was found. Existing placeholder database fields must not be interpreted as verified Stripe identity.

There is no current webhook receiver to replay or forge. Replay/signature controls are a **missing future requirement**, not a demonstrated exploit against an existing endpoint.

## 8. Subscription lifecycle assessment

| Transition | Classification | Actual activation/expiration behavior |
| --- | --- | --- |
| New registration | IMPLEMENTED AND VERIFIED | Prior local HTTP regression: immediately Free/BYOK, zero credits, one workspace/brand, monthly label; `subscriptionStatus` defaults to `inactive` |
| Brand onboarding | IMPLEMENTED AND VERIFIED | Prior local regression: configures original workspace without duplicating it; completion is transactional; no paid activation |
| Explicit additional workspace | IMPLEMENTED AND VERIFIED | Prior local regression: separate Free workspace; not a purchased entitlement |
| Free-to-paid | MISSING | `change_plan` returns 501; no Checkout/payment gate |
| Paid-to-paid upgrade | MISSING | No proration, replacement Price, effective date, or grant policy |
| Downgrade | MISSING | No entitlement transition or over-limit resource policy |
| Monthly-to-annual / annual-to-monthly | MISSING | Display toggle only; requests rejected |
| Cancellation immediately / at period end | MISSING | No handling or cancellation fields |
| Renewal | MISSING | No invoice processing, recurring grants, or period advancement |
| Expiration | MISSING | No paid-through date or service/worker expiration gate |
| Payment failure / past due | MISSING | `subscriptionStatus` is not read to enforce access |
| Payment retries / recovery | MISSING | No Stripe invoice/dunning integration or recovery notice |
| Reactivation | MISSING | No resumption or reinstatement policy |

**Precise current entitlement trigger:** plan-sensitive code reads the persisted `workspace.planSlug` at the time its particular check runs. For asynchronous publishing there is no corresponding plan check at dispatch. No paid entitlement becomes active because of a verified payment, and none automatically expires.

Free workspaces legitimately default to `subscriptionStatus: "inactive"` today. A future status guard must distinguish Free access from paid-subscription validity rather than denying every inactive workspace.

Sources: `src\app\api\auth\route.ts:74-105`; `src\app\api\onboarding\route.ts:61-65,67-154`; `src\app\api\billing\route.ts:14`; `src\db\schema.ts:73`; `src\lib\plans.ts:165-169`.

## 9. AI consumption and BYOK assessment

### 9.1 Actual operation prices

| Operation | Catalog cost | Actual charging path |
| --- | ---: | --- |
| Multi-platform posts | 10 | Text engine charges 10 in Managed mode |
| Transform/rewrite/translate | 4 | Text engine charges 4 |
| Repurpose | 12 | **Mismatch:** API calls multi-platform generation, which charges 10 |
| Campaign blueprint | 18 | Text engine charges 18 |
| Agent weekly strategy | 15 | Text engine charges 15 |
| Brand discovery | 12 | Text engine charges 12 |
| Media blueprint/alt-text | 6 | Catalog entry; no execution path using this operation was found |
| Image generation | Not in operation catalog | Service hardcodes 40 Managed credits, or zero with OpenAI BYOK |
| Video generation | Not in operation catalog | Service hardcodes 120 Managed credits using platform Runway |
| GIF from generated video | Not in operation catalog | Same 120 Managed credits; FFmpeg processing |

Text BYOK operations consume zero application credits. **OpenAI BYOK does not make Runway video/GIF generation free**: those paths always use the platform credential and managed balance.

Sources: `src\lib\plans.ts:155-163`; `src\app\api\ai\generate\route.ts:67-105`; `src\lib\ai-engine.ts:27,65,75,80,85,100`; `src\lib\media-generation.ts:37-63`.

### 9.2 Accounting and isolation controls

| Requirement | Classification | Assessment |
| --- | --- | --- |
| Managed debit before text-provider request | IMPLEMENTED BUT UNVERIFIED | Locked workspace read, sufficient-balance check and decrement in one transaction; provider call occurs after commit |
| Normal concurrent balance protection | PARTIAL | Transactional locks/increments prevent normal overlapping guarded reservations from spending the same balance. Prior generic DB/media regression supports the mechanism, not every AI crash/race case |
| Text-provider token accounting | PARTIAL | Saves provider `usage.total_tokens` in the misleadingly named `tokensEstimate`; no input/output split, actual monetary cost, rate version, or request ID |
| Ordinary text failure refund | PARTIAL | Catch increments balance; no durable reservation/refund record or recovery if the process dies or refund fails |
| Media reservation | PARTIAL | Queue record, debit and usage record committed together; no immutable mode/provider/credential version on job |
| Monthly credit replenishment/reset | MISSING | No period key, job, grant event or write from plan allowance |
| Credit exhaustion | IMPLEMENTED BUT UNVERIFIED | Text throws insufficient-credit error; media returns workflow conflict; no live provider call should begin after failed reservation |
| Negative balance prevention | PARTIAL | Guarded paths check funds; validators do not prohibit negative balances; no global financial invariant |
| Duplicate deductions/refunds | PARTIAL | Normal media claims/cancellation avoid repeat submission/refund, but no unique financial operation ID or universal request idempotency |
| Interrupted text request recovery | MISSING | Debit commits before a durable usage/reservation record exists; process termination can strand the charge |
| Provider charge reconciliation | MISSING | Failure/malformed output/usage persistence failure may refund app credits after provider spend; no reconciliation against provider billing |
| BYOK tenant credential isolation | IMPLEMENTED BUT UNVERIFIED | Keys loaded by workspace, AES-256-GCM encrypted; API returns metadata rather than decrypted keys |
| BYOK plan restrictions | MISSING | Saved mode, not plan eligibility, decides payer |
| Model cost/access policy | PARTIAL | Save API checks model existence/access; no server allowlist tied to operation cost, no output-token budget on text request |
| Media token/cost accounting | PARTIAL | Fixed application credits; token count zero; no actual OpenAI/Runway usage or financial cost recorded |
| Reservation settlement and refund auditability | PARTIAL | Media refund rows exist; text refunds do not write matching usage records |

Source implementation: `src\lib\ai-engine.ts:17-49`; `src\lib\media-generation.ts:8-64,67-145`; `src\db\schema.ts:159-200,312-345`.

### 9.3 Important failure boundaries

**Text:** debit transaction -> provider call -> response validation -> separate usage insert. A process crash between these phases leaves no durable operation to settle. If usage insertion fails after a valid paid provider response, the catch refunds application credits even though provider cost may already have occurred. Client retries have no request idempotency key and can pay twice.

**Images:** queue-time mode/key determines whether the reservation is zero or 40 credits. The worker later calls `imageKey` again using current settings. Changing BYOK to Managed between queue and execution can make a zero-credit job use the platform key; reversing the switch can charge managed credits while using the customer's key. This is a source-demonstrated time-of-check/time-of-use gap; no live exploit or charge was attempted.

**Media recovery:** jobs claim `processing` before submitting paid work and preserve provider task IDs for polling. Interrupted work without an ID is not blindly resubmitted and is refunded after the interruption threshold; ambiguous provider spend is still not reconciled financially. The lease heartbeat swallows renewal errors (`src\db\index.ts:33`), so lease-loss/fencing and repeat-settlement behavior also need explicit failure testing before calling refunds exactly-once.

**Fresh onboarding:** a new account starts with zero Managed credits and no BYOK key. Discovery appears before the wizard saves a BYOK key at completion. Discovery therefore cannot succeed for a normal fresh account until provider configuration is separately available; manual brand entry remains possible. The advertised Free trial credits do not resolve this because they are not granted.

## 10. Security vulnerabilities and billing-integrity risks

Severity describes potential application/business impact under the stated prerequisites. Except for the unknown-plan probe and existing regression assertions, these findings are based on source traces, not active attacks or production reproduction.

| ID | Severity | Finding and prerequisites | Evidence |
| --- | --- | --- | --- |
| B01 | High | **Publishing cap bypass.** Schedule many posts while completed count is below the cap; workers never reserve/check remaining allowance. Automatic-media reconciliation also schedules directly. Requires working social connections for actual external delivery | `src\lib\post-workflow.ts:119-150`; `src\lib\publishing-worker.ts:27-77`; `src\lib\automatic-post-media.ts:28-36` |
| B02 | High | **No entitlement expiry or recurring allowance periods.** Existing paid plan strings remain effective after hypothetical cancellation/failure; monthly limits never reset. This is especially dangerous when legacy/manual premium records or future Stripe flows are introduced | `src\db\schema.ts:56-79`; `src\lib\publishing-worker.ts:17`; `src\lib\plans.ts:165-169` |
| B03 | High | **Managed-image payer mismatch.** Zero-credit BYOK image job can execute with Managed credentials after a mode switch. Requires a valid queue-time BYOK key and configured platform key | `src\lib\media-generation.ts:8-12,42-61,88-92` |
| B04 | High | **Missing writer-role checks on chargeable text AI and campaign mutations.** A workspace viewer can call text/campaign AI against workspace credentials/balance and create/update/delete campaigns. Brand creation also lacks a writer-role check if a slot is available | `src\app\api\ai\generate\route.ts:9-118`; `src\app\api\campaigns\route.ts:7-88`; `src\app\api\workspaces\route.ts:10-46` |
| B05 | Medium | **Channel cap bypass through refresh.** A `needs_review` account retains credentials. After its slot is filled by another connected account, refreshing it restores `connected` without a locked cap check | `src\app\api\social\route.ts:29-41,51-56` |
| B06 | Medium | **Brand-count race.** Several requests can read the same under-limit `ctx.brands.length`, then insert beyond the cap. Repository transactions do not reevaluate this cached precheck | `src\app\api\workspaces\route.ts:16-26`; `src\db\index.ts:89-104` |
| B07 | High, conditional | **Fail-open unknown plan.** Invalid stored plan string resolves to Pro AI. Confirmed by in-memory probe. No current client path assigning arbitrary stored plans was found; schema/import/administrative mistakes remain a privilege-expansion risk | `src\lib\plans.ts:165-169`; `src\db\schema.ts:79` |
| B08 | Medium | **Undefined/unenforced premium gates.** Free/Starter workspaces can use assisted planning, campaign and analytics access, and invite-team actions. AI mode restrictions are bypassed via saved configuration. Some policies are ambiguous rather than precisely specified | Plans flags; `src\app\api\agent\route.ts:16-94`; billing API lines 20-34; workspace invite API; analytics/campaign pages |
| B09 | Medium | **Cross-tenant campaign brand association.** Campaign creation accepts an existing foreign workspace's brand ID. The repository checks existence, not the workspace/brand pair. This can create corrupt cross-tenant references; no foreign-data disclosure or publication was demonstrated | `src\app\api\campaigns\route.ts:20-22,41-45`; `src\db\schema.ts:302-309`; `src\db\index.ts:61-75` |
| B10 | High, operational | **Non-durable credit settlement.** Text crashes/refund failures and retried requests can strand or duplicate application charges; provider spend can be refunded without financial reconciliation. Media has partial durable state, not a universal exactly-once ledger | `src\lib\ai-engine.ts:17-49`; media generation service; usage schema |
| B11 | Medium | **Cost exposure from fixed credits and unrestricted model selection.** Arbitrary accessible model IDs are accepted; text lacks an explicit output-token budget and several inputs lack API-side length bounds. Fixed operation credits do not bound provider monetary spend | `src\app\api\billing\route.ts:21-28`; `src\lib\ai-engine.ts:33-37`; AI generation API |
| B12 | Medium, future integration | **Stripe identity/event integrity not modeled.** No unique customer/subscription mapping, event deduplication, period grants, or duplicate-subscription protection. Not an exploit against an existing webhook because none exists | `src\db\schema.ts:56-79,443-460,553` |
| B13 | Low/Medium | **Billing UI misrepresents unsupported state.** Demo top-up, active-plan wording, annual switches, and BYOK revocation feedback differ from server behavior; failed top-up is not displayed | `src\components\BillingClient.tsx:89-130,245-349`; billing API lines 15-17 |

Additional integrity observations:

- `subscriptionStatus`, `billingCycle`, `planSlug`, roles and numeric balances have shape validation, not allowed-value/nonnegative business constraints.
- Team role update accepts arbitrary role strings, and seat/invite identity is not unique. Owner/admin authorization is present; a normal viewer cannot invoke that role-management branch successfully.
- Campaign expansion writes drafts directly and is not atomic with campaign creation; a partial failure can leave an incomplete campaign. Draft creation alone is **not** a confirmed publish-quota bypass because drafts still require a later publishing path.
- No effective per-account cap/rate policy was found for explicit additional Free workspaces. Whether this is abuse or intended per-workspace packaging is a product-policy decision.
- No current successful self-grant, forged webhook acceptance, duplicate Stripe charge, or incorrect live customer association was demonstrated. Those claims would require evidence that does not exist in this audit.

## 11. Actual database model and lifecycle support

**The current runtime uses MongoDB through the native `mongodb` driver and a custom repository, not PostgreSQL.**

Evidence: `src\db\index.ts:1-16`; `package.json` dependency list. Database initialization installs JSON Schema validators and indexes, but this audit did not run it or inspect deployed indexes.

| Collection/mechanism | Billing-relevant fields and declared constraints | Assessment |
| --- | --- | --- |
| `workspaces` | Plan/cycle/mode, balance, monthly allowance, published count, nullable Stripe customer/subscription IDs, status. Unique `id` and `slug`; owner reference | PARTIAL. No unique Stripe ID, Price ID, currency, period bounds, cancellation dates, scheduled plan change or authoritative entitlement state |
| `ai_configurations` | Workspace, encrypted key, mode, model, key metadata. Unique `id` and `workspaceId`; workspace cascade | IMPLEMENTED BUT UNVERIFIED as deployed; usable isolation primitive |
| `ai_usage_records` | Workspace/user, operation/model/mode, credits, token count, source/date. Unique numeric ID; workspace index/cascade | PARTIAL. No reservation/request/provider/invoice/grant ID or unique settlement identity; not an immutable financial ledger |
| `media_assets` | Workspace, generation status, task ID, reserved credits, start date, storage metadata | PARTIAL. Persistent media reservation state, but no immutable payer/model/credential-version snapshot or unique financial settlement |
| `publishing_jobs` | Workspace/post/platform, job state, provider state, attempts, dates. Unique `idempotencyKey`; worker indexes | PARTIAL. Delivery retry integrity, not a monthly quota reservation or Stripe idempotency mechanism |
| `workspace_members` | Workspace/user/invited email, arbitrary role/status. Index on workspace; references | PARTIAL. No seat quota or unique workspace/user/invite key |
| `brands`, `social_accounts`, `campaigns` | Workspace references and relevant global brand references | PARTIAL. No database quota or composite tenant/brand invariant |
| `audit_logs` | Workspace/action/resource/metadata/date, unique ID, workspace index | PARTIAL. Useful audit trail, no unique provider event key; no declared cascading workspace reference |
| `_counters` | Serialized numeric IDs | IMPLEMENTED BUT UNVERIFIED as deployed; unrelated to commercial usage periods |
| `_worker_leases` | Worker-name lease, token and expiration | PARTIAL. Coordinates workers; not a subscription scheduler or fenced financial lock |
| Subscription, invoice, payment, webhook inbox, credit ledger/grant and quota-period collections | None in current collection registry | MISSING |

Schema references: `src\db\schema.ts:56-200,232-345,362-368,443-460,553`. Repository and index installation: `src\db\index.ts:23-47,49-75,89-175`.

### Transaction boundaries

- Repository mutations automatically use MongoDB sessions/transactions; explicit callbacks share the session. `find(..., { lock: true })` writes a revision to create write conflicts and transaction retries.
- Reference checks touch the referenced parent to serialize against deletion. They establish ID existence, not business ownership or a cross-document quota.
- Registration transaction covers user/workspace/membership/brand/config creation; session insertion follows separately.
- Existing-workspace onboarding locks the workspace and checks the completion audit marker in the transaction before updating metadata. Explicit creation creates another workspace.
- Billing AI-settings save atomically updates AI configuration, workspace mode and audit row after external model verification.
- Social connect locks workspace and applies the count within its transaction; refresh does not share it.
- Text AI debit, provider work, successful usage insertion, and refund are distinct phases.
- Media reservation/debit/initial usage are transactional; provider execution and later settlement are separate.
- Publishing completion increments the count with the parent-post transition, but no allowance is reserved before provider calls.

**Full subscription lifecycle support: PARTIAL at the metadata level, MISSING at the durable payment/lifecycle level.** Existing transactions are useful building blocks; adding a Stripe secret does not supply the missing models or invariants.

MongoDB transactions require an appropriate replica-set/sharded deployment. Prior isolated replica-set tests exercised transactions; deployed topology, validators and indexes were not verified in this audit.

## 12. Prioritized implementation plan

This is a proposal only. No step below was implemented by this audit.

### P0 - Decide the commercial contract and close integrity gaps before accepting money

1. Approve an authoritative entitlement specification for all six plans: ISO currency, annual totals, Free trial versus recurring credits, AI-mode eligibility, campaigns/analytics/team access, seat limits, Autopilot availability, account-versus-workspace billing, quota unit and period timezone.
2. Make unknown plans fail closed. Resolve paid entitlement from authoritative subscription/payment state and effective dates, with an explicit Free policy.
3. Apply a shared entitlement service at API, service and worker boundaries. Fix writer-role checks, tenant/brand association validation, social refresh slot allocation, and atomic brand quotas.
4. Define/reserve publishing quota atomically, including automatic-media jobs, retries, partial multi-channel success, cancellations, downgraded plans and period rollover. Recheck dispatch entitlement without double-charging an already-reserved delivery.
5. Bind media jobs to immutable billing/provider/model/credential-version metadata; handle key revocation and mode changes explicitly.
6. Add durable idempotent AI reservation/settlement/refund records and recovery. Enforce model/input/output budgets, correct repurpose pricing, and reconcile actual provider spend separately from customer credits.

### P1 - Implement Stripe billing and lifecycle safely

1. Add the supported server SDK/client and strict test/live configuration validation.
2. Model customer/workspace ownership, subscription/Price state, paid-through dates, pending changes, event inbox, invoices/grants and reconciliation state. Plan indexes with nullable mappings in mind; do not apply a naive unique index to every null Stripe field.
3. Create owner-authorized Checkout/Portal endpoints. Select approved Prices on the server, lock provisioning to prevent duplicate active subscriptions, and use stable Stripe idempotency keys.
4. Implement raw-body signature verification, durable event deduplication, retry-safe processing and out-of-order state reconciliation. Never activate entitlements from a success-page query parameter.
5. Implement paid activation, upgrades, downgrades, proration, cancellation, expiration, failure/grace policy, dunning and reactivation.
6. Implement idempotent monthly publishing periods and credit grants. Annual subscribers still need monthly allowances; invoice frequency alone is insufficient. Keep included grants and purchased top-ups distinct.
7. Reconcile pre-existing Stripe-like database fields against actual Stripe records before trusting them. Do not silently convert fixture IDs or legacy plans into paid access.

### P2 - Complete honest UX, operations and verification

1. Replace unsupported/demonstration controls with accurate availability and errors; align pricing/plan copy with delivered features.
2. Show authoritative subscription status, next renewal, scheduled cancellation/change, current allowance period and a complete paginated credit ledger.
3. Complete invitation delivery/acceptance if team collaboration is sold. Do not advertise recurring Autopilot or live analytics ingestion until implemented and tested.
4. Test in isolation and Stripe test mode before live enablement: tampered Price/workspace IDs, non-owner access, duplicate Checkout, duplicate/out-of-order webhooks, bad signatures, delayed payment, invoice failure/recovery, cancellation/expiry, downgrade overages, annual monthly grants, quota races, payer switches, process interruption and refund retries.
5. Add operational alerts and reconciliation jobs for missed webhooks, unmatched customers/subscriptions, stranded reservations, negative balances and worker lease failures. Deploy only with separate approval.

## 13. Required Stripe configuration

**Current configuration readiness: BLOCKED.** The following is a future configuration checklist, not evidence that these resources or environment variables already exist.

| Requirement | Classification | Required decision/configuration |
| --- | --- | --- |
| Approved currency and prices | BLOCKED | Confirm ISO currency and the catalog amounts/annual totals above; tax-inclusive/exclusive policy |
| Test/live account separation | MISSING | Separate credentials, Price mappings, webhook endpoints/signing secrets and mode checks |
| Recurring paid Products/Prices | MISSING | Normally five paid tiers x monthly/yearly = ten recurring Prices, if all catalog variants are retained; Free may remain application-only |
| Server Price mapping | MISSING | Map approved Price IDs to plan slug, currency and interval; do not trust posted amounts or arbitrary Price IDs |
| Server API credential | MISSING integration | Future server-only `STRIPE_SECRET_KEY` or equivalent; no current consumer. A browser publishable key is needed only if the chosen browser integration requires it |
| Webhook signing secret | MISSING | Dedicated endpoint-specific server secret, conventionally `STRIPE_WEBHOOK_SECRET`; raw-body verification required |
| Billing customer association | MISSING | Workspace/billing-unit mapping, server-created metadata, validated customer/subscription ownership and duplicate prevention |
| Public application/callback URLs | BLOCKED pending implementation | HTTPS Checkout success/cancel and Portal return destinations; existing `APP_URL` can be a base, not proof of completed payment |
| Webhook subscriptions | MISSING | Select events matching the implemented lifecycle; typically Checkout completion, subscription created/updated/deleted, invoice paid/payment failed; asynchronous-payment events if those methods are supported |
| Customer Portal | MISSING | Configure permitted plan/cycle switches, cancellation timing, payment-method/invoice access, and return URL |
| Tax/invoice business settings | BLOCKED pending decisions | Business identity, tax collection, invoice details, supported customer regions, payment methods and receipts |
| Dunning/cancellation policy | BLOCKED pending decisions | Retry settings, grace period, entitlement suspension, end-of-period cancellation and reactivation |
| Credit top-up product | BLOCKED pending decisions | No approved price/currency/expiry exists for the UI's 500-credit quantity; do not infer a purchasable product |
| API version and deployment/runtime propagation | MISSING integration | Pin/test supported Stripe API behavior and ensure required server values reach Amplify SSR; never expose secrets through public variables |
| Webhook delivery/reconciliation monitoring | MISSING | Alerting, failed-event recovery and periodic Stripe-to-local reconciliation |

Do not create Products, Prices or a webhook in live mode merely from this checklist. The business-policy decisions and implementation must precede production payment enablement.

## Evidence index

| Area | Canonical references |
| --- | --- |
| Plans, flags, text costs, unknown fallback | `src\lib\plans.ts:1-169` |
| Pricing and annual presentation | `src\app\pricing\page.tsx:11-144`; `src\components\BillingClient.tsx:102-130,245-349` |
| Billing API and AI settings | `src\app\api\billing\route.ts:7-39` |
| Registration and workspace selection | `src\app\api\auth\route.ts:49-143`; `src\lib\auth.ts:7-51` |
| Onboarding paid-plan rejection/reuse | `src\app\api\onboarding\route.ts:13-162`; `src\app\onboarding\OnboardingWizard.tsx:519-550` |
| Brands, team and export routes | `src\app\api\workspaces\route.ts:7-106` |
| Social management and quota | `src\app\api\social\route.ts:11-70`; `src\components\SocialAccountsClient.tsx:12-57` |
| Publishing API/service/policy | `src\app\api\posts\route.ts:15-59`; `src\lib\post-workflow.ts:34-153`; `src\lib\post-policy.ts:5-47` |
| Publishing workers and auto-media dispatch | `src\lib\publishing-worker.ts:10-100`; `src\lib\automatic-post-media.ts:7-42`; `src\app\api\jobs\route.ts:15-38`; `src\app\api\worker\route.ts:10-25` |
| Text AI and call-site costs | `src\lib\ai-engine.ts:17-102`; `src\app\api\ai\generate\route.ts:9-118` |
| Media reservation/worker/refunds | `src\lib\media-generation.ts:8-145`; `src\app\api\media\generate\route.ts:6-18`; `src\app\api\media\upload\route.ts:7-29` |
| Agent, campaigns and analytics | `src\app\api\agent\route.ts:9-131`; `src\app\api\campaigns\route.ts:7-95`; `src\app\app\analytics\page.tsx:8-39`; `src\components\AnalyticsClient.tsx:24-85` |
| MongoDB models and atomicity | `src\db\schema.ts:56-200,232-345,443-460,553`; `src\db\index.ts:1-175` |
| Encryption and runtime validation | `src\lib\crypto.ts:3-35`; `src\lib\runtime-config.ts:3-18` |
| Existing local regression assertions | `scripts\test-integration.mjs:23-105,131-134`; `scripts\test-social.mjs:248-261`; `scripts\test-media-generation.mjs:61-81`; `scripts\test-mongo.mjs:84-86` |
| Pure tests executed during this audit | `scripts\test-workflow.mjs:1-53`; `npm test` passed 13/13 |
| Guarded sample billing records | `scripts\fixtures\seed.ts:6-7,25-51` |

**Bottom line:** preserve the existing fail-closed payment actions until Stripe lifecycle processing, recurring allowances, durable accounting and consistent entitlement enforcement have been implemented and verified. This report is the only requested repository change from the audit.
