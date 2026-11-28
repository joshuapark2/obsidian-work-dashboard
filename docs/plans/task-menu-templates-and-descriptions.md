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

**Phase 4 — Addition: undo gained a redo partner.** The plan specified Control+Z only. `UndoStack` shipped as a cursor-based stack with `canRedo`/`redo` and a `UNDO_STACK_MAX_ENTRIES` cap, and `TaskMenuModal` registers `['Mod', 'Shift'], 'z'` alongside `['Mod'], 'z'` (commit `3af45a8`, rerouted through `Scope` in `acb7d18`). Observed in the shipped source. Decision: kept. A stack that can walk backwards costs nothing extra to walk forwards, and the cursor model was the simplest correct way to drop redo history on a new push. Later phases that push an undo entry get redo for free and must supply both `undo()` and `redo()` on the entry.

**Phase 6 — Addition: a delete button on the Task Menu row's description.** Not in the plan, which described only a description field on the row. Commit `e0331b9` adds a `work-tm-desc-delete-btn` so a description can be cleared without selecting its text and deleting it by hand. Decision: kept; it is the only way to get an item back to "no description" and so back to emitting no `> ` continuation line at all. Note the layout consequence recorded in the Phase 6 bullet above — the delete button is why that row needs `display: flex` rather than `block`.

**Phase 8 / Phase 9 — layout defects found in owner testing after both phases were committed.** Not deviations: both phases shipped as written, and Phase 7 was owner-validated with no findings at all. Owner-confirmed fixed Nov 28, 2026.

- **The week section header sat flush against the Week note row below it.** `.work-tm-week-header` zeroes its `h3`'s own margin (so the `[Save as Template] [Template Menu]` pair centers against the heading) but replaced nothing, leaving the buttons touching the note input. Now `margin-bottom: 0.6em`, the same gap `.work-tm-field-row` already uses between every other stacked row in the modal.
- **The Template Menu's search box shrank as the library grew.** `.work-tplm-layout` sized itself to its content and `.work-tplm-left` is a flex column, so a growing list stretched the modal and squeezed the search box and sort row — neither carried `flex-shrink: 0`. The layout now has a fixed `height: 65vh`, the search box and sort row are pinned, and `.work-tplm-list` is the one box that flexes and scrolls, so the geometry is identical at one template and at fifty. Max width also went 1100px → 1400px, matching `.work-tm-modal`, because the preview is now a full board.
- **The search box rendered several times taller than the sort select beside it.** Follow-up to the entry above: pinning it with `flex-shrink: 0` stopped it being squeezed but left `.work-tm-text-input`'s own `flex: 1` free to *grow* it against the fixed column height. Now `flex: 0 0 auto`, so it sits at its content height and the two controls match. Width unchanged.
- **The preview laid every day out in one left-to-right strip while the live board grouped them 3/3/1.** A template never previewed as the week it would apply. `renderWeekBoard`'s row-class closure is now the top-level `weekBoardRowClassForCount`, and `renderTemplatePreview` builds the same `work-week-board` / `work-week-board-row-*` containers and `.work-day-card` cards through it. **The grouping rule now has exactly one definition** — a later phase changing board grouping changes the preview with it. The preview's own `work-tplm-preview-day*` rules are gone; the only thing it still drops versus `renderDayCard` is the per-card date, which a template has no `monday` to derive.

**Phase 9 — Addition: a rename button on each Template Menu row.** Owner-requested after testing; the plan's Phase 9 listed only name, created date, and delete per row. A `work-tplm-rename-btn` (`✎`) now sits immediately left of that row's `✕`. Rather than add a second name prompt, `SaveTemplateModal` was generalized into `TemplateNameModal` — parameterized by title, confirm label, prefilled name, and an `excludeId` that keeps a rename from colliding with the template's own current name — so "is this name empty or already taken" has one definition that both Save as Template and rename go through. `renameTemplate` only writes `name`; every other reference to a template is by `id`, so nothing has to be propagated. Decision: kept, and Phase 10's Choose Template should reuse `TemplateNameModal` if it ever needs to name anything rather than hand-rolling a third prompt.

**Phase 10 — four details the plan left open, decided at implementation.** The phase shipped as written otherwise: the toggle, both Apply buttons through `ConfirmModal`'s `extraButtons`, the `todayIsoDateLocal` boundary, regenerated ids with `done: false`, one undo entry, and Roll Week's template-built Next Week are all exactly as specified.

