const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const source = readFileSync(require.resolve("../src/app/login/email-otp.ts"), "utf8");
const otp = {};
new Function("exports", ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(otp);

test("numeric codes keep the length and leading zeroes supplied by Supabase", () => {
  for (const digits of ["0001", "012345", "00123456", "000123456789"]) {
    assert.equal(otp.parseCode(digits), digits);
    assert.equal(otp.parseCode(" " + digits.slice(0, 2) + " " + digits.slice(2)), digits);
  }
  for (const input of ["12a3456", "https://example.invalid/123456"]) {
    assert.equal(otp.parseCode(input), null);
  }
});

test("resend timer respects elapsed time while the app was backgrounded", () => {
  const end = otp.RESEND_SECONDS * 1000;
  assert.equal(otp.remainingSeconds(end, 0), 60);
  assert.equal(otp.remainingSeconds(end, 59999), 1);
  assert.equal(otp.remainingSeconds(end, 70000), 0);
});

test("OTP failures produce safe recovery messages without exposing provider details", () => {
  assert.match(otp.verificationError({ code: "otp_expired" }), /invalid or has expired/);
  assert.match(otp.verificationError({ status: 400 }), /Check the digits/);
  assert.match(otp.verificationError({ status: 429 }), /Too many/);
  assert.ok(otp.rateLimited({ code: "over_email_send_rate_limit" }));
  assert.doesNotMatch(otp.verificationError(new Error("sensitive")), /sensitive/);
});
