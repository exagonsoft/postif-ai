export interface PlanDefinition {
  slug: string;
  catalogVersionId?: number;
  purchasable?: boolean;
  name: string;
  description?: string;
  tagline: string;
  monthlyPrice: number;
  annualMonthlyPrice: number;
  defaultAiMode: "managed" | "byok";
  allowsConfigurableAiMode: boolean;
  maxBrands: number;
  maxChannels: number;
  maxPostsPerMonth: number;
  includedMonthlyCredits: number;
  autopilotEnabled: boolean;
  teamCollaboration: boolean;
  campaignsEnabled: boolean;
  advancedAnalytics: boolean;
  conversationLimits: {
    contacts: number;
    activeAgents: number;
    publishedAutomations: number;
    monthlyAutomatedConversations: number;
    inboxSeats: number;
  };
  popular?: boolean;
  features: string[];
}

export const SUBSCRIPTION_PLANS: Record<PlanDefinition["slug"], PlanDefinition> = {
  free: {
    slug: "free",
    name: "Free",
    description: "Start creating and scheduling social content with your own OpenAI key.",
    tagline: "Plan and publish with your own OpenAI key.",
    monthlyPrice: 0,
    annualMonthlyPrice: 0,
    defaultAiMode: "byok",
    allowsConfigurableAiMode: false,
    maxBrands: 1,
    maxChannels: 2,
    maxPostsPerMonth: 5,
    includedMonthlyCredits: 0,
    autopilotEnabled: false,
    teamCollaboration: false,
    campaignsEnabled: false,
    advancedAnalytics: false,
    conversationLimits: { contacts: 0, activeAgents: 0, publishedAutomations: 0, monthlyAutomatedConversations: 0, inboxSeats: 0 },
    features: [
      "1 Brand Profile",
      "2 Connected Social Channels",
      "5 Published Posts / month",
      "Manual Publishing Approval",
      "Bring Your Own OpenAI API Key",
    ],
  },
  starter_byok: {
    slug: "starter_byok",
    name: "Starter BYOK",
    description: "Social content creation and scheduling for one brand, using your own OpenAI key.",
    tagline: "Bring your own OpenAI key and pay direct token rates.",
    monthlyPrice: 9,
    annualMonthlyPrice: 7,
    defaultAiMode: "byok",
    allowsConfigurableAiMode: false,
    maxBrands: 1,
    maxChannels: 3,
    maxPostsPerMonth: 30,
    includedMonthlyCredits: 0,
    autopilotEnabled: false,
    teamCollaboration: false,
    campaignsEnabled: true,
    advancedAnalytics: false,
    conversationLimits: { contacts: 0, activeAgents: 0, publishedAutomations: 0, monthlyAutomatedConversations: 0, inboxSeats: 0 },
    features: [
      "1 Brand Profile",
      "3 Connected Social Channels",
      "30 Published Posts / month",
      "Bring Your Own OpenAI API Key",
      "Multi-Platform Content Studio & Calendar",
    ],
  },
  starter_ai: {
    slug: "starter_ai",
    name: "Starter AI",
    description: "Social content creation and scheduling for one brand, with Managed AI credits included.",
    tagline: "Zero API setup with managed OpenAI credits included.",
    monthlyPrice: 19,
    annualMonthlyPrice: 15,
    defaultAiMode: "managed",
    allowsConfigurableAiMode: false,
    maxBrands: 1,
    maxChannels: 3,
    maxPostsPerMonth: 30,
    includedMonthlyCredits: 500,
    autopilotEnabled: false,
    teamCollaboration: false,
    campaignsEnabled: true,
    advancedAnalytics: false,
    conversationLimits: { contacts: 0, activeAgents: 0, publishedAutomations: 0, monthlyAutomatedConversations: 0, inboxSeats: 0 },
    features: [
      "1 Brand Profile",
      "3 Connected Social Channels",
      "30 Published Posts / month",
      "500 Managed AI Credits / month",
      "Smart Repurposing & Brand Discovery",
    ],
  },
  pro_byok: {
    slug: "pro_byok",
    name: "Pro BYOK",
    description: "Multi-brand social media planning and publishing with your own OpenAI key.",
    tagline: "Multi-brand growth engine powered by your own OpenAI key.",
    monthlyPrice: 24,
    annualMonthlyPrice: 19,
    defaultAiMode: "byok",
    allowsConfigurableAiMode: true,
    maxBrands: 3,
    maxChannels: 8,
    maxPostsPerMonth: 150,
    includedMonthlyCredits: 0,
    autopilotEnabled: true,
    teamCollaboration: true,
    campaignsEnabled: true,
    advancedAnalytics: true,
    conversationLimits: { contacts: 0, activeAgents: 0, publishedAutomations: 0, monthlyAutomatedConversations: 0, inboxSeats: 0 },
    features: [
      "3 Brand Profiles",
      "8 Connected Social Channels",
      "150 Published Posts / month",
      "Bring Your Own OpenAI API Key",
      "Assisted AI Marketing Agent & Analytics",
    ],
  },
  pro_ai: {
    slug: "pro_ai",
    name: "Pro AI",
    description: "Multi-brand social media planning and publishing with Managed AI credits included.",
    tagline: "Recurring AI planning with managed credits and review controls.",
    monthlyPrice: 49,
    annualMonthlyPrice: 39,
    defaultAiMode: "managed",
    allowsConfigurableAiMode: true,
    maxBrands: 3,
    maxChannels: 8,
    maxPostsPerMonth: 150,
    includedMonthlyCredits: 1000,
    autopilotEnabled: true,
    teamCollaboration: true,
    campaignsEnabled: true,
    advancedAnalytics: true,
    conversationLimits: { contacts: 0, activeAgents: 0, publishedAutomations: 0, monthlyAutomatedConversations: 0, inboxSeats: 0 },
    popular: true,
    features: [
      "3 Brand Profiles",
      "8 Connected Social Channels",
      "150 Published Posts / month",
      "1,000 Managed AI Credits / month",
      "Recurring AI Planning & Advanced Analytics",
    ],
  },
  agency: {
    slug: "agency",
    name: "Agency",
    description: "Manage client brands with team collaboration, approval workflows, and social content scheduling.",
    tagline: "Multi-client command center with RBAC and client approvals.",
    monthlyPrice: 99,
    annualMonthlyPrice: 79,
    defaultAiMode: "managed",
    allowsConfigurableAiMode: true,
    maxBrands: 15,
    maxChannels: 40,
    maxPostsPerMonth: 1000,
    includedMonthlyCredits: 3500,
    autopilotEnabled: true,
    teamCollaboration: true,
    campaignsEnabled: true,
    advancedAnalytics: true,
    conversationLimits: { contacts: 0, activeAgents: 0, publishedAutomations: 0, monthlyAutomatedConversations: 0, inboxSeats: 0 },
    features: [
      "Up to 15 Client Brands",
      "40 Connected Social Channels",
      "1,000 Published Posts / month",
      "3,500 Managed AI Credits or BYOK Toggle",
      "Role-Based Team & Client Approval Portals",
    ],
  },
};

