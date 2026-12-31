# Work Dashboard 0.5.0: event categories, board editing, keyboard task entry, highlights

## Context

Daily use of the Work Dashboard plugin (0.4.1) surfaced a set of gaps. Calendar events all look the same. Titles and tags can only be edited in the Task Menu. Adding a task always means opening the Task Menu, and the keyboard can't create or convert tasks there. Highlightr does nothing inside the plugin's modals. The This Week board always shows the whole week. Ten phases (0-9) close these gaps, one commit each, and release 0.5.0.

Mode: **Known Shape**. Every file that changes is named below; there is no discovery phase.

## Decisions settled with the owner

| Topic | Decision |
|---|---|
| Highlighted text | Titles show color on the board. Descriptions stay as 📝 on the board. In the modals, a field shows rendered color until it is clicked, then raw `<mark>` tags while editing |
| Category on the calendar | Chip takes the category color. A legend under the month header names the categories used that month. Hovering a chip shows its category, plus the event description if there is one |
| Deleting categories | A Categories list in the Task Menu, below Tags, same layout. Events using a deleted category return to Default Category |
| Add Another Task | Third button inside the Add Task modal: Cancel, Add Another Task, Add. Saves, clears, stays open |
| Enter in the Task Menu | Main Task: new Main Task after its whole group. Subtask: new Subtask directly below. No tag |
| Shift+Tab on a completed Subtask | Clears checkmark, tag and heatmap entry. Tab again before closing the Task Menu restores all three |
| 3-Days | Today plus the next two days, sliding back so it stays inside This Week. On Friday (Mon-Fri) it shows Wed, Thu, Fri |
| View memory | Per device, not in synced data |

Assumptions, easy to veto:

- **Default Category color** follows the theme accent, which is today's blue. It is the first swatch in Create Category; the six preset colors follow. Categories are never offered tag colors, and tags are never offered category colors.
- **Two task levels only.** Tab on a Subtask and Shift+Tab on a Main Task do nothing. Today Tab can nest a Subtask deeper; no task in any vault uses that.
- **Enter never splits text.** It adds an empty task even with the cursor mid-title. Shift+Enter still adds a line break.
- **Add Another Task** keeps the chosen Type and resets the tag to No Tag. After adding a Main Task this way, the next task goes under or beneath that new one.
- **+ Add Task** is always visible beside each Main Task, on both This Week and Next Week, in a muted style. Phones have no hover.
- **Delete Task asks for confirmation**, because the board has no undo. Deleting a Main Task also deletes its Subtasks, as in the Task Menu, and the message gives the count.
- **Today outside the displayed week** (for example Saturday on a Mon-Fri board): Today and 3-Days show the full week with a one-line note.

## Execution protocol

This plan is executed as a file, not from memory.

- **PLAN.md in the repo is the single source of truth**, at `docs/plans/categories-board-editing-0.5.0.md`. It is created in Phase 0 and committed with the code. Any external planning artifact is reduced to a pointer at that point so there are never two competing copies.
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

- Approving this plan approves the push and the `0.5.0` tag in Phase 9, after the live check, and only those.
- Per-phase loop: re-read the plan, edit the dev install, run `node --check`, run that phase's throwaway checks, copy the changed files to the repo, commit with named paths. The Work and Art vault installs are updated only in Phase 9.
- Throwaway checks live in the session scratchpad. They load `main.js` with a stubbed `obsidian` module and are never committed.
- The repo never contains vault content: no `data.json`, no backups, no note text.
- Sessions: A = phases 0-2, B = 3-5, C = 6-8, D = 9. Each session starts from this file, not from earlier chat.

## Repo state at planning time

- Repo folder: branch `main`, HEAD `b0a52c0`, clean, level with `origin/main`. Tags `0.3.0`, `0.3.1`, `0.4.0`, `0.4.1`.
- `main.js` (md5 `da52f38a…`) and `styles.css` (md5 `ce9f7c2c…`) are identical in the repo folder and all three vaults.
- The dev install is also a git clone and shows three modified files. Leave its git state alone and never commit from it.

## Deviations

Append-only, filed in phase order.

**Phase 2 - Events use the heatmap's hover tooltip, and Category sits above Description (owner-requested change).** The plan put the category and description in a native `title` tooltip and the Category row after Description. In live use the owner saw no description on hover for an event whose description was saved (confirmed in the dev vault's data), and asked for it to work like the heatmap. A native tooltip only appears after the pointer rests, so it was replaced: chips and the rows in the "+N more" list now show the heatmap's own tooltip at once, with the full title, the category's swatch and name, and the description with its line breaks. It reuses the heatmap's style and positioning. A click hides it, and a redraw removes it. The event modal's order is now Title, Category, Description.

