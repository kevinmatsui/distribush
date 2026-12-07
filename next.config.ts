import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // pg-boss and postgres are server-only and must not be bundled.
  serverExternalPackages: ["pg-boss", "postgres"],
  // CSV/JSON imports (T07) send the file text to a server action; files are capped at 2 MB
  // (lib/sources/fields.ts IMPORT_MAX_BYTES), plus room for the mapping and encoding overhead.
  experimental: { serverActions: { bodySizeLimit: "3mb" } },
};

export default nextConfig;
