# Changelog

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
