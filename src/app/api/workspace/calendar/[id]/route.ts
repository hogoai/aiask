import { NextResponse } from "next/server";
import { WorkspaceResolutionError } from "../../../../../lib/workspace/server";
import { CALENDAR_EVENT_WRITE_FIELDS, parseCalendarEventWrite } from "../../../../../lib/calendar/contracts";
import {
  CalendarServiceError,
  deletePersonalCalendarEvent,
  getPersonalCalendarEvent,
  updatePersonalCalendarEvent,
} from "../../../../../lib/calendar/server-service";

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

export async function GET(_request: Request, context: RouteContext<"/api/workspace/calendar/[id]">) {
  try {
    const { id } = await context.params;
    const event = await getPersonalCalendarEvent(id);
    return NextResponse.json({ event }, { headers: NO_STORE });
  } catch (error) {
    return serviceError(error, "get");
  }
}

export async function PATCH(request: Request, context: RouteContext<"/api/workspace/calendar/[id]">) {
  try {
    const { id } = await context.params;
    const payload: unknown = await request.json().catch(() => null);
    if (!isRecord(payload)
      || Object.keys(payload).some(key => !["expectedUserId", "expectedVersion", "changes"].includes(key))
      || typeof payload.expectedUserId !== "string"
      || typeof payload.expectedVersion !== "number" || !Number.isSafeInteger(payload.expectedVersion) || payload.expectedVersion < 1
      || !isRecord(payload.changes)
      || Object.keys(payload.changes).some(key => !CALENDAR_EVENT_WRITE_FIELDS.includes(key as never))) {
      return errorResponse(400, "calendar_invalid_input", "Provide an event version and editable Calendar fields only.");
    }
    const parsed = parseCalendarEventWrite(payload.changes, true);
    if (!parsed.ok) return errorResponse(400, "calendar_invalid_input", "Review the Calendar changes and try again.");
    const event = await updatePersonalCalendarEvent(id, payload.expectedVersion, parsed.value, payload.expectedUserId);
    return NextResponse.json({ event }, { headers: NO_STORE });
  } catch (error) {
    return serviceError(error, "update");
  }
}

export async function DELETE(request: Request, context: RouteContext<"/api/workspace/calendar/[id]">) {
  try {
    const { id } = await context.params;
    const payload: unknown = await request.json().catch(() => null);
    if (!isRecord(payload)
      || Object.keys(payload).some(key => !["expectedUserId", "expectedVersion"].includes(key))
      || typeof payload.expectedUserId !== "string"
      || typeof payload.expectedVersion !== "number" || !Number.isSafeInteger(payload.expectedVersion) || payload.expectedVersion < 1) {
      return errorResponse(400, "calendar_invalid_input", "Provide the event version required for safe deletion.");
    }
    await deletePersonalCalendarEvent(id, payload.expectedVersion, payload.expectedUserId);
    return NextResponse.json({ deleted: true }, { headers: NO_STORE });
  } catch (error) {
    return serviceError(error, "delete");
  }
}
