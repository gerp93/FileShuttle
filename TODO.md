# TODO

This app's own backlog of future features and fixes — not a KVG_Standards
compliance checklist (see [KVG_Standards](https://github.com/gerp93/KVG_Standards)
and this repo's `REPO_SCOPE.md` entry for that). Just what's not built yet.

## Features

- Phone access, next steps (the first phase, "open File Shuttle from the phone",
  is done: Settings → Remote access, an HTTP server on 127.0.0.1 behind
  `tailscale serve`, the same UI in the phone's browser). The hub/worker split is
  prepared and runs in one process (workers table, `worker_id`/`run_uid`,
  `src/shared/workerProtocol.ts`, in-process transport). The network
  transport, pairing and a second worker (the Machines section) are done in
  phase 5a, and the desktop app's "Connect to a hub" (with sending its mappings and jobs to the hub) in phase 5b.
  Still to do: importing run history; a web-push or notification path
  for finished runs; a PWA manifest/icon so it can be added to the home screen;
  a check on a real phone and a real tailnet (the layout was written for ~390 px
  but only built and unit-tested here).

- Headless server, next steps (phase 4a is done: `fileshuttle-server` .deb,
  `hub`/`all`, loopback + `tailscale serve`; phase 5a added `worker`, pairing, tokens and
  an outbox). Still to do: a Windows build of the headless worker and starting it at logon (the desktop app is already a worker
  while it runs). Not tried on a real second machine over a real tailnet (the Windows DPAPI path has now run for real:
  its script was invalid and is fixed). File Shuttle ships no MCP server (it was
  removed again: the KVG MCP gateway reaches the normal HTTP API instead). Not checked yet: the .deb built and installed by the real
  workflow, Node SEA's `process.argv` handling, and a real tailnet.

- Worker self-update, next steps (a paired Windows worker now follows the hub's version, see README). Still to do:
  keep the previous installer so a new version that will not start can be rolled back automatically; update the
  Linux `fileshuttle-server` worker the same way (today it needs the .deb); publish a SHA-256 beside the installer
  (the release only has electron-builder's SHA-512 in `latest.yml`); try it for real over a real tailnet (the install
  step runs the NSIS installer with `--updated /S --force-run` as electron-updater does, but was not run here against a
  per-machine install).

- Windows Task Scheduler integration so scheduled jobs can run even
  when the app itself isn't open. Schedules and watchers only fire while the
  app process is running; "catch up" covers gaps but not a closed app that
  never gets reopened.
- Watch mode that processes only the *new* files instead of re-running the
  whole job (needs the engine to accept an explicit file set, and a story for
  how later steps in a chain learn which files an earlier step produced).
- Job preview that simulates later steps against the earlier steps' output
  (today each step is previewed against the folders as they are now).
- Undo/restore from the Trash on macOS (Windows and Linux are done; Electron can
  trash but not restore).
- Undo for an unzip that merged into an existing folder (needs per-file
  extraction records so the user's own files can be told apart).
- Move or copy one mapping into another job from the job editor (today a
  mapping is cloned only with its whole job, or added again by hand).

## Reliability and performance

- Journal each file's outcome as it happens, not when its step finishes, so a
  crash *mid-step* still leaves a history row (and undo) for the files already
  handled. Today a crash loses at most the one in-flight step's record.
- Moves/copies/zips run one file at a time to keep conflict resolution
  deterministic; throughput could be raised by parallelising the safe cases.
- Run `npm run smoke` in CI (needs a display; currently local only).

## Fixes

-
