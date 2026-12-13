# Email (SMTP) setup

POSTIF-AI sends email through any standard SMTP server. Two variables turn it on:

| Variable | Example | Notes |
| --- | --- | --- |
| `SMTP_URL` | `smtps://USER:PASS@email-smtp.sa-east-1.amazonaws.com:465` | `smtps://` = implicit TLS (port 465). `smtp://` = STARTTLS (port 587), and TLS is **required** unless the host is `localhost`. URL-encode `USER` and `PASS`. |
| `MAIL_FROM` | `POSTIF-AI <no-reply@yourdomain.com>` | Plain address or `Name <address>`. Must be a sender your provider has verified. |

Set **both or neither**. If only one is set, the app refuses to start. `APP_URL` must also be set, because it's used to build the links in emails.

What email enables:
- account verification and password recovery
- workspace invitations
- email notifications (users opt in under Settings → Notifications)

Account and invitation emails use the language of whoever triggered them. Notifications use each recipient's saved language, which is stored when they sign up, sign in or change the language.

Code: `src/lib/mailer.ts` (transport, validation, HTML layout), `src/lib/account-email.ts`, `src/lib/notification-service.ts`.

---

## Option A: Local development with Mailpit (5 minutes, no real email sent)

1. Start Mailpit (Docker):
   ```sh
   docker run -d --name mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit
   ```
   Or install the binary from https://mailpit.axllent.org and run `mailpit`.
2. In `.env.local`:
   ```env
   SMTP_URL=smtp://localhost:1025
   MAIL_FROM=POSTIF-AI <no-reply@localhost.test>
   APP_URL=http://localhost:3000
   ```
3. Send a test email: `npm run mail:test -- you@example.com`
4. Open http://localhost:8025 to see the message. Every email the app sends (signup verification, password reset, invitations, notifications) lands there.

---

## Option B: Production with Amazon SES (recommended; the app already runs on AWS in `sa-east-1`)

### 1. Verify your sending domain
1. AWS Console → **Amazon SES** → choose the region you will send from (for example **South America (São Paulo) sa-east-1**). SES identities and SMTP credentials only work in their own region.
2. **Configuration → Identities → Create identity → Domain**, and enter `yourdomain.com`.
3. Keep **Easy DKIM** (RSA 2048) enabled. SES shows **3 CNAME records**.
4. Add those CNAMEs at your DNS provider. If the domain is in Route 53, SES can add them for you.
5. Wait until the identity shows **Verified** (usually minutes, up to 72 h).

### 2. Add SPF and DMARC (improves deliverability)
- **Custom MAIL FROM** (optional but recommended): on the identity, set e.g. `mail.yourdomain.com`, then add the MX and SPF TXT records SES shows (`v=spf1 include:amazonses.com ~all`).
- **DMARC**: add a TXT record at `_dmarc.yourdomain.com`:
  ```
  v=DMARC1; p=none; rua=mailto:dmarc@yourdomain.com
  ```
  Tighten to `p=quarantine` once reports look clean.

### 3. Leave the SES sandbox
New SES accounts can only send **to verified addresses**, which means real users won't receive anything.
1. SES → **Account dashboard → Request production access**.
2. Mail type **Transactional**. Describe the use: account verification, password reset, team invitations and opt-in notifications; recipients are registered users; bounces and complaints are monitored.
3. Approval usually takes about 24 h. Until then, verify your own test inbox under Identities → **Email address**.

### 4. Create SMTP credentials
1. SES → **SMTP settings → Create SMTP credentials**. This creates an IAM user with `ses:SendRawEmail`.
2. Download the **SMTP user name** and **SMTP password**. These are *not* your IAM access keys, and the password is shown only once.
3. Note the endpoint: `email-smtp.<region>.amazonaws.com` (for example `email-smtp.sa-east-1.amazonaws.com`).

