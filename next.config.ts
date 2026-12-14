import type { NextConfig } from "next";

/**
 * Baseline security headers for every response. A full script/style Content-Security-Policy is deliberately
 * not set here: PayPal, OAuth providers and Next.js inline bootstrapping need a nonce-based policy first.
 * `frame-ancestors` alone is safe and blocks clickjacking.
 */
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self)" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  logging: {
    incomingRequests: { ignore: [/\/api\/social\/oauth\//, /\/app\/social(?:[/?]|$)/, /\/api\/media\/tiktok\//] },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Later entries win for the same header: OAuth callback pages must not leak codes via Referer.
      { source: "/app/social", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
  outputFileTracingIncludes: {
    "/*": ["./node_modules/ffmpeg-static/ffmpeg", "./node_modules/ffmpeg-static/ffmpeg.exe", "./assets/fonts/*.ttf"],
  },
  allowedDevOrigins: ['staging.postifai.app'],
};

export default nextConfig;
