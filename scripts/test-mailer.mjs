import assert from "node:assert/strict";
import "./register-ts.mjs";

const { default: nodemailer } = await import("nodemailer");
const { createMailTransport, isValidMailFrom, mailReadiness, renderMail, sendMail, validateMailConfig } = await import("../src/lib/mailer.ts");
const { sendInvitationEmail } = await import("../src/lib/account-email.ts");

const originalTransport = nodemailer.createTransport;
const originalEnv = Object.fromEntries(["SMTP_URL", "MAIL_FROM", "APP_URL"].map(key => [key, process.env[key]]));
try {
  // Configuration validation
  assert.doesNotThrow(() => validateMailConfig({}));
  assert.doesNotThrow(() => validateMailConfig({ SMTP_URL: "smtps://u:p@smtp.example.test:465", MAIL_FROM: '"Support" <support@example.test>' }));
  assert.throws(() => validateMailConfig({ MAIL_FROM: "support@example.test" }), /together/);
  assert.throws(() => validateMailConfig({ SMTP_URL: "smtp://smtp.example.test" }), /together/);
  assert.throws(() => validateMailConfig({ SMTP_URL: "https://smtp.example.test", MAIL_FROM: "a@example.test" }), /smtp/);
  assert.throws(() => validateMailConfig({ SMTP_URL: "smtps://secret-marker@[", MAIL_FROM: "a@example.test" }), error => !String(error.message).includes("secret-marker"));
  assert.throws(() => validateMailConfig({ SMTP_URL: "smtp://smtp.example.test", MAIL_FROM: "not an address" }), /MAIL_FROM/);
  assert.ok(isValidMailFrom("POSTIF-AI <no-reply@example.test>"));
  assert.ok(!isValidMailFrom("Name\r\nBcc: x@example.test <a@example.test>"));

  // One transport factory: TLS required except on loopback, implicit TLS for smtps.
  const seen = [];
  nodemailer.createTransport = options => { seen.push(options); return { sendMail: async message => ({ accepted: [message.to], message }), close() {} }; };
  process.env.SMTP_URL = "smtp://user%40x:p%3Ass@smtp.example.test"; createMailTransport();
  assert.deepEqual([seen[0].port, seen[0].secure, seen[0].requireTLS, seen[0].auth.user, seen[0].auth.pass], [587, false, true, "user@x", "p:ss"]);
  process.env.SMTP_URL = "smtps://smtp.example.test"; createMailTransport();
  assert.deepEqual([seen[1].port, seen[1].secure, seen[1].requireTLS, seen[1].auth], [465, true, false, undefined]);
  process.env.SMTP_URL = "smtp://localhost:1025"; createMailTransport();
  assert.deepEqual([seen[2].port, seen[2].requireTLS], [1025, false], "Local catchers such as Mailpit work without TLS");

  // Rendering escapes user-controlled content.
  const rendered = renderMail({ heading: "<b>Hi</b>", paragraphs: ["a & b"], actionLabel: "Go", actionUrl: "https://app.example.test/x?a=1&b=2" });
  assert.match(rendered.html, /&lt;b&gt;Hi&lt;\/b&gt;/);
  assert.match(rendered.html, /a &amp; b/);
  assert.match(rendered.text, /https:\/\/app\.example\.test\/x\?a=1&b=2/);

  // Delivery deadline is enforced even if the transport hangs.
  nodemailer.createTransport = () => ({ sendMail: () => new Promise(() => {}), close() {} });
  process.env.MAIL_FROM = "support@example.test";
  await assert.rejects(sendMail({ to: "a@example.test", subject: "s", text: "t" }, { connection: 20, socket: 20 }), /deadline/);

  // Invitations are localized and skipped when mail is not configured.
  const messages = [];
  nodemailer.createTransport = () => ({ sendMail: async message => { messages.push(message); return {}; }, close() {} });
  process.env.SMTP_URL = "smtps://smtp.example.test"; process.env.APP_URL = "https://app.example.test";
  assert.ok(mailReadiness());
  assert.equal(await sendInvitationEmail({ to: "new@example.test", inviterName: "Ana", workspaceName: "Acme <Corp>", role: "editor", locale: "es" }), true);
  assert.equal(messages[0].to, "new@example.test");
  assert.match(messages[0].subject, /Ana te invitó a Acme <Corp>/);
  assert.match(messages[0].html, /Acme &lt;Corp&gt;/);
  assert.match(messages[0].text, /https:\/\/app\.example\.test\/login\?next=\/app\/workspaces/);
  delete process.env.SMTP_URL;
  assert.equal(await sendInvitationEmail({ to: "new@example.test", inviterName: "Ana", workspaceName: "Acme", role: "editor" }), false);
  assert.equal(messages.length, 1);
  // Stored notifications carry keys + values and render in each reader's language.
  const { notificationFields, localizeNotification, notificationActionLabel } = await import("../src/lib/notification-text.ts");
  const stored = notificationFields({ titleKey: "notify.publishFailed.title", messageKey: "notify.publishFailed.detail", values: { post: "Launch {post}", detail: "HTTP 400" } });
  assert.equal(stored.title, "Publishing failed");
  assert.equal(stored.message, "\"Launch {post}\": HTTP 400", "Values are inserted once, never re-interpolated");
  assert.deepEqual(localizeNotification(stored, "es"), { title: "La publicación falló", message: "\"Launch {post}\": HTTP 400" });
  assert.equal(localizeNotification(stored, "de").title, "Veröffentlichung fehlgeschlagen");
  assert.equal(localizeNotification(stored, "xx").title, "Publishing failed", "Unknown locales fall back to English");
  assert.deepEqual(localizeNotification({ title: "Legacy", message: "Old row" }, "es"), { title: "Legacy", message: "Old row" }, "Rows without keys keep their stored text");
  assert.equal(localizeNotification({ ...stored, titleKey: "no.such.key" }, "es").title, "Publishing failed");
  assert.throws(() => notificationFields({ titleKey: "no.such.key", messageKey: "notify.published.message" }), /Unknown notification/);
  assert.equal(notificationActionLabel("pt-BR"), "Abrir POSTIF-AI");
  console.log("Mailer checks passed: config validation, shared TLS policy, escaping, deadlines, localized invitations and notifications.");
} finally {
  nodemailer.createTransport = originalTransport;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}
