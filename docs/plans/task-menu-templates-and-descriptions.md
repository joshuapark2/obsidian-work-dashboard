---
name: Work Dashboard templates and task menu
overview: "Twelve committed phases against the obsidian-work-dashboard repo: reconcile the uncommitted Art Vault build, add a shared confirm component and a Task Menu undo stack, fix the Close Dropdown fold level and the orphaned-completion heatmap bug, add task descriptions with a click-to-open detail view, and build a saveable rolling-week template library with a preview-driven Template Menu."
---

# Work Dashboard: task menu, descriptions, and the template library

Twelve phases, one commit each, against the plugin's own repo. Adds Control+Z and Shift+Enter to the Task Menu, a default-task-type setting, case-insensitive tag identity with restore, optional task descriptions with a click-to-open detail view, and a saveable week-template library with its own preview-driven menu. Two reported bugs are fixed on the way: the Close Dropdown fold level and completion events outliving the task that produced them.

Mode: **Known Shape.** Every file that changes is named below. There is no Discovery phase.

## Execution protocol

This plan is executed as a file, not from memory.

- **`docs/plans/task-menu-templates-and-descriptions.md` in the plugin repo is the single source of truth.** It is created in Phase 0 with this document's full content. The Cursor plan file is reduced to a pointer at that point so there are never two competing copies.
- **Re-read the plan file before starting each phase.** Open it and read the phase section; do not rely on recalled context from earlier in the conversation.
- **Do each phase exactly as written.** No re-planning, no scope changes, no opportunistic improvements.
- **Flag deviations, do not make them.** If reality contradicts the plan, stop, report expected versus observed with concrete evidence, propose options, and wait for a decision. Guessing is not allowed.
- **An approved deviation is written into the plan file in the same commit as the code that implements it**, with a `plan:` note in the commit body, so drift is reviewable as a diff.
- **Commit after every phase**, scoped to the files that phase touched, with conventional impersonal commit subjects. No personal name, no co-author trailer, no ticket keys.
- **The plugin repo never contains vault content.** No `data.json`, no backups, no note text, no vault folder names.
- **No `git push`** unless explicitly asked.
- **Stop points are hard stops.**

## Repo state at planning time

Observed Nov 28, 2026. Re-verify at Phase 0 and record any delta as a deviation rather than forcing these numbers to be true.

- Plugin repo is cloned at `JP-Plugin-Dev-Vault/.obsidian/plugins/work-dashboard`, branch `main`, **37 commits**, working tree **clean**, remote `origin` at `git@github.com:joshuapark2/obsidian-work-dashboard.git`, tags `0.3.0` and `0.3.1`. `HEAD` is `e8b7469 docs: record the 14.01 -> 14.03 legacy archive conversion`.
- Vault repo `JP-Work-Vault` is branch `main`, 67 commits, **4 uncommitted paths** (`data.json`, two notes, one untracked note). It gitignores the plugin's code; only `data.json` and `archive/*.md` are tracked there.
- `JP-Art-Vault` is **not** a git repo.
- **Three installs are out of sync.** `JP-Work-Vault`'s `main.js` is byte-identical to repo HEAD (md5 `41048577…`, 271,977 bytes). `JP-Art-Vault`'s is **not** (md5 `3f8f2104…`, 276,687 bytes): a 164-line diff, never committed, adding `isArchiveTitleHeading`, `archiveHeadingFoldInfo`, `clickOpenHeadingFolds` and a rewritten `closeAllArchiveDropdowns`. `styles.css` is identical across all three.

## Deviations

Entries are filed in phase order, so "what do I need to know before Phase N" is one lookup. Entries belonging to no single phase sit at the end. Nothing here is ever edited away or deleted; a superseded entry gets a follow-up entry instead.

**Phase 4 / Phase 6 — defects found in owner testing after both phases were committed.** Not deviations: both phases shipped as written. Recorded because the first one constrains every later phase. All owner-confirmed fixed, Nov 28, 2026.

