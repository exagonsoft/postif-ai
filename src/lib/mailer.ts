import nodemailer from "nodemailer";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export interface MailTimeouts { connection?: number; socket?: number }
export interface MailMessage { to: string; subject: string; text: string; html?: string; messageId?: string }
export interface MailLayout { heading: string; paragraphs: string[]; actionLabel?: string; actionUrl?: string; footer?: string }

/** Accepts `user@example.com` or `Display Name <user@example.com>`. */
export function isValidMailFrom(value: string) {
  const trimmed = value.trim();
  if (ADDRESS.test(trimmed)) return true;
  const match = /^([^<>]*)<([^<>]+)>$/.exec(trimmed);
  return !!match && !/[\r\n]/.test(match[1]) && ADDRESS.test(match[2].trim());
}

/** Throws a descriptive error when SMTP settings are partial or malformed. Both empty is valid (email disabled). */
export function validateMailConfig(env: NodeJS.ProcessEnv = process.env) {
  if (Boolean(env.SMTP_URL) !== Boolean(env.MAIL_FROM)) throw new Error("Configure SMTP_URL and MAIL_FROM together, or leave both empty.");
  if (!env.SMTP_URL) return;
  let smtp: URL;
  try { smtp = new URL(env.SMTP_URL); } catch { throw new Error("SMTP_URL must be a valid smtp:// or smtps:// URL."); }
  if (!["smtp:", "smtps:"].includes(smtp.protocol) || !smtp.hostname) throw new Error("SMTP_URL must use smtp:// or smtps:// with a host.");
  if (!isValidMailFrom(env.MAIL_FROM!)) throw new Error("MAIL_FROM must be an address such as no-reply@example.com or \"POSTIF-AI <no-reply@example.com>\".");
}

export function mailReadiness(env: NodeJS.ProcessEnv = process.env) {
  return !!(env.SMTP_URL && env.MAIL_FROM && env.APP_URL);
}

/**
 * The single place SMTP transports are built. TLS is mandatory (implicit for smtps://, STARTTLS for smtp://)
 * except for loopback hosts, so local catchers such as Mailpit or MailHog work in development.
 */
export function createMailTransport({ connection = 5000, socket = 10000 }: MailTimeouts = {}) {
  if (!process.env.SMTP_URL) throw new Error("SMTP is not configured.");
  const smtp = new URL(process.env.SMTP_URL);
  if (!["smtp:", "smtps:"].includes(smtp.protocol)) throw new Error("Invalid SMTP URL.");
  const secure = smtp.protocol === "smtps:";
  return nodemailer.createTransport({
    host: smtp.hostname,
    port: Number(smtp.port || (secure ? 465 : 587)),
    secure,
    requireTLS: !secure && !LOOPBACK_HOSTS.has(smtp.hostname),
    auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
    connectionTimeout: connection, greetingTimeout: connection, socketTimeout: socket,
  });
}

/** Sends one message and always closes the transport. Rejects if delivery fails or exceeds the socket timeout. */
export async function sendMail(message: MailMessage, timeouts: MailTimeouts = {}) {
  const transport = createMailTransport(timeouts);
  const limit = timeouts.socket ?? 10000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      transport.sendMail({ from: process.env.MAIL_FROM, ...message }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { transport.close(); reject(new Error("Mail delivery deadline exceeded.")); }, limit); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    transport.close();
  }
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]!);
}

/** Renders a plain-text body and a minimal, client-safe HTML body from the same content. */
export function renderMail({ heading, paragraphs, actionLabel, actionUrl, footer }: MailLayout) {
  const text = [heading, "", ...paragraphs.flatMap(p => [p, ""]), ...(actionUrl ? [actionUrl, ""] : []), ...(footer ? [footer] : [])].join("\n").trim();
  const button = actionUrl && actionLabel
    ? `<p style="margin:28px 0"><a href="${escapeHtml(actionUrl)}" style="background:#0891b2;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">${escapeHtml(actionLabel)}</a></p>`
      + `<p style="font-size:12px;color:#64748b;word-break:break-all">${escapeHtml(actionUrl)}</p>`
    : "";
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a">`
    + `<div style="max-width:560px;margin:0 auto;padding:32px 24px"><div style="background:#ffffff;border-radius:12px;padding:32px">`
    + `<p style="margin:0 0 24px;font-weight:800;letter-spacing:.04em;color:#0891b2">POSTIF-AI</p>`
    + `<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(heading)}</h1>`
    + paragraphs.map(p => `<p style="font-size:15px;line-height:1.6;margin:0 0 12px">${escapeHtml(p)}</p>`).join("")
    + button
    + (footer ? `<p style="font-size:13px;color:#64748b;margin:24px 0 0">${escapeHtml(footer)}</p>` : "")
    + `</div></div></body></html>`;
  return { text, html };
}