**Phase 2 - Add Another Event, and Enter in the event modals (owner-requested change).** The plan added only the Category row, and Enter in the title saved and closed. The owner asked for an Add Another Event button and for Enter and Shift+Enter to work as they do for tasks, and chose the "same as tasks" layout from three options. Add Event has the button, and Enter in the title or description uses it: the event is saved and the form clears for another on the same day, back on Default Category. In Edit Event, Enter saves and closes. Shift+Enter adds a line in the description of either; event titles stay on one line. An empty title is still refused.

**Phase 2 - One shared tooltip, recorded in ADR-0011 (owner-requested addition).** The owner confirmed the event tooltip live and asked for an ADR making it the standard for future features. The plan said no new ADR was needed. The event tooltip's code became `bindTooltip`, which any feature can use. Existing `title` hints on buttons were not changed.

**Phase 2 - No tooltip on an event without a description (owner-requested change).** The entries above showed the title and category for every event. The owner pointed out that the legend under the month already explains the color, so an event with no description now shows nothing on hover, on the calendar and in the "+N more" list alike.

**Phase 4 - Control+Z undoes typing and structure in one history (owner-requested change).** The plan kept ADR-0007's split, where undo inside a text field reached only the browser's typing history, and listed that as a known limitation. After using Phase 4 live, the owner asked for Control+Z to undo Enter, Tab and Shift+Enter directly. The Task Menu's text edits now go on `UndoStack` with everything else, and undo works from inside a field, returning the cursor to the task it affected. Literal Control+Z also works on macOS, alongside Command+Z. The history cap rose from 50 to 200 steps because typing now shares it. ADR-0007 is amended. This supersedes the "Command+Z while typing" item under `Known limitations`. Effects on later phases: Phase 8 highlights made in the Task Menu land on this history through the same `input` event, while Add Task and Task Details still rely on native undo; Phase 9's README text on undo must describe one history. The owner also confirmed live that cursor and scroll position hold after a conversion, which clears this phase's stop condition.

**Phase 5 - The hint style stays; the read-only field style goes (correction).** The plan said to remove the "Edit the title or tag from the Task Menu." line "and its style". The line is gone, but its class `.work-td-hint` is also used by a helper line in the Template Menu (`main.js`, the `work-td-hint` element in `TemplateMenuModal`), so removing it would have unstyled that one. The class that did lose its last use is `.work-td-readonly`, the old read-only title and tag display, and it was removed instead. The intent, no dead styles left behind, is unchanged, and no later phase is affected.

**Phase 6 - The Add Task button shrinks to "+" on narrow cards (owner decision at the stop point).** The plan had the full "+ Add Task" label everywhere and said to stop if it squeezed titles. Rendering the real board in headless Chromium with Obsidian's stylesheet showed it fits at 1100px, but at 760px leaves a title 74px, breaking "Meeting(s):" across lines, and at 390px leaves 0px. The owner chose to hide the label when the card itself is 300px wide or less, keeping "+" with an "Add Task" tooltip. Measured after: 129px at 760px, back on one line; the label is unchanged on wider cards. At 390px a title still gets only 6px, because three columns in that width leave almost nothing even without a button. That predates this work and is not addressed here; Phase 7's Today view gives a phone one full-width card.

**Phase 6 - Enter in Add Task means Add Another Task, and titles can span lines (owner-requested change).** The plan added the Add Another Task button and left Enter as it was: in the title it added the task and closed the modal, and in the description it inserted a line break. After using the modal live, the owner asked for Enter to do the same as Add Another Task, and for Shift+Enter to add a line in the title as it does in the description. Both fields now behave that way, and the title is an auto-growing text box like the one in Task Details. Holding Enter adds one task. The Add button is now the only control that adds and closes. This applies wherever the modal opens, the Task Menu included. Phase 9's README text on the keyboard must cover it.

