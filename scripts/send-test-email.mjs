// Usage: npm run mail:test -- recipient@example.com
// Loads .env.local (then .env), validates SMTP settings and sends one message. Never prints credentials.
import "./register-ts.mjs";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local", quiet: true });
dotenv.config({ quiet: true });
const to = process.argv[2];
if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
  console.error("Usage: npm run mail:test -- recipient@example.com");
  process.exit(2);
}
const { validateMailConfig, mailReadiness, sendMail, renderMail } = await import("../src/lib/mailer.ts");
try {
  validateMailConfig();
  if (!mailReadiness()) throw new Error("SMTP_URL, MAIL_FROM and APP_URL must all be set.");
  const smtp = new URL(process.env.SMTP_URL);
  console.log(`Sending via ${smtp.protocol}//${smtp.hostname}:${smtp.port || (smtp.protocol === "smtps:" ? 465 : 587)} as ${process.env.MAIL_FROM} ...`);
  const info = await sendMail({ to, subject: "POSTIF-AI SMTP test", ...renderMail({
    heading: "SMTP is working", paragraphs: ["This test message was sent by scripts/send-test-email.mjs."],
    actionLabel: "Open POSTIF-AI", actionUrl: process.env.APP_URL,
  }) }, { connection: 10000, socket: 20000 });
  console.log("Accepted by server:", (info.accepted ?? []).join(", ") || "(none)", "| rejected:", (info.rejected ?? []).join(", ") || "(none)");
} catch (error) {
  console.error("SMTP test failed:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
  if (error && typeof error === "object" && "code" in error) console.error("Code:", error.code, "| Response:", error.response ?? "-");
  process.exit(1);
}
