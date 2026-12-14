import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { accountEmailLimits, accountTokens } from "@/db/account-schema";
import { generateSessionToken, hashPassword, hashToken } from "./crypto";
import { WorkflowError } from "./post-policy";
import { mailReadiness, renderMail, sendMail } from "./mailer";
import { grantTrialCredits } from "./trial-credits";
import { translate } from "@/i18n/config";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/locale";

type Purpose = "verify_email" | "reset_password";

export async function requestAccountEmail(email: string, purpose: Purpose, locale: Locale = DEFAULT_LOCALE) {
  if (!mailReadiness()) throw new WorkflowError("Account email is unavailable until SMTP is configured.", 503);
  const [user] = await db.find(users, { email });
  if (!user || (purpose === "verify_email" && user.emailVerified)) return;
  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  await db.transaction(async tx => {
    await tx.find(users, { id: user.id }, { lock: true });
    const key = `${purpose}:${user.id}`;
    const [limit] = await tx.find(accountEmailLimits, { key });
    if (limit && limit.requestedAt.getTime() > Date.now() - 60000) throw new WorkflowError("Please wait a minute before requesting another email.", 429);
    await tx.upsert(accountEmailLimits, "key", { key, userId: user.id, requestedAt: new Date() }, { requestedAt: new Date() });
    await tx.remove(accountTokens, { userId: user.id, purpose });
    await tx.insert(accountTokens, { tokenHash, userId: user.id, purpose, expiresAt: new Date(Date.now() + (purpose === "reset_password" ? 30 : 60) * 60000) });
  });
  const url = new URL(purpose === "reset_password" ? "/reset-password" : "/verify-email", process.env.APP_URL);
  url.hash = `token=${rawToken}`;
  const t = (key: string) => translate(locale, key);
  const kind = purpose === "reset_password" ? "reset" : "verify";
  const body = renderMail({
    heading: t(`email.${kind}.heading`), paragraphs: [t(`email.${kind}.body`)],
    actionLabel: t(`email.${kind}.action`), actionUrl: url.href, footer: t("email.footer.ignore"),
  });
  try {
    await sendMail({ to: email, subject: t(`email.${kind}.subject`), ...body });
  } catch (error) {
    await db.remove(accountTokens, { tokenHash });
    // SMTP replies (e.g. "554 Message rejected: Email address is not verified") never contain credentials.
    const smtp = error as { code?: string; responseCode?: number; response?: string };
    console.error("Account email delivery failed", { purpose, code: smtp?.code, responseCode: smtp?.responseCode, response: smtp?.response?.slice(0, 300) });
    throw new WorkflowError("Account email could not be delivered. Try again later.", 503);
  }
}

/** Best-effort invitation notice. The invitee still has to sign in with this address and verify it to accept. */
export async function sendInvitationEmail(input: { to: string; inviterName: string; workspaceName: string; role: string; locale?: Locale }) {
  if (!mailReadiness()) return false;
  const locale = input.locale ?? DEFAULT_LOCALE;
  const values = { inviter: input.inviterName, workspace: input.workspaceName, role: translate(locale, `customer.status.${input.role}`), email: input.to };
  const t = (key: string) => translate(locale, key, values);
  const url = new URL("/login?next=/app/workspaces", process.env.APP_URL);
  await sendMail({
    to: input.to, subject: t("email.invite.subject"),
    ...renderMail({ heading: t("email.invite.heading"), paragraphs: [t("email.invite.body"), t("email.invite.steps")],
      actionLabel: t("email.invite.action"), actionUrl: url.href, footer: t("email.invite.footer") }),
  });
  return true;
}

export async function completeAccountAction(rawToken: string, purpose: Purpose, password?: string) {
  if (!/^[a-f0-9]{64}$/.test(rawToken)) throw new WorkflowError("This link is invalid or expired.");
  if (purpose === "reset_password" && (!password || password.length < 12 || password.length > 1024)) throw new WorkflowError("Use a password of 12 to 1024 characters.");
  const passwordHash = purpose === "reset_password" ? hashPassword(password!) : null;
  return db.transaction(async tx => {
    const [token] = await tx.find(accountTokens, { tokenHash: hashToken(rawToken), purpose }, { lock: true });
    if (!token || token.expiresAt <= new Date()) throw new WorkflowError("This link is invalid or expired.");
    await tx.find(users, { id: token.userId }, { lock: true });
    if (passwordHash) {
      await tx.update(users, { id: token.userId }, { passwordHash, emailVerified: true });
      await grantTrialCredits(tx, token.userId, "account-verification");
      await tx.remove(sessions, { userId: token.userId });
      await tx.remove(accountTokens, { userId: token.userId });
    } else {
      await tx.update(users, { id: token.userId }, { emailVerified: true });
      await grantTrialCredits(tx, token.userId, "account-verification");
      await tx.remove(accountTokens, { tokenHash: token.tokenHash });
    }
    return { ok: true };
  });
}