### 5. Build `SMTP_URL`
SES passwords often contain `/`, `+` or `=`, which **must be URL-encoded**. Generate the URL locally, without putting the password in your shell history:
```sh
node -e "const rl=require('readline').createInterface({input:process.stdin,output:process.stdout});rl.question('SMTP user: ',u=>rl.question('SMTP password: ',p=>{console.log('smtps://'+encodeURIComponent(u)+':'+encodeURIComponent(p)+'@email-smtp.sa-east-1.amazonaws.com:465');rl.close()}))"
```
Result shape: `smtps://AKIA...:BHk%2Fabc%2B...@email-smtp.sa-east-1.amazonaws.com:465`

### 6. Configure the app
**Local** (`.env.local`):
```env
SMTP_URL=smtps://...:...@email-smtp.sa-east-1.amazonaws.com:465
MAIL_FROM=POSTIF-AI <no-reply@yourdomain.com>
```
Then run `npm run mail:test -- you@yourdomain.com`.

**Amplify**: Console → your app → **Hosting → Environment variables**. Add `SMTP_URL` and `MAIL_FROM` for the branch and **redeploy**. The build copies the allow-listed variables in `config/amplify-env.json` into `.env.production` (see `docs/AMPLIFY_ENV_CONFIGURATION.md`). Startup validation fails fast on a malformed value.

### 7. Verify end to end
1. Register a new account. The verification email arrives, and the link opens `/verify-email`.
2. On `/login`, use **Forgot password**. The reset email arrives, and the link works once within 30 minutes.
3. Invite a teammate from Workspaces. They receive the invitation email.
4. Enable email under Settings → Notifications and trigger an approval. The email is sent on the next worker run (`/api/worker`).
5. `/api/worker/status` should report `notifications.email: true`.

### 8. Operate it
- **Bounces and complaints**: SES → Configuration sets / Virtual Deliverability Manager, or SNS notifications to your inbox. Keep the bounce rate under 5% and complaints under 0.1%, or SES may pause sending.
- **Quotas**: Account dashboard shows the daily quota and send rate. Request increases there.
- **Rotate credentials**: create new SMTP credentials, update `SMTP_URL` in Amplify, redeploy, then delete the old IAM SMTP user.

---

## Other providers

Any SMTP provider works. Use its host, port and credentials in the same URL format:

| Provider | `SMTP_URL` |
| --- | --- |
| Resend | `smtps://resend:RE_API_KEY@smtp.resend.com:465` |
| Postmark | `smtp://SERVER_TOKEN:SERVER_TOKEN@smtp.postmarkapp.com:587` |
| Brevo | `smtp://LOGIN:SMTP_KEY@smtp-relay.brevo.com:587` |
| Google Workspace (low volume only) | `smtps://you%40yourdomain.com:APP_PASSWORD@smtp.gmail.com:465` |

In every case, verify the sending domain (SPF/DKIM) with the provider and use a `MAIL_FROM` on that domain.

---

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| App won't start: *Configure SMTP_URL and MAIL_FROM together* | Only one of the two is set. Set both, or clear both to disable email. |
| *MAIL_FROM must be an address...* | Use `no-reply@domain.com` or `Name <no-reply@domain.com>`. No `mailto:`. |
| `535 Authentication Credentials Invalid` | Wrong SES SMTP user/password, password not URL-encoded, or credentials from a different region than the endpoint. |
| `554 Message rejected: Email address is not verified` | SES sandbox, or `MAIL_FROM` domain not verified. See steps 1 and 3. |
| `ETIMEDOUT` / `ECONNREFUSED` | Port blocked by the network (try 465 ↔ 587) or wrong host. Many ISPs block port 25. |
| `Must issue a STARTTLS command first` / TLS errors | Use `smtps://...:465`, or `smtp://...:587` with a server that supports STARTTLS. |
| Forgot password says "sent" but nothing arrives | Intended: the response never reveals whether an account exists. Check the server logs for `Account email was not sent`. |
| Notification emails stay queued | User hasn't enabled email notifications, or the worker isn't being triggered. Check `/api/worker/status`. |
| SMTP can't be set up yet, but someone must accept an invitation | A platform admin can open the account in `/app/admin/customers/<id>` and use **Mark email as verified**. |