export const BILLING_CURRENCY = "usd";

export const AI_OPERATION_COSTS: Record<string, { label: string; credits: number }> = {
  generate_posts: { label: "Multi-Platform Post Generation", credits: 10 },
  transform_post: { label: "Rewrite / Tone / Translate Action", credits: 4 },
  repurpose_content: { label: "Smart Content Repurposing", credits: 12 },
  campaign_blueprint: { label: "AI Campaign Plan Generator", credits: 18 },
  agent_strategy: { label: "AI Agent Weekly Plan & Strategy", credits: 15 },
  brand_analysis: { label: "AI Brand Analysis", credits: 4 },
  brand_strategy: { label: "AI Brand Content Strategy", credits: 6 },
  brand_section: { label: "AI Brand Section Refresh", credits: 3 },
  media_blueprint: { label: "AI Visual Prompt & Alt-Text", credits: 6 },
  // Rewrites a video or GIF request as a filmable shot; included in the video price, so it is not listed on pricing.
  video_direction: { label: "AI Video Direction", credits: 0 },
  // Checks a finished clip before delivery; included in the video price like the direction.
  video_review: { label: "AI Video Quality Check", credits: 0 },
  conversation_agent_test: { label: "AI Agent Sandbox Test", credits: 3 },
};

export function getPlanDefinition(planSlug: string): PlanDefinition {
  return (
    Object.hasOwn(SUBSCRIPTION_PLANS, planSlug)
      ? SUBSCRIPTION_PLANS[planSlug as PlanDefinition["slug"]]
      : SUBSCRIPTION_PLANS.free
  );
}