- **Phase 4's Control+Z never fired.** A bubble-phase `keydown` listener on the modal element cannot see it — Obsidian dispatches global command hotkeys from a document-level capture-phase listener that calls `stopPropagation()` first, so editor undo swallowed it before the modal saw anything. Now `this.scope.register(['Mod'], 'z', ...)` and `(['Mod', 'Shift'], 'z', ...)` on the modal's own `Scope`, which outranks global hotkeys while the modal is open. **Any later phase adding a modal hotkey must use `Scope`, not a DOM listener.**
- **Phase 6's description row had two independent layout bugs.** The row's inner wrapper was named `work-tm-row-main`, which is also what `` `work-tm-row-${item.type}` `` produces on the `<li>` of a Main task, so the wrapper's `display: flex` also applied to the whole row and put the description beside the task line instead of under it — renamed to `work-tm-row-head`. Separately, `applyDescOpenState` set `display: block` inline, which overrode that row's own `display: flex` and block-stacked the textarea and its delete button; it now sets `flex`. **A new class under `work-tm-row-` must not collide with an `item.type` value.**
- **Also added in the same pass, outside this plan's scope:** board fences are now inert outside the note their role is configured to use (`fenceIsOnRoleNote`). Testing a board in any note other than `settings.dashboardNotePath` now shows a placeholder naming the configured note rather than a live board. See `community-plugin-and-week-layouts.md` for the full entry.

## Shape of the change

A living allowlist. Touching a file not listed here is itself a deviation: stop, name the file and why, and wait. An approved addition is appended to this section in the same commit as the code that touches it.

**Plugin repo (`obsidian-work-dashboard`):**

- `main.js` — all code. One file; Obsidian's loader does not resolve `require('./lib/...')` between plugin files, proven in the archived build.
- `styles.css` — Template Menu two-column layout, Task Details modal, description affordance, confirm-modal shared classes.
- `manifest.json`, `versions.json` — version bump to `0.4.0`.
- `CHANGELOG.md`, `README.md` — new features documented.
- `docs/plans/task-menu-templates-and-descriptions.md` — this plan.

**Work vault repo (`JP-Work-Vault`), data only:** `.obsidian/plugins/work-dashboard/data.json` gains `templates`, `settings.defaultTaskType`, `settings.defaultTemplateId`, and per-item `description`. Committed on its own as `chore(data): snapshot work dashboard data`, never inside a phase commit.

**Art Vault and Work Vault:** **read-only until Phase 11.** The Art Vault's current `main.js` is *read* at Phase 0 to seed the repo baseline, and nothing is written back. Both vaults receive the change through a normal BRAT update once Phase 11 releases `0.4.0`. Neither is a place any earlier phase may write a build.

## Feasibility evidence

Scoped to facts that would change the plan if false.

- **Today is already tracked, with no new mechanism and no Obsidian setting.** `todayIsoDateLocal()` exists at `main.js:617` and `renderDayCard` already compares against it to draw the today-ring at `main.js:1151`. Observed. This fully answers the "how do we know the user's current day without a DOM freeze" concern: it is one `Date` construction, already on the render path. No file-creation-date feature, no `vault.on` listener, no toggle.
- **The task text is already a separate DOM element from the checkbox.** `renderDayItems` builds `input.work-item-checkbox` at `main.js:1105` and `span.work-item-text` at `main.js:1123` as siblings. Observed. Click-to-open-details therefore carries no structural misclick risk against the checkbox.
- **There is no shared confirm component and no undo stack anywhere.** Observed: 16 separate `Modal` subclasses, each hand-rolling its own Cancel/Confirm row; `rg "ctrlKey|metaKey"` returns nothing. Deleting a tag (`main.js:1547`) and deleting a task row (`main.js:1692`) run immediately with no confirmation at all. The owner's modularity concern is valid and unaddressed.
- **Deleting a task leaks its completion event.** Unchecking calls `removeCompletion` (`main.js:1116`); the Task Menu delete button splices the item at `main.js:1693-1698` and calls neither `removeCompletion` nor `notifyCompletionChange`. Observed. This is the root cause of the reported heatmap bug.
- **The reported Close Dropdown level bug is in the Art Vault build only.** `archiveHeadingFoldInfo` skips `match[1].length < 2`, so it emits a fold for every heading at level 2 or deeper, collapsing `## November` along with its weeks. `clickOpenHeadingFolds` likewise selects `h2` and `.HyperMD-header-2`. Observed in the diff.
- **New top-level and new settings keys both migrate themselves.** `onload` does `Object.assign(buildDefaultData(), loaded)` at `main.js:3849` for top-level keys and re-merges `buildDefaultData().settings` under the loaded settings at `main.js:3863`. Observed. `templates` and the two new settings keys need no bespoke migration function, only a `SCHEMA_VERSION` bump to 6.
- **A description line can round-trip through the archive serializer.** `ITEM_RE` (`main.js:436`) requires `- ` after the tabs, and `CHECKBOX_RE` (`main.js:2023`) requires `- [x]`, so a `\t+> text` continuation line matches neither — it cannot be mistaken for a task or counted in the archive navigator's done/total. Observed by reading both patterns.

