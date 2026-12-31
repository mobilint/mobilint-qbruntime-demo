/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  devIndicators: false,
  // Monaco is bundled from the `monaco-editor` npm package (see src/lib/monaco.ts); its worker is
  // emitted by webpack via `new Worker(new URL(...))`, so nothing is fetched from a CDN at runtime.
  // `next build` uses webpack by default in Next 15; do not pass --turbopack.
};

export default nextConfig;
