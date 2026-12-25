import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const privateViews = new Set(["inbox", "calendar", "todos", "documents"]);

function isPrivateRequest(request: NextRequest) {
  if (request.nextUrl.pathname === "/settings" || request.nextUrl.pathname === "/admin" || request.nextUrl.pathname === "/home" || request.nextUrl.pathname === "/workspace" || request.nextUrl.pathname.startsWith("/workspace/")) return true;
  if (request.nextUrl.pathname !== "/") return false;
  return request.nextUrl.searchParams.get("continue") === "1" || privateViews.has(request.nextUrl.searchParams.get("view") ?? "") || request.nextUrl.searchParams.get("capture") === "1";
}

export async function proxy(request: NextRequest) {
  if (!isPrivateRequest(request)) return NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  // Keep the current browser-only demo usable until the owner configures an Auth project.
  if (!url || !publishableKey) return NextResponse.next({ request });

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  let claims: unknown;
  let verificationFailed = false;
  try {
    const result = await supabase.auth.getClaims();
    claims = result.data?.claims;
    verificationFailed = Boolean(result.error);
  } catch {
    // Fail closed when Auth cannot be reached. A thrown network/configuration
    // error must not turn a private route into an unhandled page exception.
    verificationFailed = true;
  }
  if (!claims || verificationFailed) {
    const next = `${request.nextUrl.pathname}${request.nextUrl.search}`;
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", next);
    if (verificationFailed) loginUrl.searchParams.set("error", "verification");
    const redirect = NextResponse.redirect(loginUrl);
    response.cookies.getAll().forEach(cookie => redirect.cookies.set(cookie));
    return redirect;
  }

  return response;
}

export const config = { matcher: ["/settings", "/admin", "/home", "/workspace/:path*", "/"] };
