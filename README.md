# AIASK

AIASK is a private workspace with one AI chat. It helps people understand letters and files, answer them, and keep track of what follows: deadlines, tasks and appointments. It also turns receipts and invoices into spreadsheets.

Notes for coding assistants are in [`AGENTS.md`](AGENTS.md) and [`CLAUDE.md`](CLAUDE.md).

## What it does

- **Home** (`/home`): one chat that answers questions, reads up to six photos or files per message, and creates Word, PDF, PowerPoint and Excel files, charts and email drafts. AIASK never sends an email itself.
- **Letters**: a photographed letter becomes a card with an explanation, the deadline in the words of the letter, a draft answer with a translation, and a task with a reminder or an entry for the phone calendar. The program calculates and checks dates; nothing is saved before the user confirms it.
- **Files**: private uploads, scans, and the files AIASK created.
- **Notes, To-do, Calendar**: saved to the signed-in account. The AI can suggest a task or event; it is saved only after the user confirms.
- **Workspace** (`/workspace`): overview, saved conversations and follow-ups.
- **Tour** (`/tour`): a public example with made-up content. It needs no account and makes no AI request.
- **Admin** (`/admin`): users, AI limits, estimated costs and an activity log, for administrators only.

## Run locally

1. Install Node.js. CI uses version 26.
2. Open the project folder in a terminal and run `npm install` once.
3. Copy `.env.example` to `.env.local` and fill it in, see below. Then run `npm run dev` and open [http://localhost:3000](http://localhost:3000). Stop it with **Ctrl+C**.

On Windows, `start-aiask-dev.cmd` starts a version that is tied to the test database and has AI requests turned off. See [the startup guide](docs/phase-1i-development-startup.md).

Without Supabase settings, Notes, To-do and Calendar work as a demonstration that stores its records only in the browser.

## Configure accounts (Supabase)

1. Create a project at [supabase.com](https://supabase.com/).
2. Copy the project URL and the publishable key into `.env.local`:

   ```env
   NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
   ```

3. Apply every file in [`supabase/migrations`](supabase/migrations) once, in the order of their names.
4. In **Authentication → URL Configuration**, set the Site URL to `http://localhost:3000` and add `http://localhost:3000/auth/callback` as a redirect URL.
5. Set up [email codes](docs/email-otp.md) in both Supabase email templates. People sign in at `/login` with a one-time code, without a password. Google sign-in is optional and needs its own credentials in Supabase.

`supabase/projects.json` names the production and test projects of the hosted app. Change it if you deploy your own copy: builds on Vercel check it.

Whether new people can register is a Supabase setting. `src/lib/registration.ts` changes only the wording on the public pages, so keep the two in step.

## Configure the AI

Set these in `.env.local`. They are read only on the server; never give them a `NEXT_PUBLIC_` prefix.

| Variable | Purpose |
| --- | --- |
| `DEEPSEEK_BASE_URL`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` | Access to the AI model |
| `AI_USAGE_KEY` | Turns on saved usage, monthly points and the site budget. Store its SHA-256 hash in `ai_settings.usage_key_hash` |
| `AI_RATE_LIMIT_OVERRIDES` | Optional request limits for single accounts while `AI_USAGE_KEY` is not set |

Without `AI_USAGE_KEY`, only a limit of 60 requests per account and 15 minutes applies. It is kept in server memory and starts again when the server restarts.

Administrators are rows in `admin_users`. The project owner adds them with SQL, and they need an authenticator app to open `/admin`. Usage records contain token counts and estimated costs, never questions or answers.

## Data and privacy

- Records belong to one account and are protected by row-level security. The app does not use a service-role key.
- Questions, the relevant conversation history, and files the user chooses to share are sent to DeepSeek. Workspace records are used only while **AI Data Access** is on in Settings.
- Production and test data are separate, with a weekly backup of production. Read [data safety](docs/data-safety.md) before changing the database.
- Reminders appear only while AIASK is open in a browser.

## Check a change

```sh
node node_modules/next/dist/bin/next typegen
node node_modules/typescript/bin/tsc --noEmit
node --test
npm run lint
npm run build
```

`npm run lint` still lists some older findings; CI rejects new ones. Pull requests to `main` also run on Windows, and changes to the database run against a disposable one. Merging to `main` deploys production.

## Project map

- `src/app/home/` — the chat and its cards for files, charts and emails.
- `src/app/page.tsx` — landing page, Notes, To-do and Calendar.
- `src/app/documents/`, `src/app/workspace/`, `src/app/tour/`, `src/app/admin/`, `src/app/settings/`, `src/app/login/` — the other pages.
- `src/app/api/ai/run/route.ts` — every chat request.
- `src/lib/ai/` — model access, instructions, context and usage.
- `src/lib/documents/`, `src/lib/analysis/`, `src/lib/email/`, `src/lib/letters/` — reading and creating files, calculations and charts, email drafts, letters with deadlines.
- `src/proxy.ts` — session check for private pages.
- `messages/en.json`, `de.json`, `zh.json` — interface text in English, German and Chinese; all three need the same keys (checked by a test). `src/i18n/phrases.ts` translates messages that arrive from the server in English. The admin area is English only.
- `supabase/migrations/`, `supabase/tests/` — database structure and its tests.
