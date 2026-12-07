import type { NextConfig } from "next";

const config: NextConfig = {
  // tsc -b and ESLint check the shop with the rest of the repo (make lint).
  typescript: { ignoreBuildErrors: true },
};

export default config;
