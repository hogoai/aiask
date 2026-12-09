import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../../lib/workspace/server";
import { isCalendarUuid } from "../../../../../lib/calendar/contracts";
import { importConfirmedLocalCalendarEvents } from "../../../../../lib/calendar/import-service";
import { CalendarServiceError } from "../../../../../lib/calendar/server-service";

export const runtime = "nodejs";
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  let payload: unknown;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > 2 * 1024 * 1024) return NextResponse.json({ error: { code: "calendar_invalid_input", message: "The Calendar import request is too large." } }, { status: 413, headers: NO_STORE });
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: { code: "calendar_invalid_input", message: "The Calendar import request was invalid." } }, { status: 400, headers: NO_STORE });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || Object.keys(payload).some(key => key !== "expectedUserId" && key !== "confirmed" && key !== "records")
    || !isCalendarUuid((payload as Record<string, unknown>).expectedUserId)
    || (payload as Record<string, unknown>).confirmed !== true
    || !Array.isArray((payload as Record<string, unknown>).records)
    || ((payload as Record<string, unknown>).records as unknown[]).length < 1
    || ((payload as Record<string, unknown>).records as unknown[]).length > 100) {
    return NextResponse.json({ error: { code: "calendar_invalid_input", message: "Confirm the reviewed local Calendar events and try again." } }, { status: 400, headers: NO_STORE });
  }
  try {
    const result = await importConfirmedLocalCalendarEvents((payload as { records: unknown[] }).records, (payload as { expectedUserId: string }).expectedUserId, true);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof WorkspaceResolutionError) {
      return NextResponse.json({ error: { code: error.code, message: error.code === "sign_in_required" ? "Sign in before importing Calendar events." : "The personal Workspace could not be verified." } }, { status: error.code === "sign_in_required" ? 401 : 503, headers: NO_STORE });
    }
    const service = error instanceof CalendarServiceError ? error : new CalendarServiceError("calendar_import_unavailable", 503, "Calendar import could not be completed.");
    return NextResponse.json({ error: { code: service.code, message: service.message } }, { status: service.status, headers: NO_STORE });
  }
}
