# AIASK DEV email verification

Use only the AIASK-DEV project `qvnmhmpebxltwegqmtpw`. Deploying the app does not update hosted email settings.

1. In Vercel, open **aiask-dev → Settings → Environment Variables**. Check **Preview** and any overrides for `feature/simple-mode`. Verify that `NEXT_PUBLIC_SUPABASE_URL` is `https://qvnmhmpebxltwegqmtpw.supabase.co` and that `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` belongs to this project. Redeploy Preview after changing either value. The Windows DEV launcher validates this project in `.env.aiask-dev.local`. Plain Next.js and Preview builds use their own environment variables.
2. In [Supabase Auth](https://supabase.com/dashboard/project/qvnmhmpebxltwegqmtpw/auth/providers), open **Sign In / Providers → Email**. Enable Email. Keep the existing OTP length. Supabase generates and validates the entire code. Check the expiration period and rate limits. Keep signups enabled if new testers should be able to register. Confirm that email confirmation is enabled for the signup test.
3. In [Authentication → Emails → Templates](https://supabase.com/dashboard/project/qvnmhmpebxltwegqmtpw/auth/templates), edit **Magic Link** and **Confirm signup** separately. For each, set the subject to **Your AIASK verification code** and replace the entire body with the HTML below. Save both. Remove any verification links or buttons. If a custom Send Email hook handles delivery, update that sender too.

```html
<h2>Your AIASK verification code</h2>
<p>Enter this verification code in AIASK to sign in or create your account.</p>
<p style="font-size:28px;letter-spacing:4px"><strong>{{ .Token }}</strong></p>
<p>If you did not request this code, you can ignore this email.</p>
```

4. Request fresh emails from the DEV Preview login page for an authorized new address and an existing DEV account. Confirm the subject, a numeric code and absence of a sign-in link. Verify the newest code, open Workspace, refresh and sign out. Test an incorrect code, an expired code and resend after the cooldown. Supabase may return the same error for incorrect and expired codes. Never log codes, keys or session data.

The default Supabase mailer restricts delivery to authorized team addresses and has strict send limits. Use approved SMTP for other recipients. The browser cooldown supplements Supabase's server-side limits. Google OAuth uses its existing callback and does not use either email template.
