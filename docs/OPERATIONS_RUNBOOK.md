# Operations runbook

What the operator must set up and check outside the code before and after launch. Every item is a one-time setup or a
recurring check; none of them is done automatically by the application.

## 1. Background worker (required)

Publishing, video generation, planning, renewals and the spend guard all run in `POST /api/worker`.

- Enable the scheduler in `infra/worker-trigger.yaml` (EventBridge, once per minute, `Authorization: Bearer <WORKER_SECRET>`).
  See `docs/PUBLISHING_WORKFLOW.md`.
- After deploying, open **Admin → Operations**: the worker table must show a sweep from the last minute.

## 2. Monitoring and alerts

The application records **platform incidents** (Admin → Operations → Open incidents) and emails every operator account:

| Source | When |
|---|---|
| `request` | An unhandled server error in a page or API route (grouped by route). |
| `worker` | A worker phase throws, or reports platform failures (not customer-fixable ones such as a revoked token). |
| `billing` | The PayPal webhook fails with a server error (PayPal retries delivery). |
| `worker:stale` | No worker sweep for 10 minutes. Resolves itself when the worker runs again. |

An incident emails when it opens and then at most every 6 hours while it repeats. **Mark it resolved** once fixed; a new
occurrence reopens it. Email requires `SMTP_URL` and `MAIL_FROM` (see `docs/EMAIL_SETUP.md`).

The worker cannot report its own absence, so also add an **external uptime monitor** (UptimeRobot, Better Stack,
AWS Route 53 health checks, any of them):

- `GET https://<domain>/api/health` every 5 minutes: application and database up (200).
- `GET https://<domain>/api/health/worker` every 5 minutes: the worker is sweeping (200; 503 when it stopped). Calling it
  also opens the `worker:stale` incident, so operators get the email even if nobody opens the console.

## 3. MongoDB Atlas backups

- Enable **Cloud Backup** with continuous (point-in-time) restore on the production cluster.
- Once before launch, and then every quarter: restore a snapshot into a **new** cluster, point a local copy of the app at it
  (`MONGODB_URI`, `MONGODB_DB`), sign in and open a workspace. Write down the date and how long it took.
- Never restore over the production cluster without a fresh snapshot first.

## 4. Payments (PayPal live)

Before taking real money, with a real PayPal account and a small amount:

1. Buy the cheapest plan (monthly) → access and credits appear.
2. Wait for or simulate the renewal → a new credit window.
3. Cancel → access continues until the period ends.
4. Buy a credit pack → the credits appear; refund it in PayPal → the unused credits are revoked.
5. Check **Admin → Payments** and **Admin → Open incidents**: no webhook failures.

## 5. Provider balances

Runway and OpenAI are prepaid. Without balance, customers' videos and texts fail (credits are refunded automatically).

- Runway: enable auto-reload in the Runway dashboard, or check its balance there weekly.
- OpenAI: enable auto-recharge and a monthly budget alert in the OpenAI dashboard.
- The spend guard pauses managed AI if provider spend cannot be explained by credits charged (for example a leaked key);
  operators get an email and must resume it after reviewing.

## 6. Free trial

Every new account receives **100 managed AI credits once**, when it verifies its email (or an operator marks it verified).
They cover text and images; AI video and GIF need a paid plan. The provider cost is at most about USD 0.50 per account.
The grant is recorded in the audit log (`billing.trial_credits_granted`) and does not count as usage in AI costs.

## 7. Ownership and transfer (before a sale)

Everything a buyer needs must belong to the company account, not a personal one:

| Asset | Where |
|---|---|
| Domain and DNS | Registrar account |
| Hosting | AWS account (Amplify, S3, EventBridge, SES) |
| Database | MongoDB Atlas organization |
| Payments | PayPal business account and its REST app |
| AI providers | OpenAI organization, Runway organization |
| Social developer apps | Meta (Facebook, Instagram, Threads), TikTok, LinkedIn, X, Pinterest, Google (YouTube) |
| Email | SMTP provider |
| Source code | GitHub organization |

Social platform approvals belong to the developer app: transferring the app (or the business account that owns it)
transfers the approval.

## 8. Third-party licences

| Component | Licence | Use |
|---|---|---|
| Poppins font (`assets/fonts`) | SIL Open Font License 1.1 (`assets/fonts/OFL.txt`) | Video captions, hooks and closing cards |
| FFmpeg (`ffmpeg-static`) | GPL-3.0-or-later | Run as a separate program on the server to convert and compose media; not linked into or distributed with the application |
| npm dependencies | See `package.json`; run `npx license-checker --summary` for the full list | Application |

## 9. Support

- Publish one support address on the site and in the emails.
- Answer within one business day.
- For "my video came out wrong": check the asset and its prompt in Admin. A clip that fails automatically is already
  refunded; for a clip that finished but is unusable, use **Admin → Workspaces → (workspace) → Return credits**,
  with the reason. They are added as permanent credits and recorded in the audit log.
