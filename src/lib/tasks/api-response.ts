import { NextResponse } from "next/server";
import { TaskServiceError } from "./server-service";

export const TASK_API_WRITE_FIELDS = [
  "title",
  "description",
  "status",
  "priority",
  "dueDate",
  "remindAt",
  "remindedAt",
  "reminderPending",
  "completedAt",
  "ideaId",
  "sourceDocumentId",
  "originConversationId",
] as const;

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

/** Read import request JSON with a hard streaming size bound before parsing it. */
export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

export function taskRequestError(message = "The task request was invalid.") {
  return NextResponse.json(
    { error: { code: "task_invalid_input", message } },
    { status: 400, headers: { "Cache-Control": "no-store" } },
  );
}

export function taskApiError(error: unknown, operation: string) {
  if (error instanceof TaskServiceError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  const detail = error as { code?: unknown; status?: unknown; statusCode?: unknown } | null;
  const code = typeof detail?.code === "string" && /^[a-z0-9_]{2,64}$/i.test(detail.code)
    ? detail.code
    : null;
  console.error("workspace.tasks.request.failed", {
    operation,
    code,
    status: typeof detail?.status === "number"
      ? detail.status
      : typeof detail?.statusCode === "number"
        ? detail.statusCode
        : null,
  });
  return NextResponse.json(
    {
      error: {
        code: "task_backend_unavailable",
        message: "Tasks could not be loaded or saved right now. The result has not been confirmed.",
      },
    },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
