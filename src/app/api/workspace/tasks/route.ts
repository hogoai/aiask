import { NextResponse } from "next/server";
import { taskServerService } from "../../../../lib/tasks/server-service";
import {
  hasOnlyKeys,
  isJsonRecord,
  TASK_API_WRITE_FIELDS,
  taskApiError,
  taskRequestError,
} from "../../../../lib/tasks/api-response";
import type { TaskWriteInput } from "../../../../lib/tasks/contracts";

export const runtime = "nodejs";

const CREATE_KEYS = ["requestId", "task"] as const;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const tasks = await taskServerService.list(request.headers.get("X-AIASK-Account") ?? undefined);
    return NextResponse.json({ tasks }, { headers: NO_STORE });
  } catch (error) {
    return taskApiError(error, "list");
  }
}

export async function POST(request: Request) {
  try {
    const payload: unknown = await request.json().catch(() => null);
    if (!isJsonRecord(payload) || !hasOnlyKeys(payload, CREATE_KEYS)
      || typeof payload.requestId !== "string"
      || !isJsonRecord(payload.task)
      || !hasOnlyKeys(payload.task, TASK_API_WRITE_FIELDS)) {
      return taskRequestError("Provide a request ID and valid task fields only.");
    }

    const task = await taskServerService.create(payload.requestId, payload.task as unknown as TaskWriteInput, request.headers.get("X-AIASK-Account") ?? undefined);
    return NextResponse.json({ task }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return taskApiError(error, "create");
  }
}