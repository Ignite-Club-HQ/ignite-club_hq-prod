import path from "node:path";
import { defineConfig } from "vite";

const fixture = path.resolve("native/ios-admob-demo/fixture.ts");
export default defineConfig({
  root: "native/ios-admob-demo",
  base: "./",
  esbuild: { jsx: "automatic" },
  build: { outDir: path.resolve("dist-live"), emptyOutDir: true },
  define: { __IGNITE_ADMOB_CONFIG__: JSON.stringify({ platform: "ios", mode: "test", chatThreadMode: "independent", adUnits: {} }) },
  resolve: { alias: [
    { find: /^@\/live\/appConfig$/, replacement: fixture },
    { find: /^@\/live\/authBackendMode$/, replacement: fixture },
    { find: /^@\/live\/(featureRouter|features\/(club|membership|proAccess))$/, replacement: fixture },
    { find: /^@\/integrations\/supabase\/client$/, replacement: fixture },
    { find: /^@\/components\/ads\/ReportAd$/, replacement: fixture },
    { find: "@", replacement: path.resolve("src") },
  ] },
});
