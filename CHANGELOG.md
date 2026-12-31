# Changelog

## 0.5.2 — 2026-12-31

- **Shift+Enter adds a line in an event's title**, in Add Event and Edit Event. The line breaks show on the calendar, on hover, and in the "+N more" list.
- The **📝 on calendar events now lines up with the middle of the text**, and stays with the first line when a title wraps.

## 0.5.1 — 2026-12-31

- Calendar events that have a description are now **marked with 📝**, on the calendar and in the "+N more" list. Hovering anywhere on the event still shows the description.

## 0.5.0 — 2026-12-31

- Added **calendar event categories**, each with its own name and color, separate from task tags. A legend under the month names the ones in use. Create one while adding or editing an event, and delete it from the Task Menu. Existing events use the Default Category and look the same as before.
- **Hover over an event** to read its description, or over **📝** on the board to read a task's.
- Added **+ Add Task** beside every Main Task on the board. On a narrow card it shrinks to **+**.
- **Task Details can now edit the title and tag**, and delete the task after a confirmation.
- Added a **Today / 3-Days / Week** dropdown to the This Week board. Each device remembers its own choice.
- **Keyboard entry in the Task Menu**: Enter adds a task, Tab turns a Main Task into a Subtask, and Shift+Tab turns a Subtask into a Main Task.
- **Undo in the Task Menu now covers typing too**, in one history with task changes, and works while the cursor is in a field. On macOS, Control+Z works as well as Command+Z.
- **Highlightr works in task titles and descriptions**, in Task Details, Add Task, and the Task Menu.
- Added **Add Another Task** and **Add Another Event**, which save and clear the form for the next one.
- **Enter does more in forms**: it adds and keeps going in Add Task and Add Event, and saves and closes in Task Details and Edit Event. Add Task used to close on Enter. Shift+Enter adds a line in task titles and in any description.
- **Main Tasks no longer have tags**, since they can't be checked off. A tag already on one is no longer shown or archived.
- Changing the tag on a checked task now updates the heatmap right away.
- "No tag" is now "No Tag".
- `schemaVersion` bumped to 9 (a top-level `categories` list and an optional `categoryId` per event; an older file migrates automatically).

## 0.4.1 — 2026-12-31

- The **month calendar now fills the note**, lining up with the week boards, and its days grow taller along with it.
- On a task that wraps onto several lines, the **checkbox, description marker, and tag now line up with the first line** instead of floating in the middle, on the board and in the Template Menu preview.
- The Task Menu **keeps your scroll position** when you add a task, undo or redo, create or delete a tag, or apply a template, instead of jumping to the top.
- **Tasks can be added without a title**, and an untitled task on the board can be clicked to open Task Details like any other.
- Template Menu: **Choose Template** is now **Select as Default**. The default template shows **✓ Current Default**, with a separate **Clear Default** button to go back to a blank Next Week.
- Fixed **duplicate color swatches in Create Tag**, where a color already used by a tag was listed and highlighted twice.
- Label consistency: "Search Templates" and "Main Task".

## 0.4.0 — 2026-11-28

- Added a **week template library**: save either week as a reusable template, then search, sort, preview, rename, and delete templates in a new Template Menu. **Apply to This Week** offers Replace Including Today, Replace Excluding Today, or Replace Entirely; **Apply to Next Week** offers Replace Entirely, since none of next week has happened yet. Only Replace Entirely touches days already past, and any of them is reversible in one Control+Z. One template can be set as the default, and Roll Week then builds each new Next Week from it instead of a blank week.
- Added optional **task descriptions**, editable from the Task Menu row, from Add Task, or by clicking a task's text on the board to open the new **Task Details** view. Tasks carrying a description are marked on the board, and descriptions are written into the archive note on their own lines, indented to sit under the task they belong to.
- Added **undo and redo in the Task Menu** (Control+Z / Control+Shift+Z) covering structural changes — delete row, add task, drag-reorder, indent/outdent, and applying a template — while leaving text fields to their own native undo.
- Added **multi-line task text**: Shift+Enter inserts a line break inside one task instead of creating a second task, keeping one checkbox and one heatmap event per task. The break is stored in the archive as an inline `<br>`, so archived weeks still re-import cleanly.
- Added **tag identity rules**: names are capitalized consistently on creation, a duplicate name is refused rather than created twice, and re-creating a previously deleted tag restores it with its original id so its heatmap history reconnects.
- Added a **default task type** setting, so Add Task preselects Main task or Subtask to match how you work.
- Added a shared **confirm dialog** behind tag delete and template delete, cancellable by button, Esc, or clicking outside.
- Fixed **Close Dropdown** folding month headings along with week headings in the archive navigator; it now folds week headings only.
- Fixed **deleting a task leaving its completion events behind**, which kept lighting heatmap days for tasks that no longer existed. Deleting a row now clears its own events, and undoing that delete puts them back. Weeks already archived by Roll Week are untouched — that history is kept by design.
- Fixed the Task Menu **losing the reader's scroll position** every time it closed; week boards now redraw in place.
- Board fences are now **inert outside the note their role is configured to use**, showing a placeholder that names the configured note instead of a second live board.
- `schemaVersion` bumped to 7 (`templates` plus the `defaultTaskType` and `defaultTemplateId` settings keys, and an optional per-item `description`; an older file migrates automatically through the existing default-merge).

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
