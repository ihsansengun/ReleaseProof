/** @type {import('next').NextConfig} */
export default {
  // Lets two builds of the app sit side by side (used when comparing a change
  // against its base).
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // The shop is tested as an outside site would be: nothing served may show its
  // source, so no browser source maps, and no header naming the framework.
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
};
