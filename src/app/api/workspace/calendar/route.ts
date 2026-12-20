import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../lib/workspace/server";
import { CALENDAR_EVENT_WRITE_FIELDS, isCalendarUuid, parseCalendarEventWrite } from "../../../../lib/calendar/contracts";
import {
  CalendarServiceError,
  createPersonalCalendarEvent,
  listPersonalCalendarEvents,
} from "../../../../lib/calendar/server-service";

export const runtime = "nodejs";
const NO_STORE = { "Cache-Control": "no-store" };

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: NO_STORE });
}

function serviceError(error: unknown, operation: string) {
  if (error instanceof WorkspaceResolutionError) {
    return errorResponse(error.code === "sign_in_required" ? 401 : 503, error.code, error.message);
  }
  if (error instanceof CalendarServiceError) return errorResponse(error.status, error.code, error.message);
  const detail = error as { code?: unknown };
  console.error("calendar." + operation + ".failed", {
    code: typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code) ? detail.code : null,
  });
  return errorResponse(503, "calendar_backend_unavailable", "Calendar could not be loaded or saved right now.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function GET(request: Request) {
  try {
    const events = await listPersonalCalendarEvents(request.headers.get("X-AIASK-Account") ?? undefined);
    return NextResponse.json({ events }, { headers: NO_STORE });
  } catch (error) {
    return serviceError(error, "list");
  }
}

export async function POST(request: Request) {
  try {
    const payload: unknown = await request.json().catch(() => null);
    if (!isRecord(payload) || Object.keys(payload).some(key => key !== "expectedUserId" && key !== "event")
      || typeof payload.expectedUserId !== "string" || !isRecord(payload.event)
      || Object.keys(payload.event).some(key => key !== "id" && !CALENDAR_EVENT_WRITE_FIELDS.includes(key as never))
      || !isCalendarUuid(payload.event.id)) {
      return errorResponse(400, "calendar_invalid_input", "Provide a Calendar event and the expected signed-in account.");
    }
    const { id, ...eventInput } = payload.event;
    const parsed = parseCalendarEventWrite(eventInput);
    if (!parsed.ok) return errorResponse(400, "calendar_invalid_input", "Review the Calendar event fields and try again.");
    const event = await createPersonalCalendarEvent(id as string, parsed.value, payload.expectedUserId);
    return NextResponse.json({ event }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return serviceError(error, "create");
  }
}