## Measured analysis — the DOM-freeze concern

Method: synthetic template library, each template a 7-day week of 8 items with text, type, indent, tag and description, matching the real shape in `data.json`. Node 0-based `hrtime`, `/tmp/tmpl-bench.js`.

- 10 templates: 76 KB JSON, 0.017 ms to filter across six keystrokes, 0.020 ms to build a preview.
- 50 templates: 384 KB, 0.029 ms search, 0.014 ms sort.
- 200 templates: 1.5 MB, 0.080 ms search, 0.047 ms sort.
- 1000 templates: 7.8 MB, 0.273 ms search, 0.093 ms sort.

**What the numbers justify.** Search-as-you-type and sorting are free even at 100x a realistic library; incremental indexes, debouncing and virtualization are all explicitly out of scope. The only cost that scales is `data.json` size, since the whole file is rewritten on every debounced save. Mitigations that follow from that, and nothing more: templates store items **without** `id` and **without** `done` (both are regenerated at apply time), and only the **selected** template is ever previewed, so the right column builds 56 rows regardless of library size.

## Architecture

```mermaid
flowchart TD
    ConfirmModal["ConfirmModal - shared title/body/Cancel/confirm-variants"]
    UndoStack["TaskMenuModal undo stack - structural ops only"]
    Settings["settings.defaultTaskType, settings.defaultTemplateId"]
    Templates["data.templates - id, name, createdAt, note, days"]

    TaskMenu["TaskMenuModal"]
    AddTask["AddTaskModal - adds Description field"]
    TagIdentity["normalizeTagName / findTagByName - create, duplicate, restore"]
    SaveTpl["Save as Template - per week section"]
    TplMenu["TemplateMenuModal - search, sort, preview, delete"]
    ApplyTpl["applyTemplateToWeek - date boundary from todayIsoDateLocal"]

    Board["renderDayItems - description glyph on work-item-text"]
    Details["TaskDetailsModal - title/tag read-only, description editable"]
    Completions["recordCompletion / removeCompletion / notifyCompletionChange"]
    Heatmap["work-heatmap widgets"]
    Serializer["serializeDayBlock + importWeekBlock - '> ' continuation line"]
    Fold["closeAllArchiveDropdowns - level 3 only"]

    ConfirmModal --> TaskMenu
    ConfirmModal --> TplMenu
    ConfirmModal --> ApplyTpl
    UndoStack --> TaskMenu
    Settings --> AddTask
    Settings --> ApplyTpl
    TaskMenu --> AddTask
    TaskMenu --> TagIdentity
    TaskMenu --> SaveTpl --> Templates
    TaskMenu --> TplMenu --> Templates
    TplMenu --> ApplyTpl
    TaskMenu -->|"delete row"| Completions --> Heatmap
    Board --> Details
    Details --> Serializer
    AddTask --> Serializer
```

## Design decisions settled in planning

Owner-confirmed. Do not re-decide these mid-execution.

**The Art Vault build is adopted, not rewritten.** Its multi-tab and Reading-mode work is sound; only the fold level is wrong. Phase 0 commits it verbatim so Phase 2's correction is a reviewable diff rather than a rewrite.

