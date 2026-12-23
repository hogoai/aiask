import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../../../lib/workspace/server";
import { isCalendarUuid } from "../../../../../../lib/calendar/contracts";
import { previewLocalCalendarImport } from "../../../../../../lib/calendar/import-service";
import { CalendarServiceError } from "../../../../../../lib/calendar/server-service";

export const runtime = "nodejs";
const NO_STORE = { "Cache-Control": "no-store" };
const ENTRY_KEYS = ["sourceRecordId", "payloadHash"] as const;

export async function POST(request: Request) {
  let payload: unknown;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > 2 * 1024 * 1024) return NextResponse.json({ error: { code: "calendar_invalid_input", message: "The Calendar preview is too large." } }, { status: 413, headers: NO_STORE });
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: { code: "calendar_invalid_input", message: "The Calendar preview request was invalid." } }, { status: 400, headers: NO_STORE });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || Object.keys(payload).some(key => key !== "expectedUserId" && key !== "manifestEntries")
    || !isCalendarUuid((payload as Record<string, unknown>).expectedUserId)
    || !Array.isArray((payload as Record<string, unknown>).manifestEntries)
    || ((payload as Record<string, unknown>).manifestEntries as unknown[]).length > 5000) {
    return NextResponse.json({ error: { code: "calendar_invalid_input", message: "The Calendar preview request was invalid." } }, { status: 400, headers: NO_STORE });
  }
  const entries = (payload as { manifestEntries: unknown[] }).manifestEntries;
  if (entries.some(item => !item || typeof item !== "object" || Array.isArray(item)
    || Object.keys(item).some(key => !ENTRY_KEYS.includes(key as never))
    || typeof (item as Record<string, unknown>).sourceRecordId !== "string"
    || typeof (item as Record<string, unknown>).payloadHash !== "string")) {
    return NextResponse.json({ error: { code: "calendar_invalid_input", message: "Some local Calendar events could not be checked safely." } }, { status: 400, headers: NO_STORE });
  }
  try {
    const result = await previewLocalCalendarImport(entries as { sourceRecordId: string; payloadHash: string }[], (payload as { expectedUserId: string }).expectedUserId);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof WorkspaceResolutionError) {
      return NextResponse.json({ error: { code: error.code, message: error.code === "sign_in_required" ? "Sign in to review local Calendar events." : "The personal Workspace could not be verified." } }, { status: error.code === "sign_in_required" ? 401 : 503, headers: NO_STORE });
    }
    const service = error instanceof CalendarServiceError ? error : new CalendarServiceError("calendar_import_unavailable", 503, "Calendar import preview is temporarily unavailable.");
    return NextResponse.json({ error: { code: service.code, message: service.message } }, { status: service.status, headers: NO_STORE });
  }
}
