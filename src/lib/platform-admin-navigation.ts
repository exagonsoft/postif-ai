/** Operator console navigation, grouped by what the operator is doing. The first entry is the overview. */
export const PLATFORM_ADMIN_GROUPS = [
  { key: "start", items: [{ href: "/app/admin", label: "Overview" }] },
  { key: "customers", items: [
    { href: "/app/admin/customers", label: "Customers" },
    { href: "/app/admin/workspaces", label: "Workspaces" },
    { href: "/app/admin/metrics", label: "Post metrics" },
  ] },
  { key: "revenue", items: [
    { href: "/app/admin/payments", label: "Payments" },
    { href: "/app/admin/subscriptions", label: "Subscriptions" },
    { href: "/app/admin/catalog", label: "Products & Plans" },
    { href: "/app/admin/ai-costs", label: "AI Costs" },
  ] },
  { key: "system", items: [
    { href: "/app/admin/operations", label: "Worker & Publishing" },
    { href: "/app/admin/audit", label: "Audit & Flag Registry" },
    { href: "/app/admin/admins", label: "ExagonSoft Administrators" },
    { href: "/app/admin/help", label: "Help" },
  ] },
] as const;
type NavItem = (typeof PLATFORM_ADMIN_GROUPS)[number]["items"][number];
export const PLATFORM_ADMIN_NAV: readonly NavItem[] = PLATFORM_ADMIN_GROUPS.flatMap(group => group.items as readonly NavItem[]);
export type PlatformAdminHref = NavItem["href"];

/** What needs the operator's attention, shown as badges in the navigation. */
export interface PlatformAttention { payments: number; failedJobs: number; aiPaused: boolean; incidents: number }
