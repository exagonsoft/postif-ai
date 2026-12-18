/**
 * In-app guides. Each topic's text lives in the translations as help.<audience>.<id>.title / .summary / .step1..N
 * (and an optional .tip), so every language has the same guide.
 */
export interface HelpTopic { id: string; steps: number; tip?: boolean; href?: string }

export const HELP_GUIDES = {
  user: [
    { id: "start", steps: 4, href: "/app" },
    { id: "channels", steps: 4, tip: true, href: "/app/social" },
    { id: "brand", steps: 4, tip: true, href: "/app/brand" },
    { id: "create", steps: 4, tip: true, href: "/app/studio" },
    { id: "schedule", steps: 4, href: "/app/calendar" },
    { id: "campaigns", steps: 3, href: "/app/campaigns" },
    { id: "media", steps: 3, tip: true, href: "/app/media" },
    { id: "credits", steps: 4, href: "/app/billing" },
    { id: "analytics", steps: 5, tip: true, href: "/app/analytics" },
    { id: "team", steps: 3, href: "/app/workspaces" },
    { id: "problems", steps: 4 },
  ],
  admin: [
    { id: "daily", steps: 4, href: "/app/admin" },
    { id: "payments", steps: 4, tip: true, href: "/app/admin/payments" },
    { id: "plans", steps: 4, tip: true, href: "/app/admin/catalog" },
    { id: "aicosts", steps: 4, href: "/app/admin/ai-costs" },
    { id: "metrics", steps: 3, href: "/app/admin/metrics" },
    { id: "operations", steps: 3, href: "/app/admin/operations" },
    { id: "customers", steps: 3, href: "/app/admin/customers" },
    { id: "security", steps: 3, href: "/app/admin/admins" },
  ],
} satisfies Record<"user" | "admin", HelpTopic[]>;
export type HelpAudience = keyof typeof HELP_GUIDES;
