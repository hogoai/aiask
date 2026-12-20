import { createClient } from "../../../../lib/supabase/server";
import { accessKey, accessPreference } from "../../../../lib/ai/access";

async function preference(request: Request, write: boolean) {
  const reply = (status: number, enabled?: boolean | null) =>
    Response.json({ enabled }, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const client = await createClient();
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user) return reply(401);
    if (!write) return reply(200, accessPreference(user));
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        request.headers.get("sec-fetch-site") === "cross-site") return reply(403);
    const body = await request.json().catch(() => null);
    if (typeof body?.enabled !== "boolean") return reply(400);
    if (body.expectedUserId !== user.id) return reply(409);
    const result = await client.auth.updateUser({ data: { [accessKey]: body.enabled } });
    if (result.error || result.data.user?.id !== user.id ||
        accessPreference(result.data.user) !== body.enabled) return reply(503);
    return reply(200, body.enabled);
  } catch { return reply(503); }
}
export function GET(request: Request) { return preference(request, false); }
export function POST(request: Request) { return preference(request, true); }