- **Apply carries the template's week note across, and undo restores the old one.** The plan's date rule governs days and says nothing about `week.note`, which `saveWeekAsTemplate` does capture. Decided: an apply writes `week.note = template.note`, and the snapshot `restoreWeekSnapshot` reads carries `previousNote`. The alternative — leaving the note alone — would mean a template never fully reproduced the week it was saved from.
- **Completion events belonging to replaced items are cleared.** The plan's verify list only promised that a completion on a *preserved* day survives. For replaced days this is Phase 3's rule applied unchanged (a task that no longer exists should not light a heatmap day), through the same `removeCompletion` + one `notifyCompletionChange` shape `deleteChunkAt` already uses, and the undo entry pushes every cleared event back exactly as the delete-row entry does. **This is not an orphan sweep** — nothing scans history; only items this apply itself discarded are touched.
- **"Current Template" clears the default when clicked.** The plan called it a toggle but named only the write direction. Clicking it while a template is already current writes `settings.defaultTemplateId = null`, which is the only way back to "Roll Week starts Next Week blank" — a state the owner can legitimately want again. `lastChosenAt` is deliberately left behind, since it is the history stamp Phase 9's sort reads, not a mirror of which template is current. `deleteTemplate` also clears the key now, which Phase 9 deferred here because nothing wrote it until this phase.
- **The Roll Week confirm names the template its new Next Week will use.** One added line in `RollWeekConfirmModal`, since which template is default is now a choice made earlier in a different modal and the roll is otherwise silent about it.

**Phase 10 — verified by isolation harness, not yet by a live apply.** A harness loading the real `main.js` under a stubbed `obsidian` module and driving `applyTemplateToWeek` / `restoreWeekSnapshot` over a synthetic week passed 54 checks: days before today are byte-identical under *both* Replace options, Replace Excluding Today leaves today alone where Replace Including Today overwrites it, a past week is never touched at all, applied items carry fresh ids with `done: false` and their descriptions, completions on replaced days are cleared while those on preserved days survive, and one `restoreWeekSnapshot` restores every replaced day, the note, and every cleared completion with no duplicates — including after a redo. **Still owner-checkable only:** that Control+Z inside the Task Menu actually reaches the pushed entry, that cancelling by Esc or an outside click changes nothing, and that a real Roll Week builds Next Week from the chosen template.

