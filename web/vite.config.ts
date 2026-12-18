import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadEnv, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

/**
 * The dev server's React refresh preamble is an inline script, which the CSP (`script-src 'self'`) blocks, so the
 * CSP meta is dropped while serving in dev. Builds (and `vite preview`) keep it.
 */
function stripCspInDev(): Plugin {
  return {
    name: "dogear-strip-csp-in-dev",
    apply: "serve",
    transformIndexHtml: (html) => html.replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, ""),
  };
}

/**
 * A build never ships the sample engine (made-up deals, fake sign-ins): `VITE_ENGINE=sample` is for the dev server and
 * tests only. The app ignores it in production builds; failing here makes a stray `.env*` line or CI variable loud.
 */
export function assertBuildEnv(command: "build" | "serve", env: Record<string, string>): void {
  if (command === "build" && env.VITE_ENGINE === "sample") {
    throw new Error(
      "VITE_ENGINE=sample is set, but a build never ships the sample engine. Remove it from the environment and any " +
        "web/.env* file (use it with `pnpm dev` only).",
    );
  }
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, root, "VITE_");
  assertBuildEnv(command, env);
  return {
    base: "/dog-ear-deals/",
    define: {
      // A build without VITE_PROXY_URL (CI) gets an empty value: the CSP's connect-src is then 'self' only and the
      // lab refuses to send anything. The deploy workflow provides the real URL.
      ...(env.VITE_PROXY_URL ? {} : { "import.meta.env.VITE_PROXY_URL": JSON.stringify("") }),
      // `vite build --mode e2e`: the engine worker runs FakeTransport. Constant false otherwise, so that code is dropped.
      __DOGEAR_E2E__: JSON.stringify(mode === "e2e"),
      __DOGEAR_VERSION__: JSON.stringify(version),
    },
    plugins: [
      react(),
      stripCspInDev(),
      VitePWA({
        strategies: "injectManifest",
        srcDir: "src",
        filename: "sw.ts",
        // An external registerSW.js (not inline), so the CSP's script-src 'self' allows it.
        injectRegister: "script",
        manifest: {
          name: "Dog-Ear Deals",
          short_name: "Dog-Ear",
          description: "Ebook and audiobook deals on the books you want.",
          start_url: "./",
          scope: "./",
          display: "standalone",
          background_color: "#F7F5F0",
          theme_color: "#F7F5F0",
          icons: [
            { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
            { src: "icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
          share_target: {
            action: "./share-target",
            method: "POST",
            enctype: "multipart/form-data",
            params: { title: "title", text: "text", url: "url" },
          },
        },
        injectManifest: {
          // A classic-script worker: the widest browser support, and its lib-mode build avoids the "es" path's
          // deprecated inlineDynamicImports option under Vite 8.
          rollupFormat: "iife",
          // Icons and the manifest are added by the plugin itself. Fonts: only the Latin subsets (Latin and
          // Latin Extended) are precached so the app looks right offline; other scripts load on demand.
          globPatterns: ["**/*.{js,css,html,wasm}", "**/*-latin-*.woff2"],
        },
      }),
    ],
    // @sqlite.org/sqlite-wasm loads its .wasm relative to its own module, which pre-bundling would break.
    optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
    worker: { format: "es" },
    test: {
      environment: "jsdom",
      setupFiles: ["src/test/setup.ts"],
    },
  };
});
