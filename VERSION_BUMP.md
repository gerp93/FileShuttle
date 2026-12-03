# Version bump

Auto Release (`.github/workflows/auto-release.yml`) always does at least a
patch bump on every push to `main` — it doesn't care what changed. So to
force a release with no real code change (e.g. to pick up an updated
KVG_Standards reusable workflow), edit this file instead of pushing an
empty commit. Add a one-line entry below with the date and why, so the
commit shows a real diff instead of nothing.

- 2026-08-19 — created this file
- 2026-08-19 — force a rebuild to pick up gerp93/KVG_Standards#11 (release-flet.yml
  now passes `--yes --no-rich-output` to `flet build`; the v0.0.1 release built
  before that fix landed and shipped with no platform binaries attached)
- 2026-12-03 � Windows workers update themselves to the hub's version (hub-info route + worker updater); the
  patch bump Auto Release does on merge is the release (no manual bump needed).
- 2026-12-03 — rebuild: release v0.0.56 was created twice by the release job (two release
  objects for one tag, Windows installer on the one the tag URL does not serve), so
  its notes, .deb and Holocron deploy never ran; nothing in the code changed.
