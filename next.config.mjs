import createNextIntlPlugin from "next-intl/plugin";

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
  },
};
if (process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS === "true" &&
    process.env.AIASK_EXPERIMENTAL_SPREADSHEETS !== "true") {
  throw new Error("Spreadsheet UI requires its server-side feature switch.");
}
// The older Preview URL override is scoped to feature/simple-mode.
if (process.env.VERCEL_ENV === "preview" && ["feature/conversational-home", "integration/v0.1.2"].includes(process.env.VERCEL_GIT_COMMIT_REF)) {
  const devUrl = "https://qvnmhmpebxltwegqmtpw.supabase.co";
  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/$/, "");
  if (configured && configured !== devUrl) throw new Error("Conversational Preview requires AIASK-DEV.");
  if (!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()) throw new Error("Missing Supabase Preview publishable key.");
  nextConfig.env = { NEXT_PUBLIC_SUPABASE_URL: devUrl };
}

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
export default withNextIntl(nextConfig);
