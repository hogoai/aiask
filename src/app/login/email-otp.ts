export const RESEND_SECONDS = 60;

export function parseCode(value: string) {
  // Accept separated digits without truncating a longer code into a valid one.
  const digits = value.replace(/[\s-]/g, "");
  return /^\d*$/.test(digits) ? digits : null;
}

export function remainingSeconds(deadline: number, now: number) {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function rateLimited(error: unknown) {
  if (!error || typeof error !== "object") return false;
  return ("status" in error && error.status === 429) ||
    ("code" in error && (error.code === "over_email_send_rate_limit" || error.code === "over_request_rate_limit"));
}

export function verificationError(error: unknown) {
  if (rateLimited(error)) return "Too many attempts. Wait a minute before trying again.";
  if (error && typeof error === "object" && "code" in error && error.code === "otp_expired") {
    // Supabase can use otp_expired for both incorrect and expired tokens.
    return "This code is invalid or has expired. Check the latest email or request a new code.";
  }
  if (error && typeof error === "object" && "status" in error &&
      (error.status === 400 || error.status === 403 || error.status === 422)) {
    return "That code could not be verified. Check the digits in your latest email and try again.";
  }
  return "We couldn't verify your code right now. Please try again.";
}
