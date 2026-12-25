import { NextRequest, NextResponse } from "next/server";
import { getLocale } from "next-intl/server";
import { createClient } from "../../../../lib/supabase/server";
import { isSupabaseConfigured } from "../../../../lib/supabase/config";
import { metered, refuseUsage } from "../../../../lib/ai/usage";
import { AIConfigurationError } from "../../../../lib/ai/openai";
import { analyzeDocument } from "../../../../lib/documents/vision";
import { DocumentError } from "../../../../lib/documents/visual-source";

export const maxDuration = 90;

import { isObject } from "../../../../lib/workspace/browser-records";
import { MAX_EXTRACTED_CHARACTERS } from "../../../../lib/documents/types";

export const runtime = "nodejs";

const MAX_REQUEST_BYTES = 64 * 1024;
const RATE_LIMIT_COUNT = 12;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
/** The explanation is written in the language of this request. */
const EXPLAIN = {
  en: "Explain this file in plain English. Highlight key details and any required action.",
  de: "Erkläre diese Datei in einfachem Deutsch. Nenne die wichtigsten Angaben und was zu tun ist.",
  zh: "请用简单易懂的中文解释这份文件，指出关键信息和需要做的事。",
};
const requestsByUser = new Map<string, number[]>();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonError(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

function consumeRateLimit(userId: string) {
  const now = Date.now();
  const recent = (requestsByUser.get(userId) ?? []).filter(timestamp => now - timestamp < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_COUNT) return false;
  recent.push(now);
  requestsByUser.set(userId, recent);
  return true;
}

async function readLimitedJson(request: NextRequest) {
  const declaredSize = Number(request.headers.get("content-length") ?? 0);
  if (declaredSize > MAX_REQUEST_BYTES) throw new Error("request_too_large");
  if (!request.body) throw new Error("invalid_json");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_REQUEST_BYTES) {
      await reader.cancel();
      throw new Error("request_too_large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

async function explain(request: NextRequest) {
  if (!isSupabaseConfigured()) return jsonError(503, "auth_not_configured", "Connect Supabase before explaining a document.");
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return jsonError(415, "content_type_required", "Send this request as JSON.");
  }
  const declaredSize = Number(request.headers.get("content-length") ?? 0);
  if (declaredSize > MAX_REQUEST_BYTES) return jsonError(413, "request_too_large", "This document contains too much text to explain in one request.");

  let userId: string;
  let supabase: Awaited<ReturnType<typeof createClient>>;
  let body: unknown;
  try {
    supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return jsonError(401, "sign_in_required", "Sign in to explain a document.");
    userId = data.user.id;
  } catch {
    return jsonError(503, "auth_unavailable", "Account sign-in could not be verified right now.");
  }
  try {
    body = await readLimitedJson(request);
  } catch (error) {
    return error instanceof Error && error.message === "request_too_large"
      ? jsonError(413, "request_too_large", "This document contains too much text to explain in one request.")
      : jsonError(400, "invalid_json", "The request body must be valid JSON.");
  }

  if (!isObject(body) || typeof body.documentId !== "string" || !UUID_PATTERN.test(body.documentId)
    || body.expectedUserId !== userId || body.readOriginal !== true
    || (body.officeText !== undefined && (typeof body.officeText !== "string" || body.officeText.length > MAX_EXTRACTED_CHARACTERS))) {
    return jsonError(400, "invalid_document", "Select one of your saved files to explain.");
  }
  const refused = await refuseUsage(supabase, "file", () => ({ allowed: consumeRateLimit(userId), retryAfter: RATE_LIMIT_WINDOW_MS / 1000 }));
  if (refused) return jsonError(refused.status, refused.code, refused.message);
  try {
    const completion = await analyzeDocument(supabase, userId, body.documentId,
      EXPLAIN[await getLocale()], { officeText: body.officeText, serverZone: request.headers.get("X-AIASK-Zone") ?? undefined });
    return NextResponse.json({ explanation: completion.result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DocumentError) return jsonError(error.status, "document_analysis_failed", error.message);
    if (error instanceof AIConfigurationError) return jsonError(503, "ai_not_configured", "The AI service is not configured right now.");
    return jsonError(502, "ai_unavailable", "The document could not be explained right now.");
  }
}

export const POST = metered(explain);
