# Work Dashboard 0.4.1: Task Menu, Template Menu and board polish

## Context

Daily use of the Work Dashboard plugin turned up a set of small defects: duplicate color swatches in Create Tag, a calendar narrower than the week boards, the Task Menu jumping to the top after every add, a blocked empty title, inconsistent labels, and checkboxes that float to the middle of multi-line tasks. Six phases (0-5) fix them, one commit each, and release 0.4.1.

Mode: **Known Shape**. Every file that changes is named below; there is no discovery phase.

## Decisions settled with the owner

| Topic | Decision |
|---|---|
| Template button | Not the default: **Select as Default**. Already the default: **✓ Current Default**, unclickable, styled as selected rather than greyed out |
| Clearing the default | A separate **Clear Default** button, shown only on the template that is the default |
| Multi-line tasks | Checkbox, 📝 and tag pill all align to the first line of text, on Main Tasks and Subtasks. Single-line tasks look the same as today |
| Calendar width | Widen the calendar only, to match the week boards. The heatmap keeps its 760px cap |
| Scroll position | Preserved on every Task Menu rebuild, not only on add |
| Shipping | Push to `main` and release 0.4.1, after the owner's live check |

Assumptions, easy to veto:
- "Main Task" is renamed in both places it appears: Add Task and the Default task type setting.
- The search placeholder becomes exactly `Search Templates`, with no ellipsis.
- Empty titles are allowed for tasks only. Calendar events, tags and templates still need a name.

## Execution protocol

This plan is executed as a file, not from memory.

- **PLAN.md in the repo is the single source of truth**, at `docs/plans/task-menu-polish-0.4.1.md`. It is created in Phase 0 and committed with the code. Any external planning artifact is reduced to a pointer at that point so there are never two competing copies.
- **Re-read PLAN.md before starting each phase.** Open the file and read the phase section; do not rely on recalled context from earlier in the conversation.
- **Do each phase exactly as written.** No re-planning, no scope changes, no opportunistic improvements.
- **Flag deviations, do not make them.** If reality contradicts the plan, stop, report what was expected versus what was observed with the concrete evidence, propose options, and wait for a decision. Guessing is not allowed.
- **An approved deviation is written into PLAN.md in the same commit as the code that implements it**, with the plan change visible in that commit's diff and a `plan:` note in the commit body. Plan drift is therefore always reviewable as a diff.
- **`Shape of the change` is an allowlist.** Touching a file not listed there is itself a deviation: stop, name the file and why it is needed, and wait. An approved addition is appended to that section in the same commit as the code that touches it.
- **Commit after every phase**, scoped to the files that phase touched, using conventional commit subjects. No personal name, no co-author trailer, and no ticket keys in commit messages.
- **Phase commits name their paths explicitly.** Unrelated edits sitting in the working tree are never swept in. Generated or runtime-state files are committed separately when they need a save point, not as part of a phase.
- **No `git push`** unless explicitly asked. Remote observed at Phase 0: `origin git@github.com:joshuapark2/obsidian-work-dashboard.git`.
- **Stop points are hard stops.** Each phase lists what to verify and what must trigger a question instead of a workaround.

Specific to this plan:

- The owner has approved the push and the `0.4.1` tag in Phase 5, after the live check, and only those.
- Per-phase loop: re-read the plan, edit the dev install, run `node --check`, copy the changed files to this repo, commit with named paths. The other two vault installs are updated only in Phase 5.
- This repo never contains vault content: no `data.json`, no backups, no note text.

## Repo state at planning time

- Repo folder: branch `main`, HEAD `71ab94a`, clean, tags `0.3.0`, `0.3.1`, `0.4.0`.
- `main.js` and `styles.css` are byte-identical in the repo folder and all three vaults (md5 `d769a591…` and `e5d339d2…`).
- The dev install is also a git clone, one commit behind at `9333b7a`, with `main.js` showing as modified. Its content already equals `71ab94a`. Leave its git state alone and never commit from it.

## Deviations

Append-only, filed in phase order.

**Phase 2 - Calendar day height scales with calendar width (owner-requested change).** The plan only removed the width cap and left `.work-calendar-cell` at `min-height: 5.5em`. The owner confirmed live that the edges line up but found each day squished: at 1200px wide a cell measured 170x96, against 107x96 under the old cap. The widget is now a size container and the cell uses `min-height: clamp(5.5em, 11.5cqw, 10em)`, measured at 170x146 at 1200px and unchanged at 760px and below. The width decision stands; later phases are unaffected.

