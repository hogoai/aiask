import { readFileSync } from "node:fs";
import createNextIntlPlugin from "next-intl/plugin";

const supabaseProjects = JSON.parse(readFileSync(new URL("./supabase/projects.json", import.meta.url), "utf8"));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The managed Linux runner does not return piped stdout from child Node
  // processes, which makes Next's CLI-based --showConfig parser see an empty
  // result. The TypeScript compiler API provides the same build-time check.
  experimental: { useTypeScriptCli: false },
  serverExternalPackages: ["pdfjs-dist", "@napi-rs/canvas", "sharp"],
  outputFileTracingIncludes: {
    "/api/documents/explain": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
    "/api/ai/run": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
    // Fonts for the PDF files AIASK creates. These routes can all build one.
    "/api/ai/**": ["./assets/fonts/**/*"],
    "/api/workspace/generated-files": ["./assets/fonts/**/*"],
  },
};
if (process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS === "true" &&
    process.env.AIASK_EXPERIMENTAL_SPREADSHEETS !== "true") {
  throw new Error("Spreadsheet UI requires its server-side feature switch.");
}
// Real user data lives in the production project. Every Preview uses the test project instead.
const configuredSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/$/, "");
const testSupabaseUrl = `https://${supabaseProjects.test}.supabase.co`;
if (process.env.VERCEL_ENV === "preview") {
  if (configuredSupabaseUrl && configuredSupabaseUrl !== testSupabaseUrl) throw new Error("Preview must use the AIASK-TEST Supabase project.");
  if (!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()) throw new Error("Missing Supabase Preview publishable key.");
  nextConfig.env = { NEXT_PUBLIC_SUPABASE_URL: testSupabaseUrl };
}
if (process.env.VERCEL_ENV === "production" && configuredSupabaseUrl === testSupabaseUrl) {
  throw new Error("Production must not use the AIASK-TEST Supabase project.");
}

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
export default withNextIntl(nextConfig);
