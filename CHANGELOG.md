# Changelog

## 0.3.1 — 2026-11-26

- No functional change. Appends a version marker to the Starting Point setting's description, as the trivial visible change for the Phase 13 BRAT update round-trip check.

## 0.3.0 — 2026-11-26

- Added a **Settings tab** that replaces the three hardcoded constants (dashboard note path, archive note path, archive year) with validated, suggester-backed path fields. `archiveBaseYear` is now derived from Starting Point rather than typed in.
- An empty note set as the dashboard or archive note is **filled in automatically** with its fences; a note with existing content is only ever appended to through an explicit confirm modal, and a note already carrying its fences is left alone.
- Path changes **move, never delete**: editing a path field offers to move the current note to the new location, create a blank note there, or use an existing note already at that location. Drag-and-drop renames of either configured note are followed automatically.
- Added **Backup and restore**: a manual backup button plus a restore list, both scoped to the plugin's own folder and never synced as vault notes.
- Added **Starting Point**, an explicit setup/reset flow that anchors This Week and Next Week to a chosen date, derives the archive year, and — for a past date — offers to remove now-future archive sections as a separate, named confirm.
- Added **three selectable week layouts** — Monday-Friday (unchanged default), Sunday-Saturday, and Monday-Sunday — with the board's row grid, labels, and archive headings all deriving from the chosen layout. `week.monday` stays the only stored anchor in every layout; nothing is migrated.
- Added an **opt-in legacy archive importer** (`Dry-run legacy archive import` / `Import legacy archive (writes)`) that converts recognizable old-format week entries into the plugin's structure and leaves everything else untouched.
- Added a **drag-to-resize Task Menu**, with its size persisted across sessions.
- Fixed two write-safety bugs from the 0.2.x line: a loose path check that let a folder slip past validation, and a Roll Week race where two overlapping rolls could each discard the other's archive entry.
- `schemaVersion` bumped to 5 (`settings`, `newNoteFolder`, `taskMenuWidth`, `taskMenuHeight` keys added to `data.json`; an older file migrates automatically through the existing default-merge).
- The plugin now lives in its own repository and installs via [BRAT](https://github.com/TfTHacker/obsidian42-brat) instead of being copied by hand into a single vault. See `README.md` for setup.

## 0.2.0 — 2026-11-25

- Added the `work-heatmap` fence: an Anki-style tag-completion heatmap with Week/Month/Year grids, Lime/Ice color ramps, live updates on checkbox toggle, a Tag Menu filter, hover tag breakdowns, click-through to the archived week, streak stats, and a 24-hour completion line graph.
- Fixed item-id reuse across plugin reloads so completion history can't be mis-attributed to the wrong task.
- `schemaVersion` bumped to 2 (`completions`, `retiredTags`, `heatmap` keys added to `data.json`; a v1 file migrates automatically).
- See `archive/PLAN-heatmap.md` for the full phase-by-phase build log and deviations, or `archive/PLAN-COMPLETE-SUMMARY.md` for a condensed index over the whole plugin.

## 0.1.0 — initial build

- Weekday task board (3-over-2 grid) with Roll Week, Task Menu, drag-and-drop, tags, and real checkboxes in both Live Preview and Reading mode.
- Sunday-start month calendar with click-to-add/edit events.
- Archive navigator (month chips + week rows) over the rolled-week history note.
- See `archive/PLAN.md` for the full phase-by-phase build log and deviations.