**Phase 3 - Untitled tasks open Task Details from the week board (owner-requested change).** The plan accepted this as a known limitation. After testing, the owner asked for empty titles to be clickable like any other task. The click listener was already attached, but the empty text box measured 0px tall. `.work-item-text:empty::before` now gives it one line of height, measured at 24px with the row height unchanged. This supersedes the `Known limitation` section at the end of this plan.

## Shape of the change (allowlist)

- `main.js`: swatch de-dupe, first-line slot helper, scroll restore, empty title, labels, Clear Default button.
- `styles.css`: calendar width, first-line slot, selected-button style, stale comments.
- `README.md`: the Choose Template / Current Template line (line 32).
- `CHANGELOG.md`, `manifest.json`, `versions.json`: 0.4.1.
- `docs/plans/task-menu-polish-0.4.1.md`: this plan.
- `GLOSSARY.md` at the vaults root (not in any git repo): three term updates.

No schema change, no data migration and no new settings. No ADR: nothing here is hard to reverse.

## Feasibility evidence

- Saved tag colors are lowercase (`#9e843e`) in all three `data.json` files, while `PRESET_TAG_COLORS` is uppercase. `buildColorPresetList` (`main.js:325`) compares them case-sensitively. `syncSelection` in the same modal already lowercases both sides.
- `.work-calendar-widget` has `max-width: 760px` (`styles.css:576`). The week widget has no width rule.
- `TaskMenuModal.render()` (`main.js:2114`) calls `contentEl.empty()` and never restores scroll. `.work-tm-content` is the element with `overflow-y: auto`.
- Empty titles are already a valid state: `blankDayItems` (`main.js:674`) creates one, and `serializeDayBlock` uses `item.text || ''`. The only guard is in `AddTaskModal` (`main.js:1876`).
- The bullet is pinned with `align-self: flex-start` (`styles.css:135`). The checkbox, 📝 and tag pill inherit `align-items: center` from their row, so on a three-line task they sit beside line two.
- Clicking the default template's button is the only caller of `clearDefaultTemplate()` (`main.js:5929`), so making it unclickable needs a replacement control. `.work-btn:disabled` (`styles.css:506`) fades to 45% opacity, which would read as unavailable rather than selected.

## Architecture

```mermaid
flowchart TD
    TM["TaskMenuModal.render (scroll restored)"] --> AT["AddTaskModal (empty title allowed)"]
    TM --> CT["CreateTagModal"]
    AT --> CT
    CT --> BP["buildColorPresetList (case-insensitive)"]
    TM --> TPL["TemplateMenuModal (labels, Clear Default)"]
    TPL --> CB["createFirstLineSlot (new shared helper)"]
    WB["Week board: renderDayItems"] --> CB
    CAL["Calendar widget (CSS width only)"]
```

## Phase 0 - Baseline and plan in repo

1. Confirm the repo folder is clean at `71ab94a` and the md5s above still match.
2. Write this plan to `docs/plans/task-menu-polish-0.4.1.md` with the verbatim protocol section. Leave out vault note content and absolute home paths.
3. Reduce the external planning file to a pointer at this one.

Commit: `docs(plan): add 0.4.1 polish execution plan`

Verify: `git status` is clean and `git log` shows the commit.

Stop and ask if: HEAD, the working tree or any md5 differs.

## Phase 1 - Duplicate swatches in Create Tag

- In `buildColorPresetList`, key `seen` on `color.toLowerCase()` for both the presets and existing tags. Keep the stored and displayed values unchanged.

Commit: `fix: dedupe create tag swatches regardless of hex case`

Verify: a throwaway Node check on the function. Presets plus the tags `#9e843e` and `#2c4670` give 6 swatches; adding a custom `#123456` gives 7.

Stop and ask if: duplicates remain that are not explained by letter case.

## Phase 2 - Calendar width and first-line alignment

- **Calendar:** remove `max-width` and `margin: 0 auto` from `.work-calendar-widget`, so it fills the note like the week boards. Leave `.work-heatmap-widget` alone.
- **First-line slot:** add a top-level helper `createFirstLineSlot(rowEl)` beside `renderItemText`. It appends and returns `span.work-item-first-line-slot`. Create the checkbox, 📝 and tag pill inside slots instead of directly in the row, in both `renderDayItems` (`main.js:1347-1396`) and `renderPreviewItems` (`main.js:3058-3070`). Their own classes and listeners are unchanged.
- **Slot CSS:** `display: inline-flex; align-items: center; align-self: flex-start; flex-shrink: 0`, plus `::before { content: "\200b" }`. The zero-width character makes the slot exactly one text line tall, so its contents center on the first line at any font size, with no guessed offset. The bullet keeps its existing rule.
- Update the comments on `.work-item-row-inner` and the checkbox/text click note that this makes stale.

