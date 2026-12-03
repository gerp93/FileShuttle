# FileShuttle

<img src="assets/logo.png" alt="FileShuttle logo" width="160" />

A desktop app that moves files between folders on a schedule, or on demand.
A **job** is an ordered list of **steps** (a source folder, an action,
optional filters, and what to do on a name clash) with one schedule: it runs
manually, on an interval, daily, or the moment a file lands in a watched folder. It runs in the system tray so schedules keep firing in the
background, with desktop notifications when a scheduled run finishes.

This repo follows [gerp93/KVG_Standards](https://github.com/gerp93/KVG_Standards) —
theming, release/CI, self-update, licensing, and database location all
come from there rather than being reinvented locally.

## Features

- **Jobs** — an ordered list of steps with one schedule, set once on the
  job. Steps run top to bottom and are recorded individually in History.
- **Steps** — a source folder, an action and (except for delete) a
  destination, each configured on its own. A step belongs to one job and is
  edited inside it: the job editor lists the steps, and clicking one opens its
  settings in a side panel (a full-screen sheet on a phone). To use the same
  settings in another job, duplicate the job or the step. A step can be
  switched off so the job skips it. (In the code and database a step is a
  *mapping*.)
- **Actions** — move, copy, delete (Recycle Bin), zip, or unzip.
  Zip compresses each file or folder found directly in the source folder
  into its own `.zip` in the destination, leaving originals in place.
  Unzip extracts matching `.zip` files into a same-named subfolder of the
  destination, then sends the original zip to the Recycle Bin.
- **Filters** — 0 to N rules per step (extension, wildcard/regex
  filename, size in bytes, modified/created date, download source). Rules are grouped: a file
  must satisfy every group (AND), and inside a group any one rule is enough
  (OR), so `(zip OR bak) AND larger than 1 MB` is one step. Filters are
  validated when you save, so a bad regex or a size like `5MB` is caught
  immediately.
- **Folders** — type or paste a source/destination path (Explorer's quoted
  "Copy as path" works) and it is checked as you go; Browse opens at the folder
  already entered.
- **Keep newest N** — leave the newest N matching files in place and act on the
  rest (handy for pruning a backup folder). Optionally count each file
  extension separately, e.g. keep the 3 newest `.zip` and the 3 newest `.bak`.
- **Conflict handling** — overwrite, skip, or auto-rename on a name clash.
- **Preview** — see exactly which files a step or job would touch, with
  total size, files that would be replaced, and per-file detail, without
  changing anything. A preview runs the same code as a real run.
- **Scheduling** — manual only, every N minutes, daily at one or more set times, or watch
  folders for new files. Watching uses OS filesystem notifications rather than
  polling, so it has no meaningful ongoing cost. Optionally **catch up**: if the
  app wasn't running (or the PC was asleep) when a job was due, it runs once on
  start-up or wake.
- **Live progress and Cancel** — long runs show what they're doing (scanning,
  *N of M files*, which step) and can be cancelled; completed work is kept and
  recorded.
