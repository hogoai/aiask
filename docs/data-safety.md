# Data safety

| Environment | Supabase project | Data |
| --- | --- | --- |
| Production (`main`) | `qvnmhmpebxltwegqmtpw` | Real user data |
| Every Preview and local development | `axpymxchbzpjbkxxwapn` (AIASK-TEST) | Synthetic data only |

Both references live in `supabase/projects.json`. A Preview build fails if it is pointed at Production, and a Production build fails if it is pointed at AIASK-TEST.

## Changing the database

1. Add a new forward-only migration and its test. Open a pull request; CI applies it to a disposable database.
2. Apply it to AIASK-TEST and check the Preview.
3. Back up Production, then apply the migration to Production.
4. Merge the pull request.

Never copy real user data into AIASK-TEST, a pull request, or this public repository.

## Backup (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup-aiask.ps1 -Setup
```

Setup asks for a Supabase **secret key** (Project Settings > API Keys). The key is encrypted for the current Windows user. It then runs the first backup and schedules one every Sunday at 10:00, or at the next opportunity if the computer was off. Backups are stored in `%USERPROFILE%\AIASK-Backup`; the newest 8 are kept.

A backup contains every table in the `public` schema, account records, and all stored files. Row counts and file sizes are checked before a backup is accepted. It does not contain passwords, authentication settings, email templates, or the table structure, which comes from `supabase/migrations`. Backups hold private data in readable form: keep a second copy somewhere safe.

## Restore

1. Create an empty project and apply every migration in order.
2. Run `scripts\restore-aiask.ps1 -Backup <backup folder>`. It writes numbered SQL files and does not contact any project.
3. Run those files in order in the SQL Editor of the empty project. Each file is one transaction.
4. Run the same command with `-UploadFiles` to upload the stored files.

The script targets AIASK-TEST. Restoring to Production requires `-Project production` and typing the project reference. Rehearse with synthetic data only.