Commit: `fix: widen the calendar and align task rows to the first line`

Verify: `node --check`; the visual checks are in the owner checklist.

Stop and ask if: single-line rows shift, or the calendar and board edges still differ.

## Phase 3 - Task Menu scroll and empty titles

- **Scroll:** in `TaskMenuModal.render()`, read `contentEl.scrollTop` before `empty()` and assign it back after the last week section is built. This one change covers add, undo/redo, tag create/delete and template apply. Opening the menu still starts at the top.
- **Empty title:** remove the empty-title guard and its Notice from `AddTaskModal`'s `submit`. Keep `.trim()`.

Commit: `fix: keep task menu scroll position and allow empty task titles`

Verify: a throwaway Node round trip (`serializeDayBlock`, then `importWeekBlock`) for an empty Main Task and Subtask, each with and without a tag.

Stop and ask if: the view still jumps, which would mean another element is the real scroller or Obsidian is moving focus when Add Task closes.

## Phase 4 - Labels and the default-template buttons

- `main.js:2719`: `Search templates…` becomes `Search Templates`.
- `main.js:1823` and `main.js:4929`: `Main task (bullet)` becomes `Main Task (bullet)`.
- `renderPreviewActions` (`main.js:2924`), template is not the default: one `Select as Default` button, same behavior as today's Choose Template.
- `renderPreviewActions`, template is the default: a `✓ Current Default` button with `disabled` set and class `work-btn-selected`, then a `Clear Default` ghost button that takes over the existing clear path (`clearDefaultTemplate()`, its Notice, `renderList`). Drop "click to clear it" from the first button's tooltip.
- `.work-btn.work-btn-selected:disabled`: full opacity, accent-colored border and text, transparent background, `cursor: default`, no hover change. It reads as "selected", distinct from both the solid primary buttons and greyed-out disabled ones.
- Update the matching doc comments in `main.js` and `styles.css`, and README line 32.
- `GLOSSARY.md`: rename the "Main task / Subtask" entry to "Main Task / Subtask". Add **Default template** (the template Roll Week builds the new next week from; at most one) and **Week board** (the This Week or Next Week card grid in the dashboard note; not a modal).

Commit: `feat: clarify template default controls and task menu labels` (repo files only)

Verify: grep finds no old label left in any UI string or in the README. Internal names such as `chooseTemplate` stay.

Stop and ask if: an old label turns up somewhere not listed here.

## Phase 5 - Live check, release and close-out

**Hard stop first.** The owner reloads the plugin in the dev vault and confirms the checklist below. Each item is handed over with a clickable link to its code.

1. Create Tag shows one swatch per color.
2. The calendar's left and right edges line up with the This Week board.
3. On a task whose title wraps to three lines, the checkbox, 📝 and tag pill all sit beside the first line. The same holds for a Main Task and in the Template Menu preview. Single-line rows look unchanged.
4. Scrolled down to Next Week, adding a Main Task and a Subtask keeps your place. So do Control+Z and creating a tag.
5. Add Task with a blank title adds an empty row.
6. The labels read Search Templates and Main Task.
7. Select as Default turns into a selected-looking ✓ Current Default that can't be clicked, with Clear Default beside it. Clear Default returns it to Select as Default.

Then:
1. Set 0.4.1 in `manifest.json` and `versions.json` (min app version `1.4.0`), and add a CHANGELOG entry in the existing format.
2. Commit: `chore: release 0.4.1`
3. Copy `main.js`, `styles.css` and `manifest.json` to all three vault installs. Never touch `data.json`.
4. Push `main`, then tag `0.4.1` (no `v` prefix, matching earlier tags) and push the tag.

Verify: md5s match across the repo folder and all three vaults; `gh run list` shows the workflow passed; `gh release view 0.4.1` lists `main.js`, `manifest.json` and `styles.css`.

Stop and ask if: any checklist item fails, the push is rejected, or the release workflow fails.

## Known limitation (superseded, see the Phase 3 deviation)

An empty title leaves almost nothing to click on the week board, so Task Details can't easily be opened from there. The description can still be edited from the Task Menu. This already applies to today's blank subtasks.