**All development happens in `JP-Plugin-Dev-Vault`. No phase before 11 writes a build into `JP-Work-Vault` or `JP-Art-Vault`.** BRAT is configured as `"version": "latest"` in both real vaults (observed in each vault's `obsidian42-brat/data.json`), so any unreleased build placed there can be overwritten by an update check against release `0.3.1`. Keeping the real vaults untouched makes that structurally impossible rather than merely unlikely. The accepted cost: the Close Dropdown fix and every other change in this plan reach the real vaults only when Phase 11 cuts a real `0.4.0` release, and until then the Art Vault keeps folding at level 2 and the work vault stays on `0.3.1`.

**Confirmation dialogs guard tag delete and template delete; Control+Z guards task-row delete.** A task row is the most frequent destructive action, and undo covers it from Phase 4 onward. Deleting a tag strips it off every task in both in-flight weeks and retires it, which undo does not reverse, so that one asks first.

**Deleting a task removes its completion events; deleting a tag does not.** These are different rules and they do not conflict. A task that no longer exists should not light a heatmap day, so the row-delete path gains `removeCompletion` + `notifyCompletionChange`. A tag's logged history survives deletion, which is what lets Phase 5's restore reconnect a re-created tag to it. **There is no retroactive orphan sweep, ever** — completions for weeks already archived by Roll Week are orphaned *by design*, and a sweep would destroy real history. The one pre-existing orphaned `t81` event in the Art Vault stays, and is the exact event that reconnects when "test" is re-created.

**Apply is purely date-based.** Replace Excluding Today overwrites tomorrow onward; Replace Including Today overwrites today onward. Days before today are never touched, regardless of what is checked. One rule, no hidden behavior.

**Tag names normalize by uppercasing the first letter of each word and leaving the rest of each word as typed.** `leetcode` becomes `Leetcode`; `LeetCode` stays `LeetCode`. Normalization applies on create and restore only; existing names are not rewritten.

**Shift+Enter inserts a line break inside the task's own text. It never creates a second item.** `8:00pm Discipleship (Screwtape Ch. 10 and 11)` stays one record — one id, one checkbox, one tag, one heatmap event — whose `text` becomes `"8:00pm Discipleship\n(Screwtape Ch. 10 and 11)"` and which draws on two lines. Three consequences follow, and all three are Phase 4's work: the Task Menu row editor becomes an auto-growing `<textarea>` with plain Enter suppressed and Shift+Enter inserting the break, since the current `<input type="text">` (`main.js:1640`) cannot hold a newline at all; `.work-item-text` gains `white-space: pre-wrap` so the board stops collapsing the newline into a space on `renderItemText`'s `setText` fast path (`main.js:1072`), with the `MarkdownRenderer` branch emitting a hard break instead; and `serializeDayBlock` writes the break as an inline `<br>` so each item stays one physical archive line.

**A task's internal line break reaches the archive as `<br>`, on one physical line.** A raw `\n` would emit an archive line with no tabs and no `- `, breaking the list nesting and making `importWeekBlock` throw on `ITEM_RE`. `<br>` keeps `ITEM_RE` matching unchanged so the importer still round-trips, and HTML is already the established idiom on these lines — `serializeDayBlock` emits `<mark style=...>` for every day marker (`main.js:410`). `MARKDOWN_HINT_RE` (`main.js:1059`) gains `<br` so a re-imported multi-line item takes the `MarkdownRenderer` path rather than displaying the tag literally.

**Shift+Enter and task descriptions stay separate features.** The split line is part of the title and is always visible on the board; a description is a distinct field, hidden behind the Task Details view and carried separately into the archive. Do not collapse one into the other.

**Task Details edits the description only.** Title and tag are shown read-only with a pointer to the Task Menu, so the detail view solves the append case without taking over Task Menu's job of owning structure.

**Control+Z covers structural operations only** — delete row, add task, drag-reorder, indent/outdent, delete tag, apply template — and never intercepts Control+Z inside a focused text field, where the browser's native undo already works. A Shift+Enter line break is deliberately **not** on that list: it is an edit to one field's text, which the textarea's own native undo already reverses.

**Two modals, not one re-skinned modal.** Template Menu opens stacked on top of the Task Menu. `TaskMenuModal.onClose` runs `flushSave()` plus a `setViewState` round-trip (`main.js:4581`), so reusing the Task Menu's own container would pay that teardown cost on every trip to the template list and back. Stacking avoids it entirely and matches how all 16 existing modals already compose.

## Phases

**Phase 0 — Adopt the Art Vault build into the repo, plan in repo.** Re-verify repo state; copy the Art Vault `main.js` into the repo as the baseline; verify `styles.css` is unchanged across all three installs; write this plan to `docs/plans/`. **Do not write into `JP-Work-Vault` or `JP-Art-Vault`** — see the BRAT decision above. Commit `fix: fold every archive heading level in close dropdown` for the adopted build, then `docs: add the task menu, descriptions, and templates plan` separately.

**Verify:** the repo's `main.js` is byte-identical to the Art Vault copy that was adopted; the two real vaults' plugin folders have mtimes unchanged from before the phase.

**Stop and ask if:** the repo's working tree is not clean at the start, or the Art Vault build has drifted again since Nov 28.

**Phase 1 — Shared confirm component and the undo stack.** Add `ConfirmModal` (title, body, optional extra action buttons, destructive variant, `onCancel` no-op on outside-click and Esc) and a small `UndoStack` helper. Retrofit **tag delete only** (`main.js:1547`) onto `ConfirmModal`; template delete joins it at Phase 9. **Task-row delete gets no confirmation** — Control+Z covers it from Phase 4, and it is the most frequent destructive action in the app. Do **not** retrofit the seven bespoke confirm modals — they carry phase-specific copy and their own verified behavior. Commit `refactor: add a shared confirm modal and undo stack`.

**Verify:** deleting a tag asks first, and cancelling it by button, by Esc, and by clicking outside all leave the tag in place. Deleting a task row still happens immediately with no dialog.

**Stop and ask if:** `ConfirmModal` cannot express one of the existing bespoke confirms without growing a special case, which would mean the shared shape is wrong.

**Phase 2 — Close Dropdown folds week headings only.** Restrict `archiveHeadingFoldInfo` to level 3 and drop `h2` / `.HyperMD-header-2` from `clickOpenHeadingFolds`. Commit `fix: close dropdown folds week headings only`.

**Phase 3 — Deleting a task clears its completion events.** Row delete calls `removeCompletion` for every `sub` item in the deleted chunk and `notifyCompletionChange` once. No retroactive sweep. Commit `fix: clear completion events when a task is deleted`.

**Phase 4 — Task Menu keyboard, multi-line task text, and the default task type.** Control+Z for structural operations. Convert the Task Menu row editor from `<input type="text">` to an auto-growing `<textarea>`, preserving the existing Tab / Shift+Tab indent handling (`main.js:1648`), suppressing plain Enter and inserting `\n` on Shift+Enter. Add `white-space: pre-wrap` to `.work-item-text`, a hard break on `renderItemText`'s `MarkdownRenderer` branch, `<br>` encoding in `serializeDayBlock` with matching decoding in `importWeekBlock`, and `<br` in `MARKDOWN_HINT_RE`. Add a `settings.defaultTaskType` dropdown defaulting to Main task. Commit `feat: add undo, multi-line task text, and a default task type`.

**Verify:** a two-line task shows both lines on the board in Reading and Live Preview, carries one checkbox, and records exactly one completion event when checked. Roll Week writes it as a single archive line containing `<br>`, and the dry-run importer reports that week as a clean round trip.

**Stop and ask if:** the textarea swap breaks drag-and-drop reordering, or Obsidian renders the `<br>` literally rather than as a line break in the archive note.

**Phase 5 — Tag identity: normalize, reject duplicates, restore.** `normalizeTagName` and a case-insensitive lookup across `tags` and `retiredTags`. Active match gives an error Notice; retired match restores the tag with its original id, reconnecting its heatmap history, and gives a restore Notice. Commit `feat: normalize tag names and restore retired tags`.

**Phase 6 — Task descriptions: data, inputs, serializer.** Optional `description` on items; a field in `AddTaskModal` and the Task Menu row; a `\t+> ` continuation line in `serializeDayBlock` with matching support in `importWeekBlock`. Schema bump to 6. Commit `feat: add optional task descriptions`.

**Phase 7 — Task Details view.** Click `work-item-text` to open a read-only title/tag plus an editable description; a persistent glyph marks rows that have one. Commit `feat: open task details from the board`.

**Phase 8 — Template data layer and Save as Template.** `data.templates`, `settings.defaultTemplateId`, and a Save as Template button on each week section header in the Task Menu. Commit `feat: save a week as a reusable template`.

**Phase 9 — Template Menu modal.** Two columns: search, sort by alphabetical / date created / recently chosen, named rows with created date and a confirm-guarded delete on the left; a full read-only preview on the right. Commit `feat: add the template menu with search and preview`.

**Phase 10 — Choose Template, default, and Apply.** Choose Template / Current Template toggle, Apply to This Week, Apply to Next Week, and the date-boundary confirm offering Cancel / Replace Including Today / Replace Excluding Today. Roll Week's new Next Week uses the default template. Commit `feat: apply templates to this and next week`.

**Phase 11 — Docs, release, final verification.** README and CHANGELOG, bump to `0.4.0`, tag and release with an explicit go-ahead, apply to both real vaults, and record which verifications are owner-confirmed versus unknown. Commit `docs: document templates and descriptions for 0.4.0`.

## Session chunking

Three to four phases per session. Each session starts by reading the plan file and re-verifying the repo state its first phase depends on, and ends by stating what is complete, what is uncommitted, and what comes next.

- Session A: Phases 0-3 — reconcile, shared primitives, both bug fixes
- Session B: Phases 4-6 — keyboard, tag identity, descriptions
- Session C: Phases 7-9 — detail view, template data, template menu
- Session D: Phases 10-11 — apply and release

## Open item for the owner, non-blocking

"Save as Template far right of This Week and Next Week" is planned as a right-aligned `[Save as Template] [Template Menu]` pair on **each** week section header in the Task Menu, since those are the only two places that text appears (`renderWeekSection`, `main.js:1557`). If a single shared pair at the top of the Task Menu was meant instead, say so at Phase 8 and it is a one-line placement change.
