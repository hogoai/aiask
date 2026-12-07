import { NextResponse } from "next/server";
import { taskServerService } from "../../../../../lib/tasks/server-service";
import {
  hasOnlyKeys,
  isJsonRecord,
  TASK_API_WRITE_FIELDS,
  taskApiError,
  taskRequestError,
} from "../../../../../lib/tasks/api-response";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };
const PATCH_KEYS = ["expectedVersion", "changes"] as const;
const DELETE_KEYS = ["expectedVersion"] as const;

export async function GET(_request: Request, context: RouteContext<"/api/workspace/tasks/[id]">) {
  try {
    const { id } = await context.params;
    const task = await taskServerService.get(id);
    return NextResponse.json({ task }, { headers: NO_STORE });
  } catch (error) {
    return taskApiError(error, "get");
  }
}

export async function PATCH(request: Request, context: RouteContext<"/api/workspace/tasks/[id]">) {
  try {
    const { id } = await context.params;
    const payload: unknown = await request.json().catch(() => null);
    if (!isJsonRecord(payload) || !hasOnlyKeys(payload, PATCH_KEYS)
      || !isJsonRecord(payload.changes)
      || !hasOnlyKeys(payload.changes, TASK_API_WRITE_FIELDS)) {
      return taskRequestError("Provide an expected version and editable task fields only.");
    }

    const task = await taskServerService.update(id, payload.expectedVersion as number, payload.changes);
    return NextResponse.json({ task }, { headers: NO_STORE });
  } catch (error) {
    return taskApiError(error, "update");
  }
}

export async function DELETE(request: Request, context: RouteContext<"/api/workspace/tasks/[id]">) {
  try {
    const { id } = await context.params;
    const payload: unknown = await request.json().catch(() => null);
    if (!isJsonRecord(payload) || !hasOnlyKeys(payload, DELETE_KEYS)) {
      return taskRequestError("Provide the task's expected version to delete it.");
    }

    const result = await taskServerService.delete(id, payload.expectedVersion as number);
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    return taskApiError(error, "delete");
  }
}