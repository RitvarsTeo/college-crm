# Office PC relay for the phone call list

His pick 17.12.2026. Vercel cannot reach the phone system's call list since 13.11 (the connection times out). This PC can.
The call list token stays in Intake: each run asks Intake for it (at most once per 10 minutes) and keeps it in memory only.
A scheduled task here reads the list every 15 minutes in working hours and posts it to Intake (`/api/inbound/pbx-relay`).

## Run folder

`Desktop\WF\Local Repo\Projects\College CRM\pc-pbx-relay\` holds `pbx-relay.mjs` (a copy, made by `install-task.ps1`),
`.env.local` and `relay.log`. `.env.local` is ignored by git (`.env.*` in the Local Repo `.gitignore`).

`.env.local`:

| Name | Value |
|---|---|
| `PBX_RELAY_SECRET` | the relay's own secret, the same value in Vercel and Bitwarden |
| `INTAKE_URL` | `https://intake.novikontas.org` |

## Steps

1. Check the call list answers from this PC (asks Intake for the token, reads the list once, sends nothing): `node pbx-relay.mjs --check` in the run folder.
2. Install the task: `powershell -ExecutionPolicy Bypass -File install-task.ps1` (copies the script, creates
   "Intake phone call list relay", Mon-Fri 07:30-18:00 every 15 minutes).
3. `relay.log` has one line per run: from where, how far, how many calls. Never a number, a name or a secret.
