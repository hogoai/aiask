# Phase 1I — Windows DEV startup

## Daily use

Double-click `start-aiask-dev.cmd` in the repository. This runs Node directly and does not change Windows execution policies. Keep its console open. From VS Code PowerShell:

```powershell
cd C:\path\to\aiask
.\start-aiask-dev.cmd
```

Open http://127.0.0.1:3001 only after `HTTP READY: homepage 200`. `Next ready` alone does not mean the page compiled. The startup check waits up to five minutes, makes sequential read-only requests, and reports connection errors separately from HTTP status. It never switches ports. Private routes returning a redirect mean sign-in is required; that is not authenticated content acceptance.

If PowerShell scripts are allowed, `scripts/dev-aiask.ps1` delegates to the same launcher. Turbopack is the measured default; `-Webpack` selects the alternative. The CMD equivalent is `start-aiask-dev.cmd --webpack`. Never run both compilers simultaneously.

## Shutdown

Wait for ongoing saves/uploads to finish, then use Ctrl+C in the startup window or double-click `stop-aiask-dev.cmd`. The stop command sends a local authenticated request to the current supervisor, which terminates only its own child process tree. Save editor buffers before normal Windows shutdown. No cache, browser storage, Docker volume, migration, or user record is deleted. After Windows restarts, launch DEV again; no Windows autostart service is installed.

The supervisor runs independently of Codex when launched from Explorer or a separate terminal. Closing that terminal can stop the development server.

## Isolation and duplicate protection

- `.env.aiask-dev.local` must contain only the DEV URL and publishable/anon key. Keys are not printed.
- Required target: the `test` project in `supabase/projects.json` (AIASK-TEST); binding: `127.0.0.1:3001`.
- The existing `.env.local` is not overwritten. Child environment overrides the two Supabase settings and disables the inherited AI provider configurations, preserving the previous DEV behavior.
- Ports 3000 and 3001 are checked using sockets (IPv4 and IPv6), without slow CIM port enumeration. Occupied ports block startup; no unknown process is killed.
- An exclusive startup lock prevents concurrent managed launches. A live supervisor is reported with its PID. Stale metadata is removed only when its recorded supervisor no longer exists.
- Runtime control token, logs and state live under ignored `.aiask-dev/`. Do not share that directory; app logs may contain diagnostics from authenticated use.
- SWC receives an absolute `.swc` cache path. No automatic cache deletion or permission changes occur.

## Diagnostic findings — 2026-12-02

- Visible RAM: 3,752 MiB (approximately 3.66 GiB).
- Available RAM: 17 MiB initially; 34 MiB after stopping the verified old Next tree; 38 MiB at supervisor launch.
- CPU: 100% in the post-stop snapshot. These are point-in-time samples, not sustained averages.
- C: free disk: 27.27 GiB.
- No Docker Desktop or vmmem process appeared in the sampled list. `wslservice.exe` existed; its reported working set was zero, which does not establish zero total WSL resource use.
- Previous startup failures included no listener after Windows restart, an instance on 3000 instead of 3001, blocked `.ps1` execution in Windows PowerShell, and SWC cache path errors.
- Historical Webpack logs contain homepage 200 responses and Documents 200 responses. One Documents request took 90 seconds, about 81 seconds in the auth proxy; a later request took 3.5 seconds. Therefore delayed private requests must not automatically be classified as compilation or Supabase database failure.
- Google font download is a dependency of the layout, but no captured error establishes it as the root cause. Font configuration was preserved.
- Severe memory/CPU pressure is confirmed. Do not start Docker; close unused applications and browser tabs manually before compiling. The launcher warns below 512 MiB available RAM; it does not terminate unrelated processes.

## Acceptance scope

The automated startup probe verifies the homepage and reports HTTP status/duration for Workspace, Notes and Documents without loading browser cookies or reading browser-local notes. Signed-in route content and cloud API success require a separate authenticated acceptance observation; unauthenticated redirects cannot prove these criteria.

Compilation measurements use existing caches and are not cold-cache benchmarks. Do not delete caches to manufacture a comparison on this machine. Node memory figures must distinguish working set from private committed memory because Windows may page most memory out under pressure.

## Measured compiler comparison

| Observation | Webpack | Turbopack |
| --- | --- | --- |
| Available RAM at launch | 38 MiB | 38 MiB |
| Supervisor to Next Ready | 10.759 s | 10.972 s |
| Homepage HTTP 200 | Not obtained during ~3 min 10 s observation before shutdown | 54.749 s after startup |
| First-page warmup after Next Ready | Not completed in observation | About 43.8 s (includes a timed-out probe and 5 s retry interval) |
| Server processes private memory, sampled | About 684 MiB total | About 240 MiB total |
| Private route probes | Not reached | Workspace 307/336 ms; Notes 307/103 ms; Documents 307/359 ms |

Turbopack is selected as the default based on this limited machine-specific observation. Both runs were under extreme RAM pressure and used existing caches; ordering and cache state affect results. No general compiler performance claim follows. Turbopack reported a 273 ms slow-filesystem benchmark warning. Webpack remains available explicitly.

SWC 1.16.21 native load passed with the absolute cache; Next 16.4.5. Six synthetic startup tests passed (`node --test tests/dev-aiask-startup.test.cjs`), covering target/key/config rejection, occupied sockets, and HTTP 200 versus login redirect. Duplicate managed startup was rejected. The managed shutdown endpoint acknowledged termination; unrelated processes were not terminated.

## Interpreting failures

- `ECONNREFUSED`: nothing accepts the local connection; inspect server exit/port conflict.
- `HTTP_TIMEOUT`: connection/request did not complete in the probe deadline; inspect compilation logs and RAM before assuming database failure.
- HTTP 307 on a private page: expected sign-in gate, not successful authenticated page acceptance.
- Supabase/API errors such as PGRST002 occur after the local HTTP server is available. Preserve the sanitized API code and timestamp; do not restart the database or reapply migrations based on a local socket failure.

No database, migration history, production environment file, browser-local note, Windows security setting, or Docker configuration was changed in Phase 1I. Authenticated three-page acceptance remains pending user observation; no session tokens were copied into the supervisor or report.

## Restart acceptance

The managed Turbopack server was stopped through the token-protected local control endpoint and relaunched with no compiler flag (the new default). The independent supervisor survived completion of its launching shell command. On this second run:

- Available RAM at launch: 15 MiB.
- Supervisor to Next Ready: 20.197 s.
- Homepage HTTP 200: 77.992 s after startup, following one 30 s probe timeout.
- Workspace: HTTP 307 in 1,684 ms; Notes: HTTP 307 in 651 ms; Documents: HTTP 307 in 1,254 ms.
- Runtime logs: `.aiask-dev/supervisor-restart.stdout.log` and the timestamped Turbopack log.
- Syntax check and `git diff --check` passed (Git emitted line-ending conversion warnings only).

This verifies a development-server restart, not an actual Windows reboot. Windows reboot naturally ends the server: run the CMD launcher again each day. Current measurements establish local startup/restart recovery under memory pressure; they do not prove signed-in cloud content acceptance or eliminate all latency under ongoing resource exhaustion.
