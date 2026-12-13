import { NextResponse, after } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/db";
import { users, sessions, workspaces, workspaceMembers, brands, aiConfigurations, agentConfigurations } from "@/db/schema";
import { eq } from "@/db/filters";
import { generateSessionToken, hashPassword, hashToken, verifyPassword, } from "@/lib/crypto";
import { getAuthContext, SESSION_COOKIE_NAME } from "@/lib/auth";
import { completeAccountAction, requestAccountEmail } from "@/lib/account-email";
import { WorkflowError } from "@/lib/post-policy";
import { validateAccountRegistration } from "@/lib/account-registration";
import { mailReadiness } from "@/lib/mailer";
import { assertLoginAllowed, clearLoginFailures, clientIp, consumeRegistrationAttempt, recordLoginFailure } from "@/lib/login-throttle";
import { getRequestLocale } from "@/i18n/server";
import { isLocale, LOCALE_COOKIE, type Locale } from "@/i18n/locale";

/** Sends after the response, so timing, cooldowns and SMTP failures never reveal whether an account exists. */
function sendAccountEmailAfterResponse(email: string, purpose: "verify_email" | "reset_password", locale: Locale) {
    after(async () => {
        try {
            await requestAccountEmail(email, purpose, locale);
        }
        catch (error) {
            console.error("Account email was not sent", { purpose, type: error instanceof Error ? error.name : "unknown" });
        }
    });
}
export async function POST(req: Request) {
    try {
        const body = await req.json();
        const action = body.action as string;
        if (action === "logout") {
            const cookieStore = await cookies();
            const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
            if (rawToken) {
                await db.remove(sessions, eq("tokenHash", hashToken(rawToken)));
            }
            cookieStore.delete(SESSION_COOKIE_NAME);
            return NextResponse.json({ ok: true });
        }
        if (action === "recover_password") {
            const email = String(body.email || "").trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new WorkflowError("Enter a valid email address.");
            if (!mailReadiness()) throw new WorkflowError("Account email is unavailable until SMTP is configured.", 503);
            sendAccountEmailAfterResponse(email, "reset_password", await getRequestLocale());
            return NextResponse.json({ ok: true, message: "If this email has an account, a recovery link has been sent." });
        }
        if (action === "send_verification") {
            const ctx = await getAuthContext();
            if (!ctx) throw new WorkflowError("Sign in to verify your email.", 401);
            await requestAccountEmail(ctx.user.email, "verify_email", await getRequestLocale());
            return NextResponse.json({ ok: true });
        }
        if (action === "set_locale") {
            if (!isLocale(body.locale)) throw new WorkflowError("Unsupported application language.");
            const ctx = await getAuthContext();
            if (!ctx) return NextResponse.json({ ok: true, saved: false });
            if (ctx.user.locale !== body.locale) await db.update(users, { id: ctx.user.id }, { locale: body.locale });
            return NextResponse.json({ ok: true, saved: true });
        }
        if (action === "verify_email" || action === "reset_password") {
            const result = await completeAccountAction(String(body.token || ""), action, typeof body.password === "string" ? body.password : undefined);
            return NextResponse.json(result);
        }
        if (action === "login") {
            const email = String(body.email || "").trim().toLowerCase();
            const password = String(body.password || "");
            if (email.length > 254 || password.length > 1024) throw new WorkflowError("Invalid email or password.");
            const ip = clientIp(req.headers);
            await assertLoginAllowed(email, ip);
            const [user] = await db.find(users, eq("email", email), {});
            if (!user || !verifyPassword(password, user.passwordHash)) {
                await recordLoginFailure(email, ip);
                return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
            }
            await clearLoginFailures(email);
            const token = generateSessionToken();
            const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
            await db.insert(sessions, {
                userId: user.id,
                tokenHash: hashToken(token),
                expiresAt,
            });
            const cookieStore = await cookies();
            // Remember an explicitly chosen language so emails and push notifications use it.
            const chosenLocale = cookieStore.get(LOCALE_COOKIE)?.value;
            if (isLocale(chosenLocale) && user.locale !== chosenLocale) await db.update(users, { id: user.id }, { locale: chosenLocale });
            cookieStore.set(SESSION_COOKIE_NAME, token, {
                httpOnly: true,
                secure: process.env.NODE_ENV === "production",
                sameSite: "lax",
                path: "/",
                expires: expiresAt,
            });
            return NextResponse.json({ ok: true, redirectTo: user.systemRole === "operator" ? "/app/admin" : "/app" });
        }
        if (action === "register") {
            const { name, email, password } = validateAccountRegistration(body);
            const workspaceName = String(body.workspaceName || `${name}'s Workspace`).trim();
            if (workspaceName.length > 300) {
                return NextResponse.json({ error: "Please provide a name, valid email, and a password of at least 12 characters." }, { status: 400 });
            }
            await consumeRegistrationAttempt(clientIp(req.headers));
            const existing = await db.find(users, eq("email", email), {});
            if (existing.length > 0) {
                return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
            }
            const passwordHash = hashPassword(password);
            const { newUser, ws } = await db.transaction(async tx => {
            const [newUser] = await tx.insert(users, {
                name,
                email,
                passwordHash,
                systemRole: "user",
                emailVerified: false,
                locale: await getRequestLocale(),
            });
            const slug = `${workspaceName
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "")}-${crypto.randomUUID()}`;
            const [ws] = await tx.insert(workspaces, {
                name: workspaceName,
                slug,
                ownerId: newUser.id,
                planSlug: "free",
                billingCycle: "monthly",
                aiBillingMode: "byok",
                aiCreditsBalance: 0,
                aiCreditsMonthlyAllowance: 0,
                postsPublishedThisMonth: 0,
            });
            await tx.insert(workspaceMembers, {
                workspaceId: ws.id,
                userId: newUser.id,
                invitedEmail: newUser.email,
                memberName: newUser.name,
                role: "owner",
                status: "active",
            });
            const [brand] = await tx.insert(brands, {
                workspaceId: ws.id,
                name: workspaceName,
            });
            await tx.insert(aiConfigurations, {
                workspaceId: ws.id,
                provider: "openai",
                mode: "byok",
                preferredModel: "gpt-4o-mini",
            });
            await tx.insert(agentConfigurations, {
                workspaceId: ws.id,
                brandId: brand.id,
                mode: "manual",
                allowedPlatforms: [],
            });
            return { newUser, ws };
            });
            const token = generateSessionToken();
            const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
            await db.insert(sessions, {
                userId: newUser.id,
                tokenHash: hashToken(token),
                activeWorkspaceId: ws.id,
                expiresAt,
            });
            const cookieStore = await cookies();
            cookieStore.set(SESSION_COOKIE_NAME, token, {
                httpOnly: true,
                secure: process.env.NODE_ENV === "production",
                sameSite: "lax",
                path: "/",
                expires: expiresAt,
            });
            // Account creation and sign-in must neither wait for nor fail on SMTP.
            if (mailReadiness()) sendAccountEmailAfterResponse(newUser.email, "verify_email", await getRequestLocale());
            return NextResponse.json({ ok: true, redirectTo: "/onboarding" });
        }
        if (action === "switch_workspace") {
            const workspaceId = Number(body.workspaceId);
            const ctx = await getAuthContext();
            if (!ctx || !ctx.workspaces.some(workspace => workspace.id === workspaceId)) {
                return NextResponse.json({ error: "Workspace access denied." }, { status: 403 });
            }
            const cookieStore = await cookies();
            const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
            if (rawToken) {
                await db.update(sessions, eq("tokenHash", hashToken(rawToken)), { activeWorkspaceId: workspaceId });
            }
            return NextResponse.json({ ok: true });
        }
        return NextResponse.json({ error: "Unsupported auth action" }, { status: 400 });
    }
    catch (err) {
        if (err instanceof WorkflowError) return NextResponse.json({ error: err.message }, { status: err.status });
        console.error("Authentication request failed", { type: err instanceof Error ? err.name : "unknown" });
        return NextResponse.json({ error: "Authentication request failed" }, { status: 500 });
    }
}
