import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // pg-boss and postgres are server-only and must not be bundled.
  serverExternalPackages: ["pg-boss", "postgres"],
};

export default nextConfig;
