# Plan: one UI on the hub, workers that only do the work

Status: **plan, not built yet** (written 2026-11-29). Nothing here changes how File Shuttle works today.

## In short

Today the hub (`fileshuttle-server` on the Linux box) has a web UI, and the Windows desktop app still has a
full window of its own, with its own database, even after it has been paired as a worker. Two UIs that both
look like "File Shuttle" is confusing.

The plan:

- **The hub is the only UI.** Mappings, jobs, schedules, history, undo and every machine's settings are seen and
  changed there.
- **A worker is just a worker.** It takes job requests from the hub ("copy this here, with these parameters"),
  runs them inside the folders it allows, and reports back. On Windows it runs in the background with a tray icon
  for status, pairing and a pause switch.
- **One Windows installer.** It installs the worker (with its tray icon) and pairs it, asking once for the hub
  address and pairing code. A tick box also installs the **File Shuttle app**: an Electron window you open from the
  Start menu that just shows the hub's web page, using the same saved hub address. It has no settings, jobs or
  database of its own. Left unticked, the machine is fully headless: worker plus tray icon.
- **A worker keeps its own safety net.** Its allowed folders, what it may do in each, its pause switch and its log
  live on the worker, and the worker enforces them itself, whatever the hub asks.
- **The hub can make a worker safer at any time, but never less safe on its own.** Taking a folder away or making it
  read-only applies at once. Giving more access (a new folder, write access, deletes) needs proof that you are at
  one of your own devices: a passkey (Windows Hello in the PC's browser, or Face ID / PIN on the iPhone) or a
  click on a pop-up on the PC itself. The worker checks that proof itself, so a hub that has been broken into
  cannot widen access alone.

## Goals

1. One place to look: the hub's web page, on the PC's browser or the phone.
2. A worker that is boring: no UI of its own, no second database of jobs, nothing to keep in sync by hand. On
   Windows the installer can also add an app whose window is the hub's page.
3. Settings that protect a machine stay on that machine. The hub shows them and asks for changes; it does not own them.
4. A hub that has been broken into can at worst run the jobs a worker already allows, inside the folders and modes it
   already allows. It cannot reach new folders, gain write or delete access, or lift a pause you set on the machine.
5. Nothing already set up is lost: today's mappings, jobs and allowed folders carry over.

Not goals (for now): a standalone desktop app without a hub, multiple people with different rights, and the Go/Rust
rewrite of the engine (still on the back burner).

## Who does what

| | Hub (the Linux box) | Worker (the PC, or any other machine) |
|---|---|---|
| UI | The only one: web page over `tailscale serve` | None of its own. Windows: a tray icon, and if ticked in the installer an app whose window shows the hub's page |
| Mappings, jobs, schedules | Owns them (its `fileshuttle.db`) | Keeps a read-only copy of its own schedule so it keeps running while the hub is away (as today) |
| Run history, undo records | Owns them | Writes finished runs to its outbox until the hub acknowledges them (as today) |
| Moving files | No (except its own in-process worker on the box) | Yes, on its own disks only |
| Allowed folders and what is allowed in each | Shows them, sends change requests | **Owns and enforces them** |
| Pause switch | Can pause a worker; can resume only a pause it set | **Owns it**; a pause set on the machine is lifted only on the machine or with approval |
| Approver passkeys | Shows them, relays sign-in prompts | **Stores the public keys and checks every signature** |
| Log | Shows what the worker reports | **Keeps its own log** of every command, change and refusal |
| Hub password, phone access, pairing codes | Owns them | Keeps its token (DPAPI on Windows, a `0600` file elsewhere, as today) |

## Where each setting lives

**On the worker** (in `worker.json` in its data folder, as today, with a version number that goes up on every change):

- Machine name.
- Allowed folders, each with:
  - **mode**: `read` (may be a source for copy and zip, nothing is changed there) or `read-write`;
  - **deletes**: off by default; when on, a delete or a move out of the folder may remove files (to the trash, as now).
- Pause: on/off, and who set it (`machine` or `hub`).
- Approvers: the registered passkeys (label, credential id, public key, the hub address it was made for, date added)
  and whether the PC pop-up may approve.
- Run settings the engine reads today (overwrite backup, unzip limits).
- Log retention.

**On the hub**: mappings and jobs, which machine runs each job, schedules, history, undo data, the hub password,
phone access, pairing codes, and a **copy** of each worker's last reported settings, shown with the time it was
reported. The hub never treats that copy as the truth; the worker's own file is.

## The rules for changing a worker's settings

The worker sorts every requested change itself, from what the change does, never from a label the hub puts on it.

**Tightening (and harmless changes), applied at once:**

- removing an allowed folder;
- `read-write` to `read`;
- turning deletes off;
- pausing;
- removing an approver (but never the last one from the hub; that can only be done on the machine);
- renaming the machine.

**Widening, needs approval:**

- adding a folder, or a folder that would cover more than an existing one (a parent of it);
- `read` to `read-write`;
- turning deletes on;
- lifting a pause that was set on the machine;
- adding an approver;
- changing the hub address the worker trusts.

Every change, applied or refused, goes into the worker's log, with what approved it.

If a job needs more than its machine allows, it is not quietly changed: the step fails with the worker's reason
(for example "D:\Backups is read-only on this machine"), and the hub offers "Ask the machine for this access", which
starts a widening request.

## How a widening request is approved

1. On the hub page you change a worker's setting, for example add `D:\Inbox` as read-write.
2. The hub sends the request to the worker. The worker writes down exactly what would change, makes a fresh random
   challenge for it (one use, valid 5 minutes) and answers "waiting for approval".
3. The hub page shows the request and the ways to approve it that this worker accepts.
4. You approve in one of these ways:
   - **Windows Hello in the PC's browser.** On the hub page in Edge or Chrome on the PC, "Approve with passkey" asks
     Windows Hello (face, fingerprint or PIN). This needs no pop-up of File Shuttle's own, so the PC worker may not
     need one at all.
   - **iPhone passkey.** The same button on the hub page in Safari on the iPhone asks Face ID or the iPhone's code.
   - **PC pop-up (optional).** The worker shows its own Windows notification, "Allow File Shuttle to write to
     D:\Inbox?", with Approve and Deny (optionally followed by Windows Hello). Useful when you are at the PC anyway,
     and the one path where the words you approve come from the worker itself rather than the hub's page (see the
     note below).
