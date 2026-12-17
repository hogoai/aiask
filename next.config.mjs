import createNextIntlPlugin from "next-intl/plugin";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ["pdfjs-dist", "@napi-rs/canvas", "sharp"],
  outputFileTracingIncludes: {
    "/api/documents/explain": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
    "/api/ai/run": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
};
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
export default withNextIntl(nextConfig);