**Phase 5 - Enter in Task Details means Done (owner-requested change, supersedes the plan's "Enter does nothing").** Filed here because it came out of the same live check as the entry above. Enter in the title or the description now saves and closes, like the Done button, and Shift+Enter adds a line in either. Previously Enter in the description added a line. Enter while the Highlightr menu is open still picks a color: Obsidian's menu handles the key first and stops it there (read in the 1.13.7 bundle).

**Phase 6 - Add Task preselects Subtask by default (owner-requested change).** The plan did not touch the default. `settings.defaultTaskType` already existed with its own setting, so only its built-in value changed, from Main Task to Subtask. A choice already saved in a vault is kept: the Work and Art vaults are on Subtask, and the dev vault is on Main Task until its setting is changed. Phase 9's CHANGELOG must list the new default.

**Phase 6 - The built-in default task type is Main Task again (reverted, supersedes the entry above).** The owner prefers to choose Subtask through the existing Default task type setting, so the change to the built-in value was undone. Add Task follows that setting, as it did in 0.4.1. Phase 9's CHANGELOG has nothing to list for this.

**Phases 5-6 - Enter changes confirmed live by the owner.** Enter as Add Another Task, multi-line titles in Add Task, and Enter as Done in Task Details.

**Phase 6 - Hovering 📝 on the board shows the description (owner-requested addition).** The settled decision was that descriptions appear on the board only as 📝. The icon stays, and hovering it now shows the description in the shared tooltip, highlights included. It replaces the icon's "Has a description" hint.

**Phases 6-8 - Confirmed live by the owner.** Highlighting in Task Details, on the board, in the Task Menu and in Add Task; adding tasks from the board; and the three views with the choice remembered. This clears Phase 8's stop conditions and items 7 to 9 of the Phase 9 checklist, except for the Enter change above, which came out of that check.

**Phase 9 - Live check accepted by the owner.** The owner tested each phase in the dev vault as it landed, asked for the changes logged above, and approved the release, including the push and the tag, after the last of them.

## Shape of the change (allowlist)

Repo files:

- `main.js`, `styles.css`: all behavior and styling below.
- `README.md`, `CHANGELOG.md`, `manifest.json`, `versions.json`: 0.5.0.
- `docs/plans/categories-board-editing-0.5.0.md`: this plan.

Vaults root (not in any git repo):

- `GLOSSARY.md`: term updates, made in the phase that changes each term.
- `docs/adr/0006-…md`: one added consequence about converting a Subtask to a Main Task.
- `docs/adr/0007-…md`: amended for the single Task Menu history (Phase 4 deviation).
- `docs/adr/0011-…md`: new, the plugin's own tooltip for hover details (Phase 2 deviation).

Dev vault only: `JP-Plugin-Dev-Vault/.obsidian/plugins/highlightr-plugin/`, copied from the Work vault so Phase 8 can be tested there.

No other new ADR: nothing else here is hard to reverse.

## Reuse audit

| Need | Existing piece to reuse | Proven gap | Smallest addition |
|---|---|---|---|
| Category data | `tags` shape `{ id, name, color }`, `normalizeTagName`, `nextId` | Tags drive the heatmap and must stay independent; events have no color field | Top-level `categories: []`; optional `categoryId` on an event |
| Create Category | `CreateTagModal`, `buildColorPresetList` | Title, notice text and swatches are tag-specific | Options on the same modal, including an optional default swatch |
| Tag and category dropdowns | `populateTagSelect`, `applyTagSelectColor` | The "+ Create" wiring is written out twice and would become four copies | One shared `bindLabelSelect` helper |
| Delete from Task Details | `TaskMenuModal.deleteChunkAt`, `ConfirmModal` | It lives on the Task Menu, out of the board's reach | Move it to the plugin class |
| Placement under a Main Task | `chunkRange` | None: the end of the chunk is the right index for both a Subtask and a new Main Task | None |
| View dropdown | `renderWeekBoard`, `weekBoardRowClassForCount` | Board always renders `dayOrder()` | Optional `dayKeys` argument |
| Rendered highlights | `renderItemText`, `needsMarkdownRender` | Text boxes can't display color | A preview layer over fields that contain markup |

## Feasibility evidence

Observed in the installed Obsidian bundle (1.13.7) and Highlightr 1.2.2:

- **Why highlighting fails today.** `Modal` builds its keyboard scope with no parent (`this.scope = new ly`), so plugin hotkeys never fire while a modal is open. A modal scope can register a catch-all handler, which returns nothing for keys it doesn't handle.
- **Highlightr can be given our field.** Editor commands read `workspace.activeEditor`, which has a setter, then require `getMode() !== 'preview'` and use `.editor`. Highlightr calls `hasFocus`, `getCursor`, `cursorCoords`, `getSelection`, `getRange`, `replaceRange`, `replaceSelection`, `setCursor` and `focus`. Without `cursorCoords` it reads `editor.cm.coordsAtPos` and throws.
- Highlightr passes out-of-range positions (negative `ch`, or past the line end), so our versions must clamp.
- **The hotkey is `Mod+Shift+H`** in both the Work and Art vaults, which is **Command**+Shift+H on a Mac. The plugin reads the configured binding, so a rebind to Control works too.
- The board already renders `<mark>` in titles (`MARKDOWN_HINT_RE`, `main.js:1298`). The Template Menu preview prints raw text, so it would show the tags.
- **Data shapes.** Every task in all three vaults is Main at indent 0 or Subtask at indent 1. Only one Main Task has a tag, in the dev vault. No template has a tagged Main Task.
- Events are `{ id, title, description }`; the Art vault has 23. All become Default Category with no migration.
- `updateEvent` edits events in place and the load merge keeps unknown keys, so a device still on 0.4.1 won't strip categories.
- `app.loadLocalStorage` / `saveLocalStorage` are per device and per vault.

Hypothesis, confirmed only in the live check: the Highlightr menu appears above the open modal and its clicks reach our field.

## Architecture

```mermaid
flowchart TD
    subgraph Calendar
        CAL["Calendar grid + legend"] --> EV["EventModal (Category row)"]
    end
    subgraph Board
        WB["Week board (view dropdown)"] --> TD["TaskDetailsModal (title, tag, delete)"]
        WB --> AT["AddTaskModal (Add Another Task)"]
    end
    TM["TaskMenuModal (Enter, Tab, Categories list)"] --> AT
    EV --> LS["bindLabelSelect + create modal"]
    TD --> LS
    AT --> LS
    TM --> LS
    LS --> DATA[("data.json: tags, categories")]
    TD --> OPS["Plugin task operations: find, insert, delete"]
    AT --> OPS
    TM --> OPS
    HL["Highlight bridge"] -.-> TD
    HL -.-> AT
    HL -.-> TM
    HL <--> HP["Highlightr commands"]
```

## Phase 0 - Baseline and plan in repo

1. Confirm the repo is clean at `b0a52c0` and both md5s still match in all four places.
2. Write this plan to `docs/plans/categories-board-editing-0.5.0.md`.
3. Reduce the external planning file to a pointer at it.

Commit: `docs(plan): add 0.5.0 execution plan`

Verify: `git status` is clean and `git log` shows the commit.

Stop and ask if: HEAD, the working tree or any md5 differs.

## Phase 1 - Shared label controls and "No Tag"

No behavior change except the label.

- Add `bindLabelSelect(selectEl, options)` beside `populateTagSelect`. It fills the dropdown, tints it, opens the create modal on "+ Create …", restores the previous choice on cancel, and reports a selection. Use it in the Add Task modal and the Task Menu row, replacing both copies.
- Let `CreateTagModal` take its title, noun and swatch list from options, defaulting to today's tag values. Rename it `CreateLabelModal`.
- `— No tag —` becomes `— No Tag —`.

Commit: `refactor: share tag select and create modal wiring`

Verify: `node --check`; no `No tag —` left in the UI; create, pick, cancel and duplicate-name paths behave as before in a stubbed run.

Stop and ask if: either call site needs behavior the other must not have.

## Phase 2 - Event categories

- **Data:** `categories: []` in `buildDefaultData`, `SCHEMA_VERSION` 9 with a comment, array guard in all three load paths (`onload`, `_reloadFromExternalChange`, `restoreBackup`). Category ids use prefix `c`; include them in `seedIdCounter`. `color: null` means "follow the theme accent".
- **Plugin methods:** `createCategory` (capitalized like tags, duplicate names refused), `deleteCategory` (clears `categoryId` from every event), `resolveCategory`. `addEvent` and `updateEvent` accept `categoryId`. No retired list, because categories have no history to preserve.
- **Event modal:** a Category row after Description, for Add and Edit. Options: `+ Create Category`, `— Default Category —`, then saved categories.
- **Create Category swatches:** default accent first and preselected, then the six presets, then colors already used by other categories.
- **Calendar:** chip background from the category; default keeps today's CSS. `title` tooltip reads `Category: <name>` plus the description on following lines. Legend under the month header lists the categories on events dated in the displayed month, Default Category included when used; hidden when the month has no events. Rows in the "+N more" list get a color swatch.
- **Task Menu:** a Categories list below Tags with swatch, name, ✕ and a confirm dialog.
- Register live calendars in a `calendarWidgets` set, as week boards already are, and redraw them when the Task Menu closes.
- `GLOSSARY.md`: add **Category** and **Default Category**; add v9 to **schemaVersion**.

Commit: `feat: add calendar event categories`

Verify: stubbed checks that a v8 file loads with `categories: []`, that deleting a category resets its events, that a tag and a category can share a name and color, and that ids don't repeat after a reload.

Stop and ask if: the accent color can't be resolved to a value the color input accepts.

## Phase 3 - Main Tasks carry no tag

- Add `taskTagId(item)`: the tag id for a Subtask, `null` for a Main Task. Use it for the board chip, the template preview chip and `serializeDayBlock`.
- Hide the tag dropdown on Main Task rows in the Task Menu, and hide the Tag row in Add Task while Type is Main Task. Switching back to Subtask shows it again. A Main Task is always saved with `tagId: null`.
- Both archive importers (`main.js:635` and `main.js:1212`) read a trailing `(Name)` as a tag only on Subtasks. On a Main Task it stays in the title, so no text is lost.
- `GLOSSARY.md`: update **Main Task / Subtask**: two levels, tags on Subtasks only.

Commit: `feat: limit tags to subtasks`

Verify: export then import round trip for Main Tasks and Subtasks, with and without a trailing `(Test)`.

Stop and ask if: a vault now has tagged Main Tasks beyond the one known dev-vault item.

## Phase 4 - Keyboard entry in the Task Menu

- **Enter** in a title inserts an empty task of the same type and focuses it: a Main Task at the end of its chunk, a Subtask at the next index. Ignore Enter while an input method is composing.
- **Tab** on a Main Task makes it a Subtask (indent 1, unchecked). Its former Subtasks stay at indent 1 and become its siblings.
- **Shift+Tab** on a Subtask makes it a Main Task (indent 0). It clears `done`, the tag and the completion event, and notifies the heatmap. Any deeper imported children move up one level.
- The modal keeps `{ tagId, done, ts }` per converted task until it closes, so Tab restores them.
- Conversions redraw only that day's list, then restore focus and cursor position.
- Each action pushes one `UndoStack` entry, replacing the current indent-only entry.
- `docs/adr/0006`: add that converting a Subtask to a Main Task also removes its completions, and why.

Commit: `feat: create and convert tasks from the keyboard`

Verify: stubbed checks for insert positions, conversion both ways, completion count before and after, and undo and redo of each.

Stop and ask if: focus or scroll jumps after a conversion.

## Phase 5 - Edit and delete from Task Details

- Move `deleteChunkAt` to the plugin as `deleteTaskChunk`, and add `findTask(itemId)` returning its day array and index. Looking up by id keeps this safe if synced data is reloaded while the modal is open.
- **Title:** auto-growing text box, same behavior as a Task Menu title, except Enter does nothing. **Tag:** the shared dropdown, Subtasks only, calling `syncCompletionTag` so a checked task's heatmap entry follows its new tag.
- Remove the "Edit the title or tag from the Task Menu." line and its style.
- **Delete Task** button on the left of the actions, using `ConfirmModal`. After a delete, closing must not write the description back.
- Title and tag save as they change; description still saves on close. The board redraws on close.

Commit: `feat: edit title and tag and delete from task details`

Verify: stubbed checks for deleting a Main Task with Subtasks (completions removed), for retagging a checked Subtask, and that the Task Menu's delete and undo are unchanged.

Stop and ask if: an open Task Details can no longer find its task.

## Phase 6 - Add tasks from the board

- `+ Add Task` at the right of every Main Task row in `renderDayItems`; not in the template preview.
- `insertTaskAfter(mainItemId, draft)` on the plugin inserts at the end of that Main Task's chunk: Subtask at the Main Task's indent + 1, Main Task at the same indent.
- **Add Another Task** in `AddTaskModal`: submit, clear title and description, reset the tag, keep the type, focus the title. It works from the board and from the Task Menu.
- From the board, a newly added Main Task becomes the anchor for the next one. The board redraws after each add.
- `GLOSSARY.md`: **Week board** is no longer "read-and-check only". Tasks can be added, edited and deleted from it through modals; reordering stays in the Task Menu. Update the matching section comment in `main.js`.

Commit: `feat: add tasks from the week board`

Verify: stubbed checks for adding a Subtask to the first of two Main Tasks, a Main Task between two, and three in a row with Add Another Task.

Stop and ask if: the button squeezes titles badly in a three-column board.

## Phase 7 - This Week view dropdown

- `visibleDayKeys(week, view, todayIso)`: a pure function returning the days to show, or the full week when today isn't in it.
- Dropdown at the right end of the This Week toolbar: Today, 3-Days, Week. Next Week has none.
- `renderWeekBoard` takes optional `dayKeys`. One card uses the full-width row, three use the three-column row.
- Store the choice with `app.saveLocalStorage`, falling back to memory for the session if that is unavailable. Default is Week.
- `GLOSSARY.md`: add **Week view** (which days the This Week board shows; per device; never changes the data).

Commit: `feat: add today, 3-days and week views`

Verify: table-driven check of `visibleDayKeys` for all three layouts, every weekday, and a date outside the week.

Stop and ask if: a layout gives fewer than three cards for 3-Days.

## Phase 8 - Highlighting in task fields

Covers title and description in Task Details, the Task Menu and Add Task.

- **Editor adapter** over a text box, with the Highlightr methods listed above plus `posToOffset` and `offsetToPos`, all clamped. Writes go through `document.execCommand('insertText')`, so native undo keeps working (ADR-0007) and the existing `input` listeners still save.
- **Hotkey forwarding:** a catch-all on each modal's scope. When a task field has focus and the key matches a `highlightr-plugin:*` binding, it sets `workspace.activeEditor` to the adapter and runs the command. On close it clears `activeEditor`, only if it is still ours. If Highlightr is missing or disabled, keys behave as they do now.
- **Rendered preview:** a field whose text has markup shows a rendered layer when not focused, using `renderItemText` with a component that is unloaded on redraw and close. Clicking it returns to editing. It must not swap in while the Highlightr menu is open, and adapter writes first restore the field, focus and selection.
- **Plain-text places:** strip `<mark>` tags from titles in the template preview and the delete confirmation.
- Copy Highlightr from the Work vault to the dev vault. The owner enables it there under Community plugins.

Commit: `feat: support highlightr in task fields`

Verify: stubbed checks running Highlightr's own apply and erase logic against the adapter for start, middle, end, multi-line and empty selections; archive round trip of a highlighted title and description.

Stop and ask if: the menu opens behind the modal, its click doesn't reach the field, or `activeEditor` stays set after closing.

## Phase 9 - Live check, docs, release

**Hard stop first.** The owner reloads the plugin in the dev vault and confirms this list. Each item is handed over with a clickable link to its code.

1. Add an event with a new category: the chip and legend show its color, and hover shows category and description. Edit the event back to Default Category.
2. Create Category shows the default blue first, then six colors. A tag color made just now does not appear there.
3. Delete that category in the Task Menu: its events turn blue as soon as the menu closes.
4. Task Menu: Enter, Tab and Shift+Tab work on both types. Shift+Tab then Tab on a checked, tagged Subtask brings back its checkmark, tag and heatmap entry.
5. Main Tasks show no tag control anywhere.
6. Task Details: edit the title and tag, then delete a task. The board updates and keeps its scroll position.
7. Board: Add Task under a middle Main Task, as a Subtask and as a Main Task, then three in a row with Add Another Task.
8. Today, 3-Days and Week each look right, and the choice survives closing and reopening the note.
9. Highlight a word in a title and a description from each of the three modals, then undo with Command+Z.

Then:

1. Update README (categories, board editing, keyboard, views, highlighting) and CHANGELOG. Set 0.5.0 in `manifest.json` and `versions.json`, min app version `1.4.0`.
2. Commit: `chore: release 0.5.0`
3. Copy `main.js`, `styles.css` and `manifest.json` to all three vaults. Never touch `data.json`.
4. Push `main`, then tag `0.5.0` (no `v`) and push the tag.

Verify: md5s match in all four places; `gh run list` shows the workflow passed; `gh release view 0.5.0` lists `main.js`, `manifest.json` and `styles.css`.

Stop and ask if: any checklist item fails, the push is rejected, or the release workflow fails.

## Known limitations, accepted for now

- **A day with no Main Task has no Add Task button.** Use the Task Menu for that day.
- **Command+Z while typing undoes text, not structure** (ADR-0007). After Enter or Tab the cursor is in a title, so click outside the field before undoing the new row or conversion. Shift+Tab and Tab reverse each other without that.
- **Highlighting needs a keyboard.** The hotkey is the only trigger, so phones can view highlights but not add them.
- **Event descriptions** are not covered by highlighting.