- **Run history and Undo** — runs grouped by day, each with its steps, counts
  and the reason for any failed file; the full file list of a step opens in a
  side panel. Undo for moves, copies, zips, unzips and deletes (see
  [Safety](#safety-and-undo)).
- **Background/tray mode** — closing the window keeps FileShuttle running
  in the system tray so schedules keep firing; optional start-at-login
  toggle in Settings.
- **Phone access** — open the whole UI from your phone over Tailscale (off by
  default). On a phone the navigation moves to a tab bar along the bottom and
  panels and dialogs open as full-screen sheets. See [Open it from your phone](#open-it-from-your-phone).
- **Theming** — pick any [VisualAssault](https://github.com/gerp93/VisualAssault)
  color theme.

## Open it from your phone

FileShuttle can serve its full UI to your phone's browser over your private
[Tailscale](https://tailscale.com) network. It is **off by default**.

1. On the PC, open **Settings → Phone access**, set a password (8+ characters)
   and switch on **Allow access from my phone**. FileShuttle then listens on
   `127.0.0.1:8765` only (the port is configurable); nothing else on the network
   can reach it directly.
2. In a terminal on the PC, publish that port to your tailnet:

   ```
   tailscale serve --bg --https=8765 http://127.0.0.1:8765
   ```

   This gives FileShuttle its own address on a port of its own and leaves the plain
   `https://<pc-name>.<tailnet>.ts.net` (port 443) free for other things; use the
   port you set above if you changed it. **Never use `tailscale funnel`** — that
   would put the app on the public internet. `tailscale serve` keeps it inside your
   tailnet and adds the `Tailscale-User-Login` header the optional allow list below
   relies on.
3. On the phone (signed in to the same tailnet), open the address
   `tailscale serve` prints (`https://<pc-name>.<tailnet>.ts.net:8765`, with the
   port) and sign in with the password.

What you get: jobs and their steps, history, undo and settings, with live progress. Folders are
picked with an in-page folder browser (it lists the PC's folders). Desktop-only things —
database location, start with Windows, update check and "open in
Explorer" — are not offered from the phone, and the Phone access settings
themselves can only be changed on the PC.

How it is protected:

- Listens on `127.0.0.1` only; every `/api` route needs a signed-in session
  (random id in an `HttpOnly; Secure; SameSite=Strict` cookie, 30 days idle expiry,
  all sessions dropped when the password changes).
- The password is stored only as a salted scrypt hash. Five wrong attempts in 15
  minutes locks sign-in for that client for a while.
- Optional **Allowed Tailscale logins** (e.g. `someone@gmail.com`): when set, anyone
  else is refused before the password is even asked for. This trusts the
  `Tailscale-User-Login` header, which is only trustworthy because the server accepts
  connections from this PC alone, behind `tailscale serve`.
- State-changing requests must come from the same origin and carry a custom header
  (CSRF), the page is served with a strict Content-Security-Policy, and only an
  explicit list of operations can be called (see `src/main/api/channels.ts`).

## Headless server

The hub and worker also run **without Electron**, as one Node program, for a
Linux box that is always on. It serves the same web UI and API as "Open it from
your phone", with password sign-in, and is packaged as a `.deb`
(`fileshuttle-server`) by KVG_Standards' `release-node-deb.yml`.

```bash
fileshuttle-server --version
fileshuttle-server set-password   # asks twice (hidden); or pipe the password on stdin
fileshuttle-server all            # hub + a worker in this process (what the service runs)
fileshuttle-server hub            # hub only
fileshuttle-server pair-code      # make a one-time code for pairing a machine (hub's data folder)
fileshuttle-server worker pair --hub https://<hub name>.<tailnet>.ts.net:8765 --code ABCD-2345 [--name "Office PC"]
fileshuttle-server worker         # run as a paired worker (see "Workers on other machines")
```

- **Loopback only.** It listens on `127.0.0.1:8765` and refuses to start on any
  other address (`FILESHUTTLE_SERVER_HOST`) unless you also set
  `FILESHUTTLE_SERVER_ALLOW_NON_LOOPBACK=1`, which is not needed and not
  recommended. It can move and delete files, so it is never exposed directly.
- **Reach it with `tailscale serve`, never Funnel:**
  `sudo tailscale serve --bg --https=8765 http://127.0.0.1:8765` shares it with your
  tailnet only, at its own address `https://<hub name>.<tailnet>.ts.net:8765`, and
  leaves the plain `https://<hub name>.<tailnet>.ts.net` (port 443) free for other
  apps or a landing page. Do not use `tailscale serve --bg 8765`, which claims the
  root of port 443. `tailscale funnel` would publish it to the whole internet; don't.
  A box that already has the old rule keeps working until you change it: add the
  new rule, check the new address, then take the old one away with
  `sudo tailscale serve --https=443 off` (this package never rewrites a running
  Serve config). Whatever uses the old address (a paired worker, a phone bookmark)
  must be given the new one.
- **Settings** are in `/etc/fileshuttle-server/server.env` (all commented
  defaults, no secrets): data folder (`/var/lib/fileshuttle-server`), port, host,
  web folder, trash folder. The password is stored hashed in the database.
- **First start.** The package enables the service but does not start it. Set the
  password (`sudo -u fileshuttle-server fileshuttle-server set-password`), then
  `sudo systemctl start fileshuttle-server`.
- **Which folders jobs can touch.** The unit runs as the unprivileged user
  `fileshuttle-server` with `ProtectSystem=strict` and `ProtectHome=read-only`, so
  it can read most things but write only to its data folder. A job that changes
  files elsewhere, including anywhere under `/home`, fails until you add the
  folders with a drop-in (`sudo systemctl edit fileshuttle-server`):

  ```ini
  [Service]
  ReadWritePaths=/srv/inbox /mnt/data
  ```

  The user also needs normal file permissions there. Deleted files go to a
  freedesktop trash (default `<data dir>/Trash`; folders on another drive use
  that drive's `.Trash-<uid>`); if a file can't be trashed it is left in place and
  the file fails, never deleted outright.
- Removing the package keeps the data; purging deletes the database and settings
  (and the user), but not files still in the trash.
- **Automatic deploys to the Holocron.** `.github/workflows/deploy-holocron.yml` installs each new release on the author's house server through its self-hosted
  GitHub runner (the reusable `deploy-holocron.yml` of `kvgenius/KVG_Standards`, type `deb`). It runs after a successful push-triggered **Auto Release** on `main` (a
  `workflow_run`, because the `.deb` exists only once the release has finished; a `release:` or tag trigger would be refused by the deploy's guard), restarts
  `fileshuttle-server.service` and checks that `http://127.0.0.1:8765/` answers. **A deploy restarts the hub, so a job that is running at that moment is interrupted.**
  Releases made by hand (Cut Release) do not deploy; install those with `apt install`. It only works with a runner on that box.

### Workers on other machines

A second computer can run jobs for the hub: the hub keeps the database, history
and web UI, the worker moves files on its own disks.

1. **Make a code.** On the hub: Settings → Machines → *Pair a machine* (also on the
   phone page), or `fileshuttle-server pair-code`. It shows `XXXX-XXXX`, valid 10
   minutes, usable once; five wrong tries void every open code. Only a hash is kept.
2. **Pair.** On the other machine:
   `fileshuttle-server worker pair --hub https://<hub name>.<tailnet>.ts.net:8765 --code XXXX-XXXX --name "Office PC"`.
   The hub address is the hub's own Serve address, including its port. It must be `https://` (a tailnet name behind `tailscale serve`);
   plain `http://` is accepted only for `127.0.0.1`, `localhost` and `::1`, and
   anything else is refused before the code is sent. The worker gets a long random
   token: Linux/macOS keep it in a `0600` file in a `0700` folder, Windows
   encrypts it with DPAPI. The hub keeps only its SHA-256 hash. The token is
   never in a URL or a log line.
3. **Allow folders.** The worker refuses every path outside its list, whatever the
   hub says (job folders, folder browsing and checks, undo, restoring from the
   trash). An empty list refuses everything. Set it on the worker only:
   `FILESHUTTLE_WORKER_ALLOWED_FOLDERS="/srv/inbox:/mnt/data"` (`;` on Windows), or
   `"allowedFolders": [...]` in `worker.json`. Symlinks are resolved first and
   Windows compares case-insensitively.

   Each folder also says what is allowed in it. In `worker.json` an entry is
   `{ "path": "D:\\Inbox", "mode": "read-write", "deletes": false }`:
   `mode` is `"read"` (the folder can be a source for a copy or a zip and be
   browsed, nothing in it changes) or `"read-write"` (files may also be written
   into it), and `deletes` (only with `"read-write"`, off unless you switch it on)
   lets files leave the folder: a delete, a move out, an unzip that consumes its
   zip, an undo that removes a copy. An entry that leaves `mode` or `deletes` out
   gets the lesser one. When listed folders sit inside each other the innermost
   decides, so a read-only folder can be carved out of a writable one. A plain
   path (the older form, and the environment variable) keeps full rights, exactly
   what it could do before; the worker rewrites an older file once, keeps a copy as
   `worker.json.before-folder-modes`, and counts every change in `settingsVersion`.
4. **Run it:** `fileshuttle-server worker`. It connects to `wss://<hub>/api/workers/ws`,
   keeps a local copy of its schedule (so it keeps running while the hub is away),
   reconnects with a back-off up to 60 s, and sends a heartbeat every 30 s.
5. **Pause and the log.** `fileshuttle-server worker pause` makes the machine run
   nothing (schedules, watched folders, Run now and undo are all refused, never
   queued; a job already running stops before its next step); `worker resume`
   lifts it. The switch is in `worker.json`, so a running worker notices it before
   its next run. A pause set on the machine can only be lifted on the machine.
   `worker status` shows the pairing, the pause, the settings version and what each
   folder allows. The worker keeps its own record in `worker.log` in its data
   folder (one line per command received, change to its settings, refusal and
   finished run; rotated at 1 MB, three old files kept); `worker log -n 40` prints
   the end of it. The machine's file is the record, whatever the hub shows.
6. **Seen and changed from the hub (protocol 3).** A worker reports its own settings
   (folders with their rights, the pause, a settings version) to the hub right after
   it connects and whenever they change; the hub keeps the last copy and shows it,
   with when it was reported, under **Settings → Machines** for each machine. The
   page can ask a worker to *tighten*: remove a folder, make it read-only, turn
   deletes off, pause (and resume a pause the hub itself set). The worker sorts every
   request itself, from what it would do to its own settings, and applies a tightening
   at once (written, logged, enforced from the next file). Anything that would give
   it more access (a new folder, write or delete rights, lifting a pause set on the
   machine) is refused, so a hub that was broken into cannot widen a worker; that is
   done on the machine. A folder list given by `FILESHUTTLE_WORKER_ALLOWED_FOLDERS`
   cannot be changed from the hub. A hub still accepts protocol 2 workers (the
   version before this); they report no settings and the page says to update them.

Settings (environment, then `worker.json` in the data folder; default
`~/.local/share/fileshuttle-worker`, `%LOCALAPPDATA%\FileShuttleWorker` on Windows):
`FILESHUTTLE_WORKER_DATA_DIR`, `FILESHUTTLE_WORKER_HUB`, `FILESHUTTLE_WORKER_NAME`,
`FILESHUTTLE_WORKER_ALLOWED_FOLDERS`.

- **Offline machines.** A machine is online while its socket is open and offline
  after about 90 s of silence. "Run now" for an offline machine is queued on the hub
  ("Waiting for <machine>"), can be cancelled, and is sent once, when it reconnects.
  A scheduled run missed while it was offline is not queued.
- **Reports are never lost.** A worker writes each finished run to a local outbox
  and removes it only after the hub acknowledges it; the hub stores a run once.
- **One machine per job.** A job runs on the machine picked for it, and its mappings
  run there too. For a remote machine the hub checks each mapping's folders against the
  folders that machine reported when the job is saved (the machine checks again at run
  time). Moving a job to another machine moves its mappings with it. Removing a machine revokes its token
  (history stays); it is refused while the machine still has mappings or jobs.
- **Versions.** The Machines list says when a worker is older than the hub. A Windows desktop worker updates itself to the hub's version (see *The desktop app as a worker*).
- With a Tailscale allowed-logins list on the hub, the worker machine's login must be
  on it.

#### The desktop app as a worker

The desktop app can be the worker too, so a hub on a house server runs the jobs for your PC.
**Settings → Connect to a hub** (desktop only; a phone session cannot reach it):

1. Make a code on the hub, then enter the hub's `https://` address and the code. The token is stored with
   Windows DPAPI (a `0600` file elsewhere) in the app's data folder, `hub-link`.
2. **Allow folders** (one per line; the same rule as above: the hub cannot change the list, and an empty list refuses
   everything). *Add the folders my jobs use* fills it from this app's own jobs for you to review.
3. **Bring this computer's jobs to the hub** (optional): *Send my jobs to the hub* copies them to the hub
   on this computer's account (they never run on the hub itself), with their schedules, filters, step order and
   the time each job last ran (so connecting does not make a job look overdue and "catch up" run it at once). Tick
   *leave the jobs switched off* to look them over on the hub first. It is all or nothing, nothing in this app is changed,
   and the hub refuses it if this computer already has mappings or jobs there. Run history stays in this app.
4. While connected, **this app's own jobs are paused** (its scheduler and folder watchers are not started; nothing is
   deleted) and a bar on every page says so, with *Open the Hub*. *Disconnect* forgets the token and the pairing, and
   the app runs its own jobs again; the machine stays on the hub until you remove it under Machines (and if you sent
   the jobs, they now exist in both places: switch off or delete one set).

Closing the window keeps the worker running in the tray, like the app's own schedules.

**It keeps itself on the hub's version (Windows installer build).** A connected Windows worker asks the hub which
version it runs (`POST /api/workers/hub-info`, answered only to a paired machine's own token) a couple of minutes after
it starts and every 15 minutes after. When the hub's version is a plain `X.Y.Z` **newer** than the worker's (compared
as numbers: `0.0.10` is newer than `0.0.9`), the worker downloads
`FileShuttle-Setup-<version>.exe` and `latest.yml` from `https://github.com/kvgenius/FileShuttle/releases/download/v<version>/`
(the hub only names a version, never a URL), checks the installer's size and SHA-512 against `latest.yml` (the checksum
the release publishes; no SHA-256 file is published), and only then runs it silently over the existing install and
restarts. A missing or different checksum, name, version or size installs nothing and leaves the running worker as it is.
It never downgrades, waits while a job is running, and after a failure waits 15 minutes, then 30, 60 � up to a day, and
gives up on that hub version after 5 failures (a newer hub version starts fresh). If the installer ran but the app is
still the old version at the next start, that counts as a failure too. The state is `updates\state.json` in the app's data
folder; the installer is deleted once the new version runs. There is no automatic roll back: the old installer is not
kept, so a bad release is fixed by releasing a newer one (the hub's version is what counts). A hub older than this
feature has no `hub-info` route, so its workers are updated by hand once. The Linux `fileshuttle-server` worker is not
covered (it is updated with the `.deb`).

**Once this computer is connected, the app's window is the hub's page.** It opens the hub's own web page (the same page
a phone or browser shows, and you sign in there), not this app's old Jobs, Mappings, History and Settings screens, and
that page gets none of the app's own access to this computer. If the hub does not answer, the window says so and
retries (every 15 seconds, or *Try again*) instead of showing a local copy. The tray icon's first line says what this
computer is doing (connected, waiting for the hub, paused); its menu can open the hub in the browser and pause or resume
this computer (a pause set here can only be lifted here). To get the old screens back (to *Disconnect*, for instance),
choose *Open the old local screens* in the tray menu, or start the app with `--local-ui`.

Build it with `npm run build:server` (one file, `dist/server/fileshuttle-server.cjs`,
no `electron` in its imports; a test enforces that).

## Safety and undo

FileShuttle moves and deletes real files, so it is conservative by default:

- **Nothing is permanently deleted.** Delete and the zip that Unzip consumes go
  to the Recycle Bin.
- **Overwrite is recoverable.** When a step overwrites existing files, the
  replaced file is sent to the Recycle Bin first. If the Recycle Bin can't take
  it (network shares don't have one), that file is left alone and reported. A
  Settings toggle turns the backup off for people who overwrite on network
  drives.
- **Preview before you trust it.** Running a never-run job that deletes or
  overwrites offers a preview first.
- **Unsafe steps are refused.** A destination that is the source folder, or
  inside it while subfolders are included (always, for zip), would make a
  step eat its own output; it is rejected when saved and again at run time.
- **Unzip is bounded.** Archives with too many entries or too much data (a "zip
  bomb") and archives containing paths that would escape the destination are not
  extracted. The limits are configurable in Settings (default 100,000 entries /
  20 GB).
- **Crash-safe database.** The database is SQLite (`node:sqlite`) in WAL mode:
  every change is written straight to disk, and multi-step writes are
  transactions. The first launch of a version using this driver keeps a copy of
  the existing file as `fileshuttle.db.pre-native-sqlite` beside it (never
  deleted by the app). An unreadable database is quarantined and, if an older
  `.bak` exists, restored from it.
- **Hub and worker, in one process.** Inside the app, a *hub* (database, window,
  phone page) talks to a *worker* (scheduler, folder watchers, file mover) with
  JSON messages (`src/shared/workerProtocol.ts`) over an in-process link; nothing
  looks different from outside. Every mapping, job and run belongs to a worker
  (the `local` one, named after this computer), each run has a `run_uid` so a
  report delivered twice is stored once, and a worker's `schedule_version` goes
  up whenever its schedule changes. The first launch of this version keeps a copy
  of the database as `fileshuttle.db.pre-workers` (never overwritten or deleted by
  the app).
- **Mappings belong to their job.** Each mapping row carries its job (`job_id`,
  deleted with the job) and its place in the job (`sort_order`); the old
  `job_steps` table is gone. The first launch of this version rewrites older
  databases in one transaction: a mapping several jobs used stays with the
  lowest-numbered job (with its history) and the others get their own copy, a
  mapping used twice in one job gets a copy for the second use, and a mapping
  no job used becomes a job of its own, switched off and run by hand. Run history
  is not changed. If anything fails, nothing is changed. Before it runs, a copy of
  the database is kept as `fileshuttle.db.before-job-mappings` (a timestamped
  name if that file already exists; never deleted by the app).
- **One run at a time.** A job can't run twice concurrently, and runs execute
  one after another, so two runs never race over the same files.

### What Undo does

| Action | Undo |
| --- | --- |
| Move | Moves the files back (only into a free spot; nothing is overwritten) |
| Copy | Sends the copies to the Recycle Bin |
| Zip | Sends the created archives to the Recycle Bin |
| Unzip | Restores the original `.zip` from the Recycle Bin, then removes the extracted folder — but only if the zip came back, and never for a folder the unzip merged into |
| Delete | Restores the files from the Recycle Bin |
| Overwrite | Also brings back the files the run replaced |

Restoring is supported on **Windows** (the Recycle Bin, through the Windows Shell)
and **Linux** (the freedesktop.org trash: `files/` and `info/*.trashinfo`, so the
desktop's own "Restore" works too). It only works while the items are still in
the trash, and a file is never overwritten when it comes back. The History dialog
lists exactly what Undo will do before you confirm. macOS is not supported yet.

### Things to know

- The **Download source** filter sorts browser downloads by the website they came
  from. It reads the origin Windows browsers record on every downloaded file (the
  `Zone.Identifier` stream), and checks both the page you started the download on
  and the URL the file was fetched from, so `github.com` catches files served from
  its CDN too. Enter a domain (`github.com`, which also covers its subdomains) or
  a domain with a path (`github.com/owner/repo`). Files with no recorded origin
  (made by another program, copied off an NTFS drive, extracted from a zip) never
  match and are simply left alone, as are a browser's unfinished `.crdownload` /
  `.part` files. Windows only. To sort a Downloads folder, make one move step
  per website, put them in a watch job in the order you want them to win, and give
  each a different destination: a moved file is gone, so the first matching
  step claims it.
- A **watch** trigger runs the *whole job* (every step, in order), not just
  the new file. Folders a job writes into are never watched, so a chained job
  can't re-trigger itself.
- A job **preview** shows each step against the folders as they are right now,
  so a step that works on files an earlier step produces will look emptier than
  it will on a real run.
- Schedules and watchers only fire **while FileShuttle is running** (use
  start-at-login and the tray). Catch-up covers the gaps. Windows Task
  Scheduler integration is on the [backlog](TODO.md).

## Running from source

```bash
npm install
npm run generate-icons   # first time, or after changing assets/logo.png
npm run dev
```

## Testing

```bash
npm test            # unit + integration tests (Vitest)
npm run typecheck   # main process and renderer
npm run smoke       # boots the real Electron main process against a throwaway data folder
```

The tests exercise the engine against real temporary folders, the database layer
against a real SQLite (`node:sqlite`) database, the file watcher against real filesystem events,
and (on Windows, outside CI) the Recycle Bin restore against the real bin using
only files the tests create. CI runs the typechecks and `npm test` on every PR.

## Building

```bash
npm run build
npm run package
```

## Project layout

- `src/main/` — Electron main process
  - `engine/` — the file engine: `mover.ts` (run), `undo.ts`, `zipStream.ts`
    (streaming zip), `recycleBin.ts` (restore), `freedesktopTrash.ts` (Linux trash and restore), `filters.ts`
  - `database/` — `node:sqlite` (named only in `sqlite.ts`), schema/migrations,
    file copies
  - `services/` — previews, retention, start-at-login
  - `hub/` — the hub: worker registry, schedule sync, command dispatch, run history writes
  - `worker/` — the worker: run executor, runtime, and the in-process transport
  - `settings/` — app settings split into hub settings and run settings
  - `scheduler/` — interval/daily scheduler and the folder watcher (worker side)
- `src/server/` — the headless server: `cli.ts` (commands), `config.ts` (env settings), `server.ts` (hub + worker + web), `entry.ts`; built by `vite.server.config.ts`
- `deploy/` — systemd unit, env file and Debian maintainer scripts for the server package
- `src/main/preload.ts` — typed bridge to the renderer
- `src/renderer/` — React UI (Jobs, Job editor with its steps, History, Settings)
- `src/shared/` — types and pure logic shared by both sides: validation, path
  safety, schedule maths, undo planning

See [TODO.md](TODO.md) for the current backlog.
