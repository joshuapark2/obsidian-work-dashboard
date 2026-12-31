# Work Dashboard

An Obsidian plugin for an interactive weekday task board, a month calendar, a Roll Week archive flow, a Task Menu, and a tag-completion heatmap, driven from one or two notes you choose.

## What it does

### Month calendar

A Sunday-start month calendar rendered right inside a note. Click any day to add, edit, or remove events; each day shows up to a few event chips with a "+N more" overflow. In Add Event, **Enter** saves the event and clears the form for another one on the same day; in Edit Event, it saves and closes. **Shift+Enter** adds a line in the title or description.

Give an event a **category** to color it. Categories are separate from task tags and have their own colors, and a legend under the month names the ones in use. Events without one use the Default Category, which follows your theme's accent color. Create a category from any event, and delete one from the Task Menu; its events go back to the default. Events with a description are marked with 📝; hover anywhere on one to read it.

<!-- screenshot: docs/screenshots/calendar.png -->

### Weekday task board

A This Week / Next Week board with real checkboxes, drag-and-drop between days, tags with their own colors, and a Task Menu for quickly adding or moving items. Roll Week archives the finished week and advances both boards by one. The board supports three layouts — Monday-Friday, Sunday-Saturday, or Monday-Sunday — chosen in Settings. **Main Tasks** are plain bullets that group the work under them; **Subtasks** have the checkbox and can carry a tag.

You can do most things right on the board:

- **+ Add Task** beside a Main Task adds a Subtask at the end of its group, or a new Main Task after it. In Add Task, **Enter** adds the task and keeps the window open for the next one.
- **Click a task's text** to open Task Details, where you can edit its title, tag, and description, or delete it. Enter saves and closes.
- The dropdown above This Week switches between **Today**, **3-Days** (today and the next two, within the week), and **Week**. Each device remembers its own choice.

The Task Menu is built for the keyboard. With the cursor in a task's title:

| Key | What it does |
|---|---|
| Enter | Adds a task below: a Subtask under a Subtask, or a Main Task after a Main Task's whole group |
| Tab | Turns a Main Task into a Subtask |
| Shift+Tab | Turns a Subtask into a Main Task, which clears its checkmark, tag, and heatmap entry. Tab brings them back until you close the Task Menu |
| Shift+Enter | Adds a line inside the same task, which keeps its single checkbox |
| Control+Z, or Command+Z on macOS | Undoes typing and task changes alike, in the order you made them. Add Shift to redo |

Tag names are capitalized consistently on creation, a duplicate name is refused instead of silently created twice, and re-creating a tag you previously deleted restores it along with its heatmap history.

<!-- screenshot: docs/screenshots/board.png -->

### Task descriptions

Any task can carry an optional description — longer context that shouldn't crowd the task's own line. Add one from the Task Menu row's ✎ button, from Add Task, or from Task Details. Tasks that have a description are marked on the board with 📝; hover over it to read the description. Descriptions travel into the archive note alongside their task when you Roll Week.

### Highlighting