**Phase 10 follow-up — Replace Entirely, and Next Week's dialog loses the two today options.** Owner-requested after Phase 10 was validated end to end. `applyTemplateToWeek`'s `includeToday` boolean became a `mode` of `'excludingToday'` / `'includingToday'` / `'entireWeek'`, and `confirmApply` now shapes its dialog per week: This Week gets all four buttons (Cancel / Replace Including Today / Replace Excluding Today / Replace Entirely, in that order, Replace Entirely in `ConfirmModal`'s confirm slot with `destructive: true`), while **Next Week gets only Cancel and Replace Entirely** — no day of next week is today, so both today-relative options were synonyms for replacing the whole week there. The design decision above was rewritten rather than left contradicted. Harness-verified: see the entry below.

**Phase 6 / Phase 11 follow-up — archive descriptions are indented continuation lines, not `> ` blockquotes.** Owner-reported after the live archive round trip: Obsidian renders a `\t+> ` line as a blockquote, accent bar down its left edge, which reads as a quotation rather than as part of the task. `serializeDayBlock` now pads each description line with the item's own tabs plus one space per character of the list marker in front of that item's text — two under a Main task's `- `, six under a subtask's `- [ ] ` — so the description starts exactly under the text it belongs to. Three consequences, all deliberate:

- **`DESCRIPTION_RE` is now `/^(\t+)( {2,})(.*)$/`, and `DESCRIPTION_LEGACY_RE` keeps the `> ` shape readable.** Every description already written into an archive note is in the old shape, so the importer accepts both, per line — a half-converted note round-trips correctly. The legacy shape is never written again.
- **The importer strips exactly the padding this item would have produced and keeps anything beyond it**, so a description line that itself begins with spaces survives instead of having them absorbed. A padding-only line (a blank line inside a description) that some external formatter trims to empty is also read as that description's blank line rather than throwing.
- **Follow-up, owner-confirmed against a real archive note: a Main task's description sits one tab in from its own item, a subtask's does not.** As first shipped, both kept their item's tabs, which put a Main task's description two spaces off its bullet. The owner, reading the live archive, asked for that one case to be a level deeper — a Main task's line is short, and its description reads better set in at the depth its subtasks occupy. A subtask's stays aligned under its own text, which was right the first time. Import is indifferent to the depth either way: `DESCRIPTION_RE` matches on the space padding and attaches to the preceding item, and never counts tabs.
- **Accepted edge case: a description line whose own text begins with `- [x]` can now be counted by the archive navigator's done/total.** `CHECKBOX_RE` is `/^\s*- \[([ xX])\]/`, and `\s*` admits the space padding where the old `> ` prefix blocked it. `ITEM_RE` is still unreachable, so such a line can never become a *task* — only the week's progress counter would read high. Left alone rather than tightening `CHECKBOX_RE` to tabs-only, which would silently stop counting any hand-written or legacy archive entry indented with spaces.

**Phase 10 / Phase 6 follow-ups — verified by isolation harness.** The real `main.js` loaded with a test-only export shim appended to a `/tmp` copy (the repo file untouched), 45 checks: the serializer emits no `> ` at all and pads to two spaces under a Main task and six under a subtask; no description line matches `ITEM_RE` or `CHECKBOX_RE`; a `serializeWeek` → `importWeekBlock` round trip preserves a `<br>` line break, a single-line description, a multi-line description with its own leading spaces, and a reattached tag, with nothing leaking onto a neighbouring item; legacy `> ` lines and a block mixing both shapes both import; a blank line inside a description survives even after its padding is trimmed away; and each of the three apply modes replaces exactly the days it should, leaves This Week alone when applied to Next Week, reaches a past week only under `'entireWeek'`, and is reversed in one `restoreWeekSnapshot`.

**Board follow-up — a multi-line task's bullet sits on its first line.** Owner-reported. `.work-item-row-inner` centers its children so the checkbox stays level with the text, which parked the `::before` bullet of a Shift+Enter task in the gap between its two lines. The bullet now takes `align-self: flex-start`; it is a text glyph in the row's own font, so that lands it on the first line with no guessed offset, and for a single-line row top and center are the same place. **The checkbox was deliberately not changed**: it is a fixed-height control rather than a text glyph, so `flex-start` would need exactly the magic `margin-top` the existing comment on that rule rejected. A multi-line *subtask* therefore still centers its checkbox — raise it if that reads badly.

**Cross-phase — `refreshWorkListViews` no longer round-trips `setViewState`; it redraws through a widget registry.** The plan's "Two modals, not one re-skinned modal" decision justified stacking the Template Menu by citing the `setViewState` teardown that `TaskMenuModal.onClose` used to pay. Commit `50472a0` replaced that: `registerWeekWidget` maintains a `weekWidgets` set and `refreshWorkListViews()` is now a synchronous `for (const widget of this.weekWidgets) widget.rerender()`. The round trip was discarding the reader's scroll position every time the Task Menu closed. **The decision to stack modals still stands** — it matches how all existing modals compose, and Phase 9 should not revisit it — but its original justification is void, so the decision text has been rewritten rather than left citing a mechanism that no longer exists. Consequence for Phase 7: editing a description from the board can repaint in place without losing scroll, which is strictly better than what the plan assumed. Three call sites still `await` this now-synchronous method (harmless; awaiting `undefined` resolves immediately) and are left alone rather than swept into an unrelated commit.

**Cross-phase — `refreshAllMarkdownViews` is scoped by rendered class and carries ephemeral state.** Commit `f603585`. It now filters leaves on `contentEl.querySelector('.work-dashboard')` instead of rebuilding every open markdown view, and passes `getEphemeralState()` through `setViewState`'s own `eState` argument so a settings commit keeps scroll and cursor. Path alone was the wrong filter, because a placeholder names the configured path and so every fence in the vault restates itself on a path edit. Unchanged in purpose: this is still the only thing that can re-evaluate which *branch* a fence takes, which a widget rerender cannot do.

**Cross-phase, rejected approach — refreshing Live Preview by nudging the editor cursor.** Commit `d553759` replaced the `setViewState` refresh with a synthetic cursor move intended to make Live Preview re-run the code block processor, refined in `3c044c7`, then **reverted** in `f18f382` ("revert the Live Preview refresh churn"). A related attempt to nudge the dashboard note's file cache first landed in `a96098c`. What the sequence actually surfaced was a different root cause: the board was rendering in a note that was not the configured dashboard note, so no refresh mechanism could ever have worked (see `9744233` and the fence-inert entry in `community-plugin-and-week-layouts.md`). Decision: the widget registry in `50472a0` is the supported mechanism. **Do not reach for a cursor nudge, a file-cache nudge, or any other synthetic editor event to force a re-render** — if a board looks stale, check `fenceIsOnRoleNote` first.

**Cross-phase — allowlist addition: `docs/plans/community-plugin-and-week-layouts.md`.** Commit `9744233` wrote a deviation entry into the *other* plan's log, and that file was not in this plan's `Shape of the change`. Recorded late rather than in the same commit, which the protocol asks for. The placement itself was right: the fence-inert change belongs to that plan's scope, not this one. The file is now on the allowlist below, scoped to deviation entries for work that belongs to that plan.

**Cross-phase — the two archive serializer paths are verified by isolation test, not yet by a live Roll Week.** Phase 4's `<br>` encoding and Phase 6's `> ` continuation lines had shipped with no evidence either had ever reached the archive note: as of Nov 28 there was no `<br>` and no `> ` line anywhere in the dev vault, and `data.json` held 47 items with zero descriptions and zero multi-line text. A harness loading the real `main.js` under a stubbed `obsidian` module and round-tripping `serializeWeek` → `importWeekBlock` over a week containing a multi-line task, a single-line description, a multi-line description, and a Main bullet with a description passed all 28 checks: text with newlines survives the `<br>` encode/decode, descriptions reattach to the right item, `> ` lines match neither `ITEM_RE` nor `CHECKBOX_RE`, no raw newline escapes the encoder, and the archive navigator's checkbox count stays at 3 rather than being inflated by continuation lines. **Still unknown and owner-checkable only:** how Obsidian *renders* a `> ` line that sits at the same tab depth as its list item, and whether a real Roll Week writes what the harness predicts.

## Shape of the change

A living allowlist. Touching a file not listed here is itself a deviation: stop, name the file and why, and wait. An approved addition is appended to this section in the same commit as the code that touches it.

**Plugin repo (`obsidian-work-dashboard`):**

- `main.js` — all code. One file; Obsidian's loader does not resolve `require('./lib/...')` between plugin files, proven in the archived build.
- `styles.css` — Template Menu two-column layout, Task Details modal, description affordance, confirm-modal shared classes.
- `manifest.json`, `versions.json` — version bump to `0.4.0`.
- `CHANGELOG.md`, `README.md` — new features documented.
- `docs/plans/task-menu-templates-and-descriptions.md` — this plan.
- `docs/plans/community-plugin-and-week-layouts.md` — **deviation entries only**, and only for work that belongs to that plan's scope rather than this one. Added to the allowlist after the fact; see the cross-phase deviation entry above. No other section of that file may be edited from this plan.

**Work vault repo (`JP-Work-Vault`), data only:** `.obsidian/plugins/work-dashboard/data.json` gains `templates`, `settings.defaultTaskType`, `settings.defaultTemplateId`, and per-item `description`. Committed on its own as `chore(data): snapshot work dashboard data`, never inside a phase commit.

**Art Vault and Work Vault:** **read-only until Phase 11.** The Art Vault's current `main.js` is *read* at Phase 0 to seed the repo baseline, and nothing is written back. Both vaults receive the change through a normal BRAT update once Phase 11 releases `0.4.0`. Neither is a place any earlier phase may write a build.

## Feasibility evidence

Scoped to facts that would change the plan if false.

> **Read this section as a dated record, not as navigation.** Every line number below was observed on Nov 28, 2026 against the 6,500-line `main.js` that existed *before* any phase landed, and several of the facts are deliberately no longer true — Phase 3 fixed the leaked completion event, Phase 1 added the shared confirm, Phase 2 fixed the fold level. `main.js` is 7,383 lines as of Phase 6. For current locations use the **Symbol map** below, which is the only place in this plan that carries live line numbers.

- **Today is already tracked, with no new mechanism and no Obsidian setting.** `todayIsoDateLocal()` exists at `main.js:617` and `renderDayCard` already compares against it to draw the today-ring at `main.js:1151`. Observed. This fully answers the "how do we know the user's current day without a DOM freeze" concern: it is one `Date` construction, already on the render path. No file-creation-date feature, no `vault.on` listener, no toggle.
- **The task text is already a separate DOM element from the checkbox.** `renderDayItems` builds `input.work-item-checkbox` at `main.js:1105` and `span.work-item-text` at `main.js:1123` as siblings. Observed. Click-to-open-details therefore carries no structural misclick risk against the checkbox.
- **There is no shared confirm component and no undo stack anywhere.** Observed: 16 separate `Modal` subclasses, each hand-rolling its own Cancel/Confirm row; `rg "ctrlKey|metaKey"` returns nothing. Deleting a tag (`main.js:1547`) and deleting a task row (`main.js:1692`) run immediately with no confirmation at all. The owner's modularity concern is valid and unaddressed.
- **Deleting a task leaks its completion event.** Unchecking calls `removeCompletion` (`main.js:1116`); the Task Menu delete button splices the item at `main.js:1693-1698` and calls neither `removeCompletion` nor `notifyCompletionChange`. Observed. This is the root cause of the reported heatmap bug.
- **The reported Close Dropdown level bug is in the Art Vault build only.** `archiveHeadingFoldInfo` skips `match[1].length < 2`, so it emits a fold for every heading at level 2 or deeper, collapsing `## November` along with its weeks. `clickOpenHeadingFolds` likewise selects `h2` and `.HyperMD-header-2`. Observed in the diff.
- **New top-level and new settings keys both migrate themselves.** `onload` does `Object.assign(buildDefaultData(), loaded)` at `main.js:3849` for top-level keys and re-merges `buildDefaultData().settings` under the loaded settings at `main.js:3863`. Observed. `templates` and the two new settings keys need no bespoke migration function, only a `SCHEMA_VERSION` bump to 6.
- **A description line can round-trip through the archive serializer.** `ITEM_RE` (`main.js:436`) requires `- ` after the tabs, and `CHECKBOX_RE` (`main.js:2023`) requires `- [x]`, so a `\t+> text` continuation line matches neither — it cannot be mistaken for a task or counted in the archive navigator's done/total. Observed by reading both patterns.

## Symbol map

Current as of the post-Phase-11 follow-ups (`main.js`, 8,290 lines). Re-derive with `rg -n` before trusting any of these — they shift with every change, and this section is the only one in the plan that is meant to be kept current.

| Symbol | Line | Needed by |
|---|---|---|
| `normalizeTagName` | 392 | |
| `serializeDayBlock` (writes padded description lines) | 439 | archive description format |
| `ITEM_RE` | 499 | archive round-trip safety |
| `DESCRIPTION_RE` (padded) / `DESCRIPTION_LEGACY_RE` (`> `) | 505 / 509 | both shapes are read; only the first is written |
| `importWeekBlock` | 526 | archive round-trip safety |
| `stripItemsForTemplate` / `buildTemplateDaysFromWeek` | 688 / 697 | week → template |
| `instantiateTemplateItems` / `weekFromTemplate` | 713 / 729 | template → week, ids and `done: false` regenerated here |
| `SCHEMA_VERSION` (= 7) | 768 | |
| `buildDefaultData` (seeds `templates: []`, `settings.defaultTemplateId: null`) | 771 | |
| `todayIsoDateLocal` | 835 | the apply boundary |
| `MARKDOWN_HINT_RE` (carries `<br`) | 1282 | |
| `renderItemText` | 1290 | |
| `renderDayItems` (opens `TaskDetailsModal` from `work-item-text`, renders the `work-item-desc-glyph`) | 1313 | |
| `renderDayCard` / `is-today` | 1395 | |
| `weekBoardRowClassForCount` | 1427 | the one definition of board day grouping, live board and template preview alike |
| `ConfirmModal` | 1537 | the apply dialog's four buttons |
| `UndoStack` | 1603 | the apply-template undo entry |
| `TaskDetailsModal` | 1648 | |
| `CreateTagModal` / `AddTaskModal` | 1721 / 1790 | |
| `TemplateNameModal` (save *and* rename) | 1897 | |
| `TaskMenuModal` | 1954 | |
| `renderWeekSection` (header carries `[Save as Template] [Template Menu]`) | 2156 | |
| `buildTaskRow` | 2309 | |
| `formatTemplateDate` | 2652 | |
| `TemplateMenuModal` (`confirmApply` / `runApply` shape the apply dialog) | 2669 | |
| `CHECKBOX_RE` | 3321 | archive navigator done/total — see the padded-description edge case |
| `recordCompletion` / `removeCompletion` | 5609 / 5616 | |
| `notifyCompletionChange` | 5664 | |
| `deleteTag` | 5771 | |
| `saveWeekAsTemplate` / `renameTemplate` / `deleteTemplate` | 5797 / 5812 / 5820 | |
| `chooseTemplate` / `clearDefaultTemplate` / `defaultTemplate` | 5836 | the `settings.defaultTemplateId` trio |
| `applyTemplateToWeek` (three `mode`s) / `restoreWeekSnapshot` | 5875 / 5924 | |
| `registerWeekWidget` | 6116 | |
| `refreshWorkListViews` (in-place, synchronous) | 6290 | |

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

**Apply is date-based, plus one explicitly-labeled override.** Replace Excluding Today overwrites tomorrow onward; Replace Including Today overwrites today onward; **Replace Entirely** overwrites every day of the week it is applied to, past days included. The two date-based options still never touch a day before today, and no option ever reaches a week it was not applied to. No hidden behavior: the override is a separate, named button, never a default.

> Superseded reasoning, kept so the change is legible: this decision originally read "Days before today are never touched, regardless of what is checked. One rule, no hidden behavior," and Phase 10 shipped exactly that. Replace Entirely was added on owner request after Phase 10 was validated; the "no hidden behavior" half of the rule is what carried over, as a third labeled button rather than a modifier on the existing two. See the Phase 10 follow-up deviation entry.

**Tag names normalize by uppercasing the first letter of each word and leaving the rest of each word as typed.** `leetcode` becomes `Leetcode`; `LeetCode` stays `LeetCode`. Normalization applies on create and restore only; existing names are not rewritten.

**Shift+Enter inserts a line break inside the task's own text. It never creates a second item.** `8:00pm Discipleship (Screwtape Ch. 10 and 11)` stays one record — one id, one checkbox, one tag, one heatmap event — whose `text` becomes `"8:00pm Discipleship\n(Screwtape Ch. 10 and 11)"` and which draws on two lines. Three consequences follow, and all three are Phase 4's work: the Task Menu row editor becomes an auto-growing `<textarea>` with plain Enter suppressed and Shift+Enter inserting the break, since the current `<input type="text">` (`main.js:1640`) cannot hold a newline at all; `.work-item-text` gains `white-space: pre-wrap` so the board stops collapsing the newline into a space on `renderItemText`'s `setText` fast path (`main.js:1072`), with the `MarkdownRenderer` branch emitting a hard break instead; and `serializeDayBlock` writes the break as an inline `<br>` so each item stays one physical archive line.

**A task's internal line break reaches the archive as `<br>`, on one physical line.** A raw `\n` would emit an archive line with no tabs and no `- `, breaking the list nesting and making `importWeekBlock` throw on `ITEM_RE`. `<br>` keeps `ITEM_RE` matching unchanged so the importer still round-trips, and HTML is already the established idiom on these lines — `serializeDayBlock` emits `<mark style=...>` for every day marker (`main.js:410`). `MARKDOWN_HINT_RE` (`main.js:1059`) gains `<br` so a re-imported multi-line item takes the `MarkdownRenderer` path rather than displaying the tag literally.

**Shift+Enter and task descriptions stay separate features.** The split line is part of the title and is always visible on the board; a description is a distinct field, hidden behind the Task Details view and carried separately into the archive. Do not collapse one into the other.

**Task Details edits the description only.** Title and tag are shown read-only with a pointer to the Task Menu, so the detail view solves the append case without taking over Task Menu's job of owning structure.

**Control+Z covers structural operations only** — delete row, add task, drag-reorder, indent/outdent, delete tag, apply template — and never intercepts Control+Z inside a focused text field, where the browser's native undo already works. A Shift+Enter line break is deliberately **not** on that list: it is an edit to one field's text, which the textarea's own native undo already reverses.

**Two modals, not one re-skinned modal.** Template Menu opens stacked on top of the Task Menu. Reusing the Task Menu's own container would mean emptying and rebuilding `contentEl` on every trip to the template list and back — both week sections, every day list, and every row's tag dropdown — where stacking leaves all of it mounted and untouched. It also matches how all 16 existing modals already compose, and keeps `TaskMenuModal.onClose`'s `flushSave()` + `refreshWorkListViews()` firing exactly once, when the Task Menu itself closes, rather than once per visit to the template list.

> Superseded reasoning, kept so the change is legible: this decision originally cited a `setViewState` round-trip inside `refreshWorkListViews` as the teardown cost being avoided. Commit `50472a0` replaced that round-trip with an in-place widget rerender, so that specific cost no longer exists. The decision is unchanged; only its justification was rewritten. See the cross-phase deviation entry above.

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

**Phase 7 — Task Details view.** Add `TaskDetailsModal`: title and tag read-only with a line pointing at the Task Menu for structural edits, description editable and saved on close. Open it from a click on `work-item-text` (line 1228), which is already a sibling of `work-item-checkbox` (line 1210), so the checkbox is untouched. Mark rows that carry a description with a persistent glyph built in `renderDayItems` (line 1188), and give the text span a pointer cursor so the affordance is not hidden. Repaint through `refreshWorkListViews()` (line 5392), which is now an in-place widget rerender and will not cost the reader their scroll position. Commit `feat: open task details from the board`.

**Verify:** clicking the text opens details without toggling the checkbox; editing the description there shows up on the board and in the Task Menu row without a reload; a row with no description shows no glyph; the modal is read-only for title and tag.

**Stop and ask if:** the click target has to move off `work-item-text` to avoid interfering with `MarkdownRenderer` output, since that would reopen the misclick question the plan already settled.

**Phase 8 — Template data layer and Save as Template.** Add `data.templates` (`{ id, name, createdAt, lastChosenAt, note, days }`, items stored **without** `id` and **without** `done` per the measured-analysis mitigation) and `settings.defaultTemplateId`. `lastChosenAt` starts `null` and is written by Phase 10's Choose Template; it exists here because Phase 9's "recently chosen" sort has nothing else to order on, and discovering that mid-Phase-9 would mean a schema change inside a UI phase. Bump `SCHEMA_VERSION` (line 655) to 7 and extend `buildDefaultData` (line 658); both migrate themselves through the existing `onload` merges, so add no migration function. Put a right-aligned `[Save as Template] [Template Menu]` pair on **each** week section header in `renderWeekSection` (line 1858) — owner-confirmed placement, see the resolved open item below. Save as Template prompts for a name and refuses an empty or duplicate one. Commit `feat: save a week as a reusable template`.

**Verify:** saving This Week and Next Week produces two distinct templates; reopening the Task Menu still shows them; `data.json` carries no `id` or `done` inside a stored template.

**Stop and ask if:** a template needs to store anything beyond the five listed keys, which would mean the shape was wrong rather than incomplete.

**Phase 9 — Template Menu modal.** `TemplateMenuModal`, opened stacked on top of the Task Menu (see the Two modals decision). Left column: a search box, a sort selector offering alphabetical / date created / recently chosen, and one row per template showing its name, created date, and a delete button guarded by `ConfirmModal` (line 1382) with `destructive: true`. Right column: a full read-only preview of the selected template. Filter and sort in memory against `data.templates` and rebuild only the left list on a keystroke — never the preview. **Any hotkey this modal registers must go through the modal's own `Scope`, not a DOM listener** (see the Phase 4 deviation). Commit `feat: add the template menu with search and preview`.

**Verify:** typing in the search box narrows the list with no visible lag and leaves the preview alone; all three sort orders reorder correctly; deleting asks first and cancelling by button, Esc, or an outside click leaves the template in place; closing the Template Menu returns to a Task Menu that never re-rendered.

**Stop and ask if:** the preview needs to be editable, or the left list needs anything Phase 8's template shape does not already carry. Sorting by "recently chosen" reads `lastChosenAt`, which is `null` for every template until Phase 10 writes it — sort those last rather than hiding them.

**Phase 10 — Choose Template, default, and Apply.** Choose Template / Current Template toggle writing `settings.defaultTemplateId` and stamping `lastChosenAt`. Apply to This Week and Apply to Next Week, both routed through `ConfirmModal`'s `extraButtons` (line 1382) for the three-way Cancel / Replace Including Today / Replace Excluding Today choice — the component already supports this shape, so do not hand-roll a new modal. The boundary comes from `todayIsoDateLocal()` (line 710), matching how `renderDayCard` already decides the today-ring (line 1257). Applying regenerates item ids and sets `done: false`, and pushes one `UndoStack` entry (line 1448) carrying both `undo()` and `redo()`. Roll Week's new Next Week uses the default template instead of `blankWeekSkeleton`. Commit `feat: apply templates to this and next week`.

**Verify:** days before today are byte-identical after an apply under both Replace options; Replace Excluding Today leaves today alone and Replace Including Today overwrites it; cancelling by button, Esc, or an outside click changes nothing; Control+Z reverses a whole apply in one step; a completion event recorded on a preserved day survives.

**Stop and ask if:** applying would overwrite a day whose tasks carry completion events — the plan's date rule says that cannot happen for past days, so hitting that case means the boundary logic is wrong.

**Phase 11 — Docs, release, final verification.** README and CHANGELOG, bump to `0.4.0`, tag and release with an explicit go-ahead, apply to both real vaults, and record which verifications are owner-confirmed versus unknown. Commit `docs: document templates and descriptions for 0.4.0`.

## Session chunking

Three to four phases per session. Each session starts by reading the plan file and re-verifying the repo state its first phase depends on, and ends by stating what is complete, what is uncommitted, and what comes next.

- Session A: Phases 0-3 — reconcile, shared primitives, both bug fixes *(complete)*
- Session B: Phases 4-6 — keyboard, tag identity, descriptions *(complete, with eleven unplanned follow-up commits; all are recorded in the Deviations section above, and the two that constrain later work are the `Scope`-not-DOM-listener rule for modal hotkeys and the in-place widget rerender replacing `setViewState`)*
- Session B.1: reconciliation — line references refreshed into the Symbol map, the Two modals justification rewritten, six deviation entries backfilled, the cross-plan file added to the allowlist, the Save as Template placement settled, and the two archive serializer paths covered by an isolation harness *(complete)*
- Session C: Phases 7-9 — detail view, template data, template menu *(complete; three phase commits, `6d7e814` / `ac59686` / `f3e28b9`, no deviations, plus three owner-reported layout fixes and the rename addition recorded above)*
- Session D: Phases 10-11 — apply and release *(code and docs complete; the release itself is the one step still open — see "Release status" below)*

**Starting Session D cold.** Read this file first, then confirm three things before touching code: the repo's working tree is clean; the Symbol map's line numbers still resolve (`rg -n 'TemplateMenuModal|refreshWorkListViews|class ConfirmModal|class UndoStack' main.js`); and the two outstanding owner verifications below are either done or knowingly deferred. Nothing else from Sessions A, B, or C is needed.

**Session C notes for Phase 10.** No deviations; all three phases shipped as written. Two things worth knowing before Phase 10 starts: `TaskDetailsModal` (Phase 7) saves `item.description` in `onClose`, which fires on every close path including a stray Esc — Phase 10's `ConfirmModal`-based apply flow should rely on the same `onClose`-always-runs guarantee rather than re-deriving it. `saveWeekAsTemplate` (Phase 8) stores `createdAt` and leaves `lastChosenAt` as epoch-ms (`Date.now()`), matching `recordCompletion`'s own timestamp convention — Phase 10's Choose Template should write `lastChosenAt` the same way, not an ISO date string, so Phase 9's "recently chosen" sort keeps comparing numbers.

## Resolved open items

- **Save as Template placement — settled Nov 28, 2026.** A right-aligned `[Save as Template] [Template Menu]` pair on **each** week section header in `renderWeekSection` (line 1858). Each Save as Template saves the week it sits on, which removes any "which week am I saving" ambiguity. Owner-confirmed; do not re-decide at Phase 8.

## Release status

Phase 11's docs are done and the version is bumped — `manifest.json` and `versions.json` both read `0.4.0`, with README sections for descriptions, Task Details, the keyboard behavior, tag identity, and the template library, plus a `0.4.0` CHANGELOG entry. **Three things the phase names are deliberately still open, because each needs an explicit go-ahead the plan requires and none is reversible by itself:**

1. ~~**`git push`.**~~ Done Nov 28, 2026 on explicit go-ahead: `main` pushed to `origin/main` through `317950c`. No tag was pushed.
2. **Tag and GitHub release `0.4.0`.** Phase 11 says "tag and release with an explicit go-ahead." Owner decision Nov 28, 2026: **held** until Phase 10's live behavior is owner-tested in `JP-Plugin-Dev-Vault`. Until then `0.3.1` remains the latest release, which is what both real vaults' BRAT will keep seeing.
3. **Applying the build to `JP-Work-Vault` and `JP-Art-Vault`.** Per the BRAT design decision, both real vaults are `"version": "latest"`, so they must receive `0.4.0` through a normal BRAT update *after* the release exists — not by hand-copying a build that an update check could then overwrite.

A fourth, separate item: `JP-Work-Vault`'s `data.json` gains `templates`, the two new settings keys, and per-item `description` the first time `0.4.0` runs there. The plan's Shape of the change puts that on its own commit in the vault repo (`chore(data): snapshot work dashboard data`), never inside a phase commit here.

**Owner-confirmed as of Nov 28, 2026:** Phase 7 in full; Phases 8 and 9's core features, with three layout defects and one addition reported and fixed afterwards (all recorded in Deviations). **Verified by isolation harness only:** Phase 10's apply/undo (54 checks) and Phases 4/6's archive serializer paths (28 checks). **Not yet verified by anyone:** Phase 10's live behavior — Control+Z reversing an apply from inside the Task Menu, Esc/outside-click leaving a week untouched, and a real Roll Week building Next Week from the chosen template — plus the two carried-forward checks below.

## Outstanding owner verification

Carried forward because no later phase can close these without a human looking at Obsidian.

1. ~~**Phase 4 / Phase 6 archive round trip, live.**~~ **Closed Nov 28, 2026.** A real Roll Week wrote both a `<br>` line break and a description continuation line into the archive note, and the owner confirmed the `<br>` renders correctly and the Main task's description reads right.
2. ~~**How Obsidian renders a `> ` continuation line.**~~ **Closed Nov 28, 2026, and it read badly** — Obsidian renders it as a blockquote with an accent bar down the left edge. That is exactly the "serializer-format question, not a data-integrity one" this item anticipated, and it is answered by the Phase 6 / Phase 11 follow-up deviation entry above: `> ` is gone, replaced by padding that aligns each description line under its item's text.
3. ~~**How a real Roll Week writes the new padded form.**~~ **Closed Nov 28, 2026.** A real Roll Week wrote both a Main-task and a subtask description in the padded form, the owner read them in the archive note, and the one correction that came out of it — a Main task's description one tab further in — is the follow-up bullet recorded above. Nothing is carried forward from this plan.
