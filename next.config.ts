import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // node:sqlite is a Node builtin; keep it out of the bundler's hands.
  serverExternalPackages: ["node:sqlite"],
  async redirects() {
    return [
      { source: "/login", destination: "/signin", permanent: false },
      { source: "/discover", destination: "/dashboard/discover", permanent: false },
      { source: "/profile", destination: "/dashboard/profile", permanent: false },
      { source: "/trips", destination: "/dashboard/trips", permanent: false },
      { source: "/trips/:id", destination: "/dashboard/trips/:id", permanent: false },
      { source: "/mystery", destination: "/dashboard/mystery", permanent: false },
      { source: "/mystery/:id", destination: "/dashboard/mystery/:id", permanent: false },
      { source: "/account/credits", destination: "/dashboard/credits", permanent: false },
      { source: "/redeem", destination: "/dashboard/redeem", permanent: false },
      { source: "/admin", destination: "/dashboard/admin", permanent: false },
    ];
  },
};

export default nextConfig;