5. A passkey signature goes from the browser to the hub and the hub passes it on unchanged. The worker checks it
   (below). Only then does it apply the change, log it, and report its new settings.
6. Deny, or no answer within 5 minutes, drops the request. Nothing changes.

After any widening the worker also shows a short Windows notification ("File Shuttle on this PC can now write to
D:\Inbox, approved with the iPhone passkey"), so a change you did not expect is visible on the machine itself.

**A limit worth knowing.** A passkey proves that you were there and said yes, and the worker checks the signature is
for exactly the change it wrote down. But the words on the page next to the button come from the hub. A hub that
had been broken into could describe one change and ask you to approve another. The after-the-fact notification on
the PC, the log, and the fact that only widening ever asks for a passkey keep that small. The PC pop-up does not
have this gap, because its text comes from the worker. Which ways to keep is an open question below.

## Passkeys: registration and checking

Passkeys need HTTPS and a stable name. The hub's Tailscale address (`https://<hub name>.<tailnet>.ts.net:8765`)
has a real certificate from `tailscale serve`, so both browsers accept it. The passkey belongs to the hub's host name
(the port does not matter). If the hub's name ever changes, the passkeys have to be registered again.

**Registering a passkey (an "approver"):**

1. On the hub page, Settings → Machines → the worker → Approvers → "Add a passkey", on the device that will hold it
   (the iPhone, or the PC's browser for Windows Hello).
2. The worker makes a registration challenge; the browser creates the passkey (`navigator.credentials.create`) and
   the hub passes the result to the worker.
3. Adding an approver is itself a widening, so the worker does not store it until it is approved on the machine or
   by an approver it already has. For the very first one there is none yet, so it is approved on the PC: during
   setup by the installer, or by the PC pop-up. The hub page and the pop-up both show the same short code, so you can
   see they are the same request.
4. The worker stores the public key, credential id, label, hub address and date. The private key never leaves the
   device (Windows Hello keeps it in the PC's TPM; on the iPhone it is in iCloud Keychain, see open questions).

**Checking a signature** (the worker does all of this; the hub only carries the bytes):

- the credential id is one of this worker's approvers;
- `clientDataJSON` says `webauthn.get`, carries exactly the challenge the worker made for this request, and comes from
  the hub address stored with the passkey;
- the authenticator data is for the hub's host name, and says the person was present and verified (face,
  fingerprint or PIN);
- the signature is valid for the stored public key (ES256, and RS256 for older Windows Hello keys);
- the challenge has not been used before and has not expired;
- if the passkey reports a signature counter that is not zero, it must have gone up (iCloud passkeys always report
  zero, so this is skipped for them).

A well-known library such as `@simplewebauthn/server` does these checks; the choice is made when this is built.

## Pairing a new worker

The worker has no UI of its own, so **the installer pairs it**:

1. On the hub: Settings → Machines → *Pair a Machine*. It shows a code (`XXXX-XXXX`, 10 minutes, one use, as today)
   and the hub's address.
2. The Windows installer asks for the hub address and the code, and the machine name (the PC's name by default).
3. It also asks for the first allowed folders and, for each, read-only or read-write and whether deletes are allowed.
   Nothing is allowed by default.
4. A tick box, **Also install the File Shuttle app**, adds the app window (below). It reads the hub address the
   worker saved, so the address is typed only once.
5. It pairs, stores the token (DPAPI), and offers to register the first approver: Windows Hello on this PC, on the
   hub page (in the app window, or the browser if the app was not ticked).
6. The worker starts at login, as your user.

Pairing again later (a new hub, a lost token) is done from the tray icon ("Pair with a hub…"), which asks the same
questions. The existing command stays for machines without an installer or without a desktop:

```bash
fileshuttle-server worker pair --hub https://<hub name>.<tailnet>.ts.net:8765 --code XXXX-XXXX --name "Office PC"
```

Changing the hub a worker trusts is a widening, so a running worker never moves to another hub just because it was
told to.

## The local safety net, in detail

- **Strict paths** (as today): every path is checked against the allowed folders after symlinks are resolved; `..`
  is refused outright; Windows compares without regard to case. Now also: the mode and the deletes switch are checked
  for each path an action would change, including undo and restore from the trash.
- **Read-only folders** can be the source of a copy or a zip. A move out of them, a delete, an unzip into them or an
  undo that would write there is refused.
- **Pause**: while paused the worker runs nothing (scheduled, watched or "Run now"), and says so to the hub. Runs
  asked for while paused are refused, not queued, so nothing surprising happens when it is resumed.
- **Log**: a plain text file in the worker's data folder, one line per command received, change applied or refused,
  and approval, rotated by size. "Open log" in the tray menu shows it. The hub can show a copy, but the machine's
  file is the record.

## The Windows side after the change

One installer, two parts:

- **The worker (always installed)** runs in the background, started at login as your user: the Windows build of
  `fileshuttle-server worker` (already in the TODO), with a small tray icon. The tray menu has: status (connected /
  waiting for the hub / paused), Open File Shuttle (the app window if installed, otherwise the hub page in the
  browser), Pause / Resume, Pair with a hub…, Pending approvals (when the pop-up path is on), Open log, Quit.
- **The File Shuttle app (optional tick box)** is an installed Electron app (Start menu entry, self-update, as today)
  whose window is a thin shell that loads the hub's web page, the same page the phone and the browser show. It reads
  the hub address from the worker's saved settings. It has no settings, mappings, jobs or database of its own; you
  sign in to the hub there as in a browser. Its old pages (Jobs, Mappings, History, Settings) are removed. If the hub
  cannot be reached, it says so and offers to retry, instead of falling back to a local UI. Closing it does not stop
  the worker.

Left unticked, the machine is fully headless: worker plus tray icon, and the hub is opened in the browser.

## Moving off the old local database and UI

The PC still has its own `fileshuttle.db` from before it was paired, with its mappings and jobs paused.

1. **Check the hub has everything.** "Send my mappings and jobs to the hub" (phase 5b) has already copied them. The
   update compares the local list with the hub's and lists anything missing, to send before going further.
2. **History.** Old local run history is not on the hub yet. Either send it to the hub once (this needs the
   "importing run history" item from the TODO) or leave it behind; see open questions. Undo of runs made before
   pairing only works while that history exists somewhere.
3. **Allowed folders.** Today's list becomes folders with modes: each folder gets the least it needs for the jobs
   that use it now (read-only if jobs only copy or zip from it, read-write otherwise, deletes only where a current job
   deletes or moves out). A one-time summary shows what was chosen; anything can then be tightened from the hub.
4. **Retire the old database.** It is renamed to `fileshuttle.db.before-worker` and no longer opened. It is kept, not
   deleted, until you delete it.
5. **Remove the old local pages** in the same release that turns the window into the hub's page.

## What the hub runs on its own box

In `fileshuttle-server all` the hub and a worker share one process on the Linux box. There, a hub that is broken into
is the worker too, so the approval rules add nothing; the real boundary on the box stays the systemd unit
(`ReadWritePaths=` drop-in, `ProtectSystem=strict`, its own user). The same settings section is still shown on the
hub page for that worker, but its folders are the ones the unit allows.

Anything else that talks to the hub's API (for example the KVG MCP gateway) gets exactly the hub's rights: it can
tighten, and can ask for widening, but the approval still happens on your device.

## Open questions

1. **Which approval ways to keep.** Windows Hello in the PC's browser alone may be enough for the PC. Keep the PC
   pop-up as well (its text comes from the worker, which closes the gap above), or drop it to keep the worker simpler?
2. **iPhone passkeys sync.** A passkey saved in iCloud Keychain is protected by the iPhone's Secure Enclave and Face
   ID, but it also syncs to your other Apple devices signed in to the same account. Is "any of my Apple devices" fine,
   or should the iPhone approver be a device-only key (a hardware security key, for example)? This also matters if
   you leave Apple later: the passkey goes with the Apple account.
3. **Old history.** Send the PC's pre-pairing run history to the hub once, or leave it in the retired database?
4. **Standalone use.** After this the Windows app needs a hub. Is that fine, or should a PC without a hub still be
   able to run File Shuttle on its own?
5. **The very first approver.** Register it in the installer (Windows Hello in the browser), or allow the first
   widening by the PC pop-up only?
6. **Request lifetime.** Is 5 minutes right for a pending approval?
7. **Windows Hello inside the app's window.** Passkeys should work in the Electron window on Windows, but this needs
   trying on the real PC. If they do not, "Approve with passkey" opens the hub page in the normal browser instead.
8. **The tray icon without Electron.** A plain Node worker cannot draw a tray icon by itself. It needs a small
   helper (a tiny native tray program, or a minimal Electron shell for the tray only); which one is chosen when step 5
   is built.
9. **Hub sign-in.** The hub's own sign-in is a password today. Passkeys could replace it later; separate from this plan.

## Rough order of work

Each step is its own PR, with tests, and nothing is installed on the Holocron or the PC as part of it.

1. **Worker settings model.** Folders with mode and deletes, pause, log, versioned `worker.json`; enforcement in the
   allowed-folders check (read-only, deletes, undo); migration of today's plain list.
2. **Settings over the wire.** Protocol version 3: the worker reports its settings, the hub sends change requests,
   the worker applies tightening and refuses widening. The hub page gets a settings section per machine.
3. **Widening with approval.** Pending requests, challenges, the Windows Hello / iPhone passkey flow on the hub page,
   approver registration, signature checks on the worker, the after-the-fact notification.
4. **The PC pop-up**, if open question 1 keeps it.
5. **Headless Windows worker and installer.** The Windows build of the worker with its tray icon, started at login;
   the installer asks for the hub address, code, name, first folders and first approver; "Pair with a hub…" in the
   tray.
6. **Thin Windows app (the tick box).** The Electron app's window loads the hub's page instead of its own pages,
   reading the worker's saved hub address, and the old database is retired as above.
7. **Later:** history import; passkey sign-in for the hub.