If you use the [Highlightr](https://github.com/chetachiezikeuzor/Highlightr-Plugin) community plugin, it works in task titles and descriptions too. Select some text in Task Details, Add Task, or the Task Menu and press the hotkey you've set for Highlightr. Highlighted titles show their color on the board. While you're editing a field you see the `<mark>` tags; click elsewhere to see the color. Highlighting needs a keyboard, so on a phone you can see highlights but not add them.

### Week templates

Save either week as a reusable template and apply it later, so a recurring week doesn't have to be retyped.

- **Save as Template** on a week section header in the Task Menu saves that week — every day, task, tag, indent level, and description.
- **Template Menu**, next to it, lists your templates with search and three sort orders (alphabetical, date created, recently chosen), shows a full preview of the selected one laid out exactly as it will apply, and lets you rename or delete it.
- **Apply to This Week** asks whether to replace **including today**, **excluding today**, or **entirely** — the first two leave days earlier in the week alone, and only Replace Entirely overwrites days that have already passed. **Apply to Next Week** just asks to replace entirely, since no day of next week has happened yet. Control+Z in the Task Menu reverses any apply in one step.
- **Select as Default** marks one template as your default, and Roll Week then builds each new Next Week from it instead of a blank week. That template then shows **✓ Current Default**, and **Clear Default** beside it goes back to starting blank.

### Tag-completion heatmap

An Anki-style heatmap of when tagged tasks get checked off, with Week/Month/Year grids, two color schemes, a tag filter, hover breakdowns, streak stats, a 24-hour completion graph, and click-through from any day straight to its archived week.

<!-- screenshot: docs/screenshots/heatmap.png -->

## Install via BRAT (recommended)

1. Install the [BRAT](https://github.com/TfTHacker/obsidian42-brat) community plugin, if you don't already have it.
2. Open BRAT's settings and choose **Add Beta Plugin**.
3. Enter this repository: `joshuapark2/obsidian-work-dashboard`.
4. Enable **Work Dashboard** under Community Plugins.

Updates arrive the same way every other BRAT plugin updates — BRAT checks this repository's releases and offers the new version, or you can trigger a check manually from BRAT's settings. Your notes and plugin data are never touched by an update; only the plugin's own code files are replaced.

## Manual install (fallback)

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/joshuapark2/obsidian-work-dashboard/releases/latest).
2. Create a folder named `work-dashboard` inside your vault's `.obsidian/plugins/` folder.
3. Copy the three files into it.
4. Reload Obsidian (or disable/re-enable community plugins) and enable **Work Dashboard**.

## First-time setup

1. Create two empty notes anywhere in your vault — one for the dashboard, one for the archive. (A single note can serve both roles; see the note below.)
2. Open **Settings → Work Dashboard** and set:
   - **Dashboard note** — the note that renders your calendar, week boards, and heatmap.
   - **Archive note** — the note that finished weeks get written into when you Roll Week.
3. As soon as a path resolves to an empty note, the plugin fills that note in by itself — you don't need to paste anything. A note that already has other content in it is never rewritten automatically; the plugin asks first (see **Manual fence setup** below for what it would add).
4. Press **Starting Point** and choose today's date (or a past/future date, if you're backfilling or planning ahead). This anchors This Week and Next Week to the right Monday.
5. Pick a **Week layout**: Monday to Friday, Sunday to Saturday, or Monday to Sunday. You can change this later — switching layouts never loses existing tasks, though shortening the week will ask what to do with tasks on the days that would disappear.

> **One note for both roles:** if you point the Dashboard note and Archive note settings at the same note, the plugin adds all five blocks to that one note, with the archive block last. This is fully supported — Roll Week and everything else behaves the same either way.

## Manual fence setup

If you'd rather add the blocks yourself — for example, into a note that already has other content — paste these code fences in. Order matters only in the shared-note case below.

**Dashboard note** (any one note, or combined with the archive note below):

````
## Calendar

```work-calendar
```

## This Week - Work List

```work-week
```

### NEXT Week Todo:

```work-week-next
```

## Todo Heatmap

```work-heatmap
```
````

**Archive note:**

````
# Todo Archive History

```work-archive
```
````

**If one note serves both roles, the archive block goes last**, after the four dashboard blocks above, so Roll Week has a clear place to anchor new entries.

## Backup and restore

Settings → Work Dashboard → **Backups** has a **Back up now** button and a **Restore from backup** list. A backup captures the plugin's full data and the current text of both configured notes, stored locally under the plugin's own folder — never as a vault note, and never synced anywhere by the plugin itself. Restoring always takes a fresh pre-restore backup first, so a restore can itself be undone.

## Updating

BRAT handles updates automatically once it's tracking this repository — no manual download needed. Updating only ever replaces `main.js`, `manifest.json`, and `styles.css`; your notes, settings, and archive history are untouched.
