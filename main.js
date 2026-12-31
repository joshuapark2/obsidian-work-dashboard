const {
	Plugin,
	Notice,
	Modal,
	MarkdownRenderer,
	MarkdownRenderChild,
	TFile,
	TFolder,
	PluginSettingTab,
	Setting,
	AbstractInputSuggest,
	Platform,
} = require('obsidian');

/**
 * Work Dashboard
 *
 * Phase 1 scaffold: registers the four code block processors used by the
 * dashboard (work-calendar, work-week, work-week-next, work-archive) with
 * labeled placeholder renders. Real rendering lands in later phases.
 *
 * Phase 2 adds the data model (date math, serializer, importer) plus a
 * dry-run command, which never writes to any note. It only reports whether
 * parsing the live This Week / Next Week blocks and re-serializing them
 * reproduces the original text byte for byte.
 *
 * Deviation (approved, see PLAN.md "Deviations" section): Obsidian's plugin
 * loader does not resolve require('./lib/...') to sibling files from
 * main.js, so all code lives in this single file instead of being split
 * across lib/date-utils.js, lib/day-colors.js, lib/serializer.js, and
 * lib/importer.js as originally written. require('obsidian') still works
 * fine; only local relative requires are affected. The sections below are
 * kept in the same order and with the same exported shapes those files had,
 * to minimize the diff if this ever needs revisiting.
 *
 * See PLAN.md in this folder for the full execution plan.
 */

// These three were compile-time constants through 0.2.0. Phase 2 adds a
// settings tab backed by `data.json`'s `settings` object; `applySettings()`
// (defined further down, called from `onload` and after every settings
// write) pushes the configured values onto these same variables so every
// function below that already reads them keeps working unchanged. They
// start as `let` with the 0.2.0 defaults so the plugin still has sane
// fallbacks before `onload` runs `applySettings()` for the first time.
let WORK_LIST_PATH = '';
let ARCHIVE_PATH = '';
// The archive note's own name pins it to 2026; a rolled week whose Monday
// falls past this year cannot be filed under an existing month heading in
// this note and instead gets a new "# <year>" section (see insertArchiveEntry).
let ARCHIVE_NOTE_YEAR = 2026;
// Phase 7: which days `dayOrder()`/`dayOffset()` derive, pushed by
// `applySettings()` from `settings.weekLayout` the same way the three
// variables above are. `week.monday` itself never changes meaning across
// layouts (see the plan's "Week span is derived, never stored" design
// decision) — only which days are shown and how far each sits from it.
let WEEK_LAYOUT = 'mon-fri';

/**
 * Resolves a vault path to a markdown TFile, strictly. A path that matches a
 * folder, or any non-TFile abstract entry, or doesn't end in `.md`, returns
 * null instead of an object a caller might mistake for a usable file. This
 * replaces every bare `getAbstractFileByPath(...)` truthy check in the
 * plugin (see Phase 1 of docs/plans/community-plugin-and-week-layouts.md):
 * a path that used to match a folder silently slipped past those checks and
 * then failed inside `vault.read` with no visible error.
 */
function resolveMarkdownFile(vault, path) {
	if (!path || typeof path !== 'string' || !path.endsWith('.md')) return null;
	const file = vault.getAbstractFileByPath(path);
	return file instanceof TFile ? file : null;
}

const MONTH_NAMES = [
	'January', 'February', 'March', 'April', 'May', 'June',
	'July', 'August', 'September', 'October', 'November', 'December',
];

// ---------------------------------------------------------------------------
// date-utils: pure ISO-week date math. All calculations are done in UTC to
// avoid local-timezone off-by-one errors at midnight.
// ---------------------------------------------------------------------------

function pad2(n) {
	return String(n).padStart(2, '0');
}

/** Returns { isoYear, week } for a given Date, per the ISO 8601 definition. */
function isoWeekInfo(date) {
	const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
	const dayNum = (d.getUTCDay() + 6) % 7; // 0 = Monday
	d.setUTCDate(d.getUTCDate() - dayNum + 3); // move to the Thursday of this week
	const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
	const firstThursdayDayNum = (firstThursday.getUTCDay() + 6) % 7;
	firstThursday.setUTCDate(firstThursday.getUTCDate() - firstThursdayDayNum + 3);
	const week = 1 + Math.round((d - firstThursday) / (7 * 24 * 3600 * 1000));
	return { isoYear: d.getUTCFullYear(), week };
}

/** Number of ISO weeks (52 or 53) in a given ISO year. */
function isoWeeksInYear(isoYear) {
	const d28 = new Date(Date.UTC(isoYear, 11, 28)); // Dec 28 is always in the last ISO week
	return isoWeekInfo(d28).week;
}

/** Monday (UTC midnight Date) of the given ISO week/year. */
function mondayForIsoWeek(isoYear, week) {
	const jan4 = new Date(Date.UTC(isoYear, 0, 4));
	const jan4DayNum = (jan4.getUTCDay() + 6) % 7;
	const week1Monday = new Date(jan4);
	week1Monday.setUTCDate(jan4.getUTCDate() - jan4DayNum);
	const monday = new Date(week1Monday);
	monday.setUTCDate(week1Monday.getUTCDate() + (week - 1) * 7);
	return monday;
}

/** Monday (UTC midnight Date) of the ISO week containing `date`. Reuses `isoWeekInfo`/`mondayForIsoWeek` rather than re-deriving the same ISO-week math a second way; used by `buildDefaultData`'s first-run anchor and by Phase 6's Starting Point. */
function mondayOfDate(date) {
	const { isoYear, week } = isoWeekInfo(date);
	return mondayForIsoWeek(isoYear, week);
}

/** Adds `days` days to a UTC Date, returning a new Date. */
function addDays(date, days) {
	const d = new Date(date);
	d.setUTCDate(d.getUTCDate() + days);
	return d;
}

/** Formats a UTC Date as "MM.DD". */
function formatMonthDay(date) {
	return `${pad2(date.getUTCMonth() + 1)}.${pad2(date.getUTCDate())}`;
}

/** Formats a UTC Date as "YYYY-MM-DD". */
function formatIsoDate(date) {
	return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Parses a "YYYY-MM-DD" string into a UTC midnight Date. */
function parseIsoDate(isoDateStr) {
	const [y, m, d] = isoDateStr.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d));
}

/**
 * Resolves the full Monday date (with year) from a header line's parsed
 * parts: the range's start month/day, the ISO week number, and the
 * weeks-in-year denominator. The header text alone never carries a year, so
 * this searches a small window of candidate years around `anchorDate` and
 * picks the one whose ISO week matches the month/day and whose ISO year has
 * the matching week count.
 *
 * `mm`/`dd` is the range's *first displayed day*, which is the week's Monday
 * under `mon-fri`/`mon-sun` and the Sunday before it under `sun-sat` — see
 * `weekSpan` below, whose `start` is what the writers serialize. A
 * serialized range carries no marker for which layout wrote it, so two
 * readings are possible: `mm.dd` is the Monday itself, or it is the Sunday
 * before it.
 *
 * These are tried in two passes rather than together, and the order is
 * load-bearing. Searching both at once lets *different* candidate years
 * match on different readings — measured at 52 of 312 real week headers
 * turning newly ambiguous — because the "only one of two consecutive days
 * is a Monday" argument rules that out only within a single year, not
 * across the three-year window. Preferring the Monday reading and falling
 * back to the Sunday reading only when it finds nothing makes this a strict
 * superset of the previous behavior: every range written Monday-anchored,
 * which is every archive heading written before this fix, resolves exactly
 * as it did before, and the Sunday reading is reached only for a range no
 * Monday reading can explain.
 *
 * Known limit, inherent to the format rather than to this function: when
 * another candidate year's week-N Monday shares the `MM.DD` of this week's
 * Sunday start and both years carry the same ISO week count, "MM.DD - MM.DD
 * (Week N/D)" genuinely describes both weeks, and the Monday-first order
 * picks the other year. Measured at 9 of 156 week/year combinations in a
 * three-year window (all with a 52-week denominator). The range's end date
 * cannot break the tie either, since `mon-sun` and `sun-sat` both span
 * seven days and differ only by that one-day shift. Nothing reaches it in
 * practice: the only caller that could, `dryRunImport`, requires a note
 * carrying the pre-plugin `## Backlog x Free Time Logistics` heading and
 * literal week bullets, which by construction predate week layouts and are
 * Monday-anchored. Resolving it for real would need a layout marker in the
 * serialized format, which is not worth a format change.
 *
 * Throws if no candidate year in the window resolves unambiguously.
 */
function resolveMonday(mm, dd, isoWeek, weeksDenom, anchorDate) {
	const anchorYear = anchorDate.getUTCFullYear();
	// `offset` is where the range's start sits relative to the candidate
	// year's Monday: 0 when the range starts on the Monday, -1 when it
	// starts on the Sunday before it.
	const mondaysMatching = (offset) => {
		const found = [];
		for (let y = anchorYear - 1; y <= anchorYear + 1; y++) {
			if (isoWeeksInYear(y) !== weeksDenom) continue;
			const monday = mondayForIsoWeek(y, isoWeek);
			const rangeStart = addDays(monday, offset);
			if (rangeStart.getUTCMonth() + 1 === mm && rangeStart.getUTCDate() === dd) found.push(monday);
		}
		return found;
	};

	let candidates = mondaysMatching(0);
	if (candidates.length === 0) candidates = mondaysMatching(-1);
	if (candidates.length === 1) return candidates[0];
	if (candidates.length === 0) {
		throw new Error(
			`resolveMonday: no candidate year in [${anchorYear - 1}, ${anchorYear + 1}] produces a week starting ${pad2(mm)}.${pad2(dd)} for ISO week ${isoWeek}/${weeksDenom}`
		);
	}
	throw new Error(
		`resolveMonday: ambiguous, ${candidates.length} candidate years matched for a week starting ${pad2(mm)}.${pad2(dd)} week ${isoWeek}/${weeksDenom}`
	);
}

// ---------------------------------------------------------------------------
// day-colors: weekday order, names, and accent colors used by both markdown
// and CSS.
// ---------------------------------------------------------------------------

const DAY_INFO = {
	mon: { name: 'Monday', color: '#9E843E' },
	tue: { name: 'Tuesday', color: '#5E2222' },
	wed: { name: 'Wednesday', color: '#2C4670' },
	thu: { name: 'Thursday', color: '#325C32' },
	fri: { name: 'Friday', color: '#573885' },
	// Phase 7: colors already in use throughout the owner's own
	// `14.01 Daily Todo List.md` convention (see the plan's feasibility
	// evidence), reused rather than inventing a new palette.
	sat: { name: 'Saturday', color: '#413A3A' },
	sun: { name: 'Sunday', color: '#754210' },
};

const NAME_TO_KEY = Object.fromEntries(Object.entries(DAY_INFO).map(([key, v]) => [v.name, key]));

/**
 * Replaces the old `DAY_ORDER` constant. Returns the seven-or-five day keys
 * a board/serializer/importer should iterate, in display order, for
 * `layout`. `mon-fri` is both the default and the fallback for an
 * unrecognized value, so a corrupt or pre-settings `data.json` degrades to
 * the 0.2.0 behavior rather than throwing. Takes `layout` explicitly
 * (rather than always reading `WEEK_LAYOUT`) so `changeWeekLayout` (Phase
 * 8) can diff an old and a new layout's day sets without mutating global
 * state to do it; `dayOrder()` below is the convenience wrapper every
 * other call site already uses.
 */
function dayOrderForLayout(layout) {
	switch (layout) {
		case 'sun-sat':
			return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
		case 'mon-sun':
			return ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
		default:
			return ['mon', 'tue', 'wed', 'thu', 'fri'];
	}
}

/** Reads the current `WEEK_LAYOUT`. See `dayOrderForLayout` for why the layout-parameterized version exists separately. */
function dayOrder() {
	return dayOrderForLayout(WEEK_LAYOUT);
}

/**
 * Days from the week's stored Monday to `dayKey`, for `layout` — see the
 * plan's "Week span is derived, never stored" design decision. `sun` is
 * `-1` under `sun-sat` (the Sunday just before that Monday) and `+6` under
 * `mon-sun` (the Sunday that ends it); `sat` is `+5` under both seven-day
 * layouts, since Saturday sits in the same place relative to Monday either
 * way. Same layout-parameter split as `dayOrderForLayout`/`dayOrder`.
 */
function dayOffsetForLayout(dayKey, layout) {
	const table = {
		'mon-fri': { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4 },
		'sun-sat': { sun: -1, mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5 },
		'mon-sun': { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 },
	};
	return (table[layout] || table['mon-fri'])[dayKey];
}

/** Reads the current `WEEK_LAYOUT`. See `dayOffsetForLayout` for why the layout-parameterized version exists separately. */
function dayOffset(dayKey) {
	return dayOffsetForLayout(dayKey, WEEK_LAYOUT);
}

/**
 * The first and last calendar date (UTC midnight Date) `week` spans under
 * the current `WEEK_LAYOUT`, derived from `week.monday` and `dayOrder()` —
 * never stored on the week itself.
 *
 * `start` is the single definition of where a week begins, shared by the
 * board's first day card, the live week label, and the archive heading, so
 * the three cannot disagree: it is the Monday under `mon-fri`/`mon-sun` and
 * the Sunday before it under `sun-sat`. Readers that need the Monday back
 * out of a serialized `MM.DD - MM.DD` range normalize for that — see
 * `resolveMonday` above and `weekHeadingMonday` below. `week.monday` itself
 * remains the stored anchor in every layout and is still what week numbers
 * are computed from, so no stored data changes when the layout does.
 */
function weekSpan(week) {
	const monday = parseIsoDate(week.monday);
	const order = dayOrder();
	return {
		start: addDays(monday, dayOffset(order[0])),
		end: addDays(monday, dayOffset(order[order.length - 1])),
	};
}

/**
 * Tag color presets, sourced from the vault's own Highlightr palette
 * (.obsidian/plugins/highlightr-plugin/data.json "highlighters"), so a new
 * tag's color options line up with colors already used elsewhere in the
 * vault instead of introducing an unrelated palette.
 */
const PRESET_TAG_COLORS = [
	{ name: 'Yellow', color: '#9E843E' },
	{ name: 'Red', color: '#5E2222' },
	{ name: 'Blue', color: '#2C4670' },
	{ name: 'Green', color: '#325C32' },
	{ name: 'Purple', color: '#573885' },
	{ name: 'Orange', color: '#A15A16' },
];

/** Builds the swatch list for `CreateLabelModal`: the Highlightr presets first, then any already-used tag colors not already covered. Deduped case-insensitively: `<input type="color">` always reports lowercase hex, so a tag saved from an uppercase preset comes back as a different string for the same color. */
function buildColorPresetList(existingTags) {
	const seen = new Set();
	const list = [];
	for (const preset of PRESET_TAG_COLORS) {
		const key = preset.color.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		list.push({ color: preset.color, label: preset.name });
	}
	for (const tag of existingTags || []) {
		if (!tag.color) continue;
		const key = tag.color.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		list.push({ color: tag.color, label: tag.name });
	}
	return list;
}

/** What an event without a category is called. Not stored: it is the absence of a `categoryId`, and it takes the theme's accent color. */
const DEFAULT_CATEGORY_NAME = 'Default Category';
const DEFAULT_CATEGORY = Object.freeze({ id: null, name: DEFAULT_CATEGORY_NAME, color: null });

/** Paints `el` with a label color, or with the theme accent for `null` (a category that follows the theme, see `resolveCategory`). */
function applyLabelBackground(el, color) {
	el.style.backgroundColor = color || 'var(--interactive-accent)';
}

/**
 * The theme's accent color as "#rrggbb", the only form `<input type="color">`
 * accepts. A theme can define the accent in any CSS color syntax, so it is
 * painted onto one canvas pixel and read back rather than parsed.
 */
function resolveAccentHex() {
	const probe = document.body.createDiv();
	applyLabelBackground(probe, null);
	const css = getComputedStyle(probe).backgroundColor;
	probe.remove();
	const canvas = document.createElement('canvas');
	canvas.width = 1;
	canvas.height = 1;
	const pen = canvas.getContext('2d');
	pen.fillStyle = css;
	pen.fillRect(0, 0, 1, 1);
	const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
	return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------------------
// serializer: builds markdown week blocks from the data model.
// ---------------------------------------------------------------------------

/** The tag a task shows and exports: a Subtask's own, and none for a Main Task, which can't be checked off and so has nothing for a tag to count. Read this instead of `item.tagId` wherever a tag is displayed or written out. */
function taskTagId(item) {
	return item.type === 'sub' ? item.tagId || null : null;
}

function tagNameFor(tagId, tags) {
	if (!tagId) return null;
	const tag = (tags || []).find((t) => t.id === tagId);
	return tag ? tag.name : null;
}

/** Fills a <select> with its "+ Create …" and "none" options pinned, then one option per item. Only `bindLabelSelect` calls this. */
function populateLabelSelect(selectEl, items, selectedId, { createText, noneText }) {
	selectEl.innerHTML = '';
	const createOpt = document.createElement('option');
	createOpt.value = '__create__';
	createOpt.textContent = createText;
	selectEl.appendChild(createOpt);

	const noneOpt = document.createElement('option');
	noneOpt.value = '';
	noneOpt.textContent = noneText;
	selectEl.appendChild(noneOpt);

	for (const item of items || []) {
		const opt = document.createElement('option');
		opt.value = item.id;
		opt.textContent = item.name;
		selectEl.appendChild(opt);
	}
	selectEl.value = selectedId || '';
}

/** Tints a label <select> with the selected item's color (left border + faint background), or clears the tint when nothing with a color is selected. */
function applyLabelSelectColor(selectEl, item) {
	if (item && item.color) {
		selectEl.style.borderLeft = `4px solid ${item.color}`;
		selectEl.style.backgroundColor = `${item.color}26`;
	} else {
		selectEl.style.borderLeft = '';
		selectEl.style.backgroundColor = '';
	}
}

/**
 * Wires a <select> of named, colored labels: fills it, tints it, opens the
 * create modal on "+ Create …", and reports every real choice. The one
 * definition of that behavior for every tag and category dropdown.
 *
 * - `getItems()` / `getSelectedId()`: read fresh on every refresh, so a
 *   label created elsewhere is picked up.
 * - `openCreate(onCreated)`: opens the create modal and calls
 *   `onCreated(item)`, with `null` when the name was refused.
 * - `onSelect(id, { created })`: `id` is `null` for the "none" option.
 *
 * The previous choice is put back as soon as "+ Create …" is picked, so
 * cancelling the modal, or having a name refused, leaves it untouched.
 *
 * Returns `refresh`, for a caller that changes the selection itself.
 */
function bindLabelSelect(selectEl, { getItems, getSelectedId, createText, noneText, openCreate, onSelect }) {
	const refresh = () => {
		const items = getItems() || [];
		const selectedId = getSelectedId();
		populateLabelSelect(selectEl, items, selectedId, { createText, noneText });
		applyLabelSelectColor(selectEl, items.find((item) => item.id === selectedId));
	};
	refresh();
	selectEl.addEventListener('change', () => {
		if (selectEl.value === '__create__') {
			selectEl.value = getSelectedId() || '';
			openCreate((item) => {
				if (item) onSelect(item.id, { created: true });
				refresh();
			});
			return;
		}
		onSelect(selectEl.value || null, { created: false });
		refresh();
	});
	return refresh;
}

/** `bindLabelSelect` for tags, shared by the Task Menu row, Add Task, and Task Details. */
function bindTagSelect(selectEl, plugin, { getSelectedId, onSelect }) {
	return bindLabelSelect(selectEl, {
		getItems: () => plugin.data.tags,
		getSelectedId,
		createText: '+ Create Tag',
		noneText: '— No Tag —',
		openCreate: (onCreated) => {
			new CreateLabelModal(plugin.app, {
				presets: buildColorPresetList(plugin.data.tags),
				onSubmit: ({ name, color }) => onCreated(plugin.createOrRestoreTag(name, color)),
			}).open();
		},
		onSelect,
	});
}

/** `bindLabelSelect` for calendar categories, used by the event modal. The swatches offer the theme's own color first, and never a color that only a tag uses: tags and categories are independent lists. */
function bindCategorySelect(selectEl, plugin, { getSelectedId, onSelect }) {
	return bindLabelSelect(selectEl, {
		getItems: () => plugin.data.categories,
		getSelectedId,
		createText: '+ Create Category',
		noneText: `— ${DEFAULT_CATEGORY_NAME} —`,
		openCreate: (onCreated) => {
			new CreateLabelModal(plugin.app, {
				title: 'Create Category',
				noun: 'category',
				presets: [{ color: null, label: 'Default' }, ...buildColorPresetList(plugin.data.categories)],
				onSubmit: ({ name, color }) => onCreated(plugin.createCategory(name, color)),
			}).open();
		},
		onSelect,
	});
}

/**
 * Phase 5: normalizes a proposed tag name by uppercasing the first letter
 * of each whitespace-separated word and leaving the rest of that word as
 * typed — "leetcode" becomes "Leetcode"; "LeetCode" stays "LeetCode".
 * Applied only where a tag name is created or restored (see
 * `WorkDashboardPlugin#createOrRestoreTag`); an already-saved tag's name
 * is never rewritten by this.
 */
function normalizeTagName(name) {
	return (name || '')
		.split(' ')
		.map((word) => (word.length ? word[0].toUpperCase() + word.slice(1) : word))
		.join(' ');
}

/**
 * Phase 5: case-insensitive tag lookup across both the active `tags` list
 * and the `retiredTags` archive (deleted tags, kept only so their
 * historical completion events still resolve to a name and color — see
 * `WorkDashboardPlugin#deleteTag`). Returns `{ tag, source: 'active' |
 * 'retired' }`, or `null` if no tag with that name exists in either list.
 */
function findTagByName(data, name) {
	const lower = (name || '').trim().toLowerCase();
	if (!lower) return null;
	const active = (data.tags || []).find((t) => t.name.toLowerCase() === lower);
	if (active) return { tag: active, source: 'active' };
	const retired = (data.retiredTags || []).find((t) => t.name.toLowerCase() === lower);
	if (retired) return { tag: retired, source: 'retired' };
	return null;
}

/**
 * Builds "MM.DD - MM.DD (Week N/D)[ - note]" from a week's monday+note, no
 * leading dash. Both ends of the range come from `weekSpan(week)`, so the
 * label always names the same first and last day the board shows. Week
 * numbers still come from `isoWeekInfo(week.monday)`, which is layout-
 * independent by design.
 */
function weekRangeLabel(week) {
	const monday = parseIsoDate(week.monday);
	const { start, end } = weekSpan(week);
	const { isoYear, week: isoWeek } = isoWeekInfo(monday);
	const weeksDenom = isoWeeksInYear(isoYear);
	const range = `${formatMonthDay(start)} - ${formatMonthDay(end)}`;
	const label = `${range} (Week ${isoWeek}/${weeksDenom})`;
	return week.note ? `${label} - ${week.note}` : label;
}

/** Builds "- MM.DD - MM.DD (Week N/D)[ - note]" from a week's monday+note. */
function serializeHeaderLine(week) {
	return `- ${weekRangeLabel(week)}`;
}

/** Builds the day-marker line plus one line per item, tab-indented. */
function serializeDayBlock(dayKey, items, tags) {
	const info = DAY_INFO[dayKey];
	if (!info) throw new Error(`serializeDayBlock: unknown day key "${dayKey}"`);
	const lines = [`\t- <mark style="background: ${info.color};">${info.name}</mark>`];
	for (const item of items || []) {
		const tabs = '\t'.repeat(item.indent + 2);
		const prefix = item.type === 'sub' ? `- [${item.done ? 'x' : ' '}] ` : '- ';
		const tagName = tagNameFor(taskTagId(item), tags);
		const tagSuffix = tagName ? ` (${tagName})` : '';
		// Phase 4: a Shift+Enter line break inside one task's text is a
		// literal '\n' in memory (see TaskMenuModal's auto-growing
		// textarea). Written raw it would start a second, un-prefixed
		// archive line and break `ITEM_RE`/`importWeekBlock`'s one-line-
		// per-item assumption. Encoding it as an inline '<br>' keeps the
		// whole item on one physical line -- the same idiom this function
		// already uses for the day marker's `<mark>` above.
		const encodedText = (item.text || '').replace(/\n/g, '<br>');
		lines.push(`${tabs}${prefix}${encodedText}${tagSuffix}`);
		// Phase 6: an optional description rides along as one or more
		// continuation lines right after the item's own line. A
		// multi-line description (the field is a textarea) becomes one
		// line per line.
		//
		// Phase 11 follow-up: those lines no longer carry a `> ` prefix.
		// Obsidian renders a `> ` line as a blockquote, accent bar down
		// the left edge and all, which reads as a quotation rather than
		// as part of the task. They are now indentation only, padded by
		// one space per character of the list marker in front of the
		// item's own text (`- ` for a Main Task, `- [ ] ` for a
		// subtask).
		//
		// A subtask's description keeps the subtask's own tabs, so it
		// lands exactly under that subtask's text. A Main Task's takes
		// one tab more than the Main Task itself -- owner-chosen, after
		// seeing both in a real archive note: a Main Task's line is
		// short and its description reads better set in at the depth
		// its subtasks occupy than hanging just two spaces off the
		// bullet.
		//
		// Nothing is lost on import under either depth -- `ITEM_RE`
		// requires `- ` *immediately* after the tabs, so a line with
		// spaces in between cannot be read as a task (see
		// `DESCRIPTION_RE`, which matches on the spaces and attaches to
		// the preceding item rather than counting tabs), and an
		// indented line directly under a paragraph cannot open an
		// indented code block either.
		if (item.description) {
			const descTabs = item.type === 'sub' ? tabs : `${tabs}\t`;
			const descPad = ' '.repeat(prefix.length);
			for (const descLine of item.description.split('\n')) {
				lines.push(`${descTabs}${descPad}${descLine}`);
			}
		}
	}
	return lines.join('\n');
}

/** Builds the full header line + five day blocks for one week, newline-joined. */
function serializeWeek(week, tags) {
	const lines = [serializeHeaderLine(week)];
	for (const dayKey of dayOrder()) {
		lines.push(serializeDayBlock(dayKey, (week.days || {})[dayKey] || [], tags));
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// importer: parses markdown week blocks back into the data model.
// ---------------------------------------------------------------------------

const HEADER_RE = /^- (\d{2})\.(\d{2}) - (\d{2})\.(\d{2}) \(Week (\d+)\/(\d+)\)(?: - (.+))?$/;
const DAY_MARKER_RE = /^\t- <mark style="background: (#[0-9A-Fa-f]{6});">(\w+)<\/mark>$/;
const ITEM_RE = /^(\t+)- (?:\[([ xXoO])\] (.*)|(.*))$/;
// Phase 6, reshaped in the Phase 11 follow-up: a description
// continuation line is the item's own tabs, then at least two spaces of
// padding, then the text (see `serializeDayBlock` for why the padding is
// what it is). The spaces are what keep this out of `ITEM_RE`'s way,
// since that pattern requires `- ` *immediately* after the tabs.
const DESCRIPTION_RE = /^(\t+)( {2,})(.*)$/;
// The `> `-prefixed shape every description written before that change
// carries. Read on import, never written again, so archive entries
// already in the note keep round-tripping.
const DESCRIPTION_LEGACY_RE = /^(\t+)> (.*)$/;

let idCounter = 0;
function nextId(prefix) {
	idCounter += 1;
	return `${prefix}${idCounter}`;
}

/**
 * Parses one week block (header line followed by five day blocks, each line
 * a separate array entry with no surrounding blank lines) into the week data
 * model shape used by data.json. `anchorDate` disambiguates the header's
 * year-less Monday against candidate years (see resolveMonday above).
 *
 * `tags` (existing tag list) is used only to recognize a trailing "(Name)"
 * on a Subtask as a tag reference; any other trailing parens are left as
 * plain text.
 */
function importWeekBlock(lines, tags, anchorDate) {
	if (!lines.length) throw new Error('importWeekBlock: empty block');

	const headerMatch = lines[0].match(HEADER_RE);
	if (!headerMatch) {
		throw new Error(`importWeekBlock: header line did not match expected format: "${lines[0]}"`);
	}
	const [, mm, dd, , , weekStr, denomStr, note] = headerMatch;
	const isoWeek = Number(weekStr);
	const weeksDenom = Number(denomStr);
	const monday = resolveMonday(Number(mm), Number(dd), isoWeek, weeksDenom, anchorDate);

	const days = {};
	let currentDayKey = null;

	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		const dayMatch = line.match(DAY_MARKER_RE);
		if (dayMatch) {
			const dayKey = NAME_TO_KEY[dayMatch[2]];
			if (!dayKey) throw new Error(`importWeekBlock: unrecognized day name "${dayMatch[2]}" on line ${i}`);
			currentDayKey = dayKey;
			days[currentDayKey] = [];
			continue;
		}

		if (currentDayKey === null) {
			throw new Error(`importWeekBlock: item line found before any day marker: "${line}"`);
		}

		// Phase 6: a description continuation line attaches to whatever
		// item was most recently pushed onto the current day -- the same
		// "most recent" relationship the serializer wrote it under.
		// Checked before `ITEM_RE` since neither description shape can
		// match that pattern anyway, but checking it first keeps the
		// line kinds visually separate in this loop. Both shapes are
		// accepted: the padded one this version writes, and the older
		// `> ` one already sitting in existing archive entries.
		const legacyDescMatch = line.match(DESCRIPTION_LEGACY_RE);
		const paddedDescMatch = legacyDescMatch ? null : line.match(DESCRIPTION_RE);
		if (legacyDescMatch || paddedDescMatch) {
			const dayItems = days[currentDayKey];
			const lastItem = dayItems.length ? dayItems[dayItems.length - 1] : null;
			if (!lastItem) {
				throw new Error(`importWeekBlock: description line found with no preceding item on line ${i}: "${line}"`);
			}
			let descLine;
			if (legacyDescMatch) {
				descLine = legacyDescMatch[2];
			} else {
				// Strips exactly the padding the serializer would have
				// written for *this* item -- two spaces under a Main
				// task, six under a subtask -- and keeps anything past
				// it, so a description line that itself begins with
				// spaces survives the round trip instead of having them
				// absorbed into the padding.
				const padWidth = lastItem.type === 'sub' ? 6 : 2;
				const padded = paddedDescMatch[2];
				const extra = padded.length > padWidth ? ' '.repeat(padded.length - padWidth) : '';
				descLine = `${extra}${paddedDescMatch[3]}`;
			}
			lastItem.description = lastItem.description ? `${lastItem.description}\n${descLine}` : descLine;
			continue;
		}

		// A description whose own text contains a blank line serializes
		// to a padding-only line, which anything that trims trailing
		// whitespace (an external formatter, a careless edit) will
		// flatten to an empty string. Read as that description's blank
		// line rather than as a parse error -- but only while a
		// description is actually in progress, so a stray blank line
		// anywhere else still fails loudly as it always has.
		if (!line.trim()) {
			const dayItems = days[currentDayKey];
			const lastItem = dayItems.length ? dayItems[dayItems.length - 1] : null;
			if (lastItem && lastItem.description !== undefined) {
				lastItem.description = `${lastItem.description}\n`;
				continue;
			}
		}

		const itemMatch = line.match(ITEM_RE);
		if (!itemMatch) {
			throw new Error(`importWeekBlock: line ${i} did not match item format: "${line}"`);
		}
		const [, tabs, checkbox, checkedText, plainText] = itemMatch;
		const indent = tabs.length - 2;
		if (indent < 0) {
			throw new Error(`importWeekBlock: item on line ${i} has indent below the main level: "${line}"`);
		}

		const isSub = checkbox !== undefined;
		let text = isSub ? checkedText : plainText;

		let tagId = null;
		// Only a Subtask carries a tag, so on a Main Task a trailing
		// "(Name)" is part of its title and stays there.
		const tagMatch = isSub ? text.match(/^(.*) \(([^()]+)\)$/) : null;
		if (tagMatch) {
			const existingTag = (tags || []).find((t) => t.name === tagMatch[2]);
			if (existingTag) {
				text = tagMatch[1];
				tagId = existingTag.id;
			}
		}

		// Phase 4: decode the archive's '<br>' line-break encoding back
		// into the in-memory '\n' the Task Menu's textarea and the
		// board's `white-space: pre-wrap` rendering both expect. Run
		// after the tag-suffix regex above, which needs the line to
		// still be exactly one physical line (no real '\n') while its
		// un-anchored '.' runs.
		text = text.replace(/<br>/g, '\n');

		days[currentDayKey].push({
			id: nextId('i'),
			text,
			type: isSub ? 'sub' : 'main',
			indent,
			...(isSub ? { done: checkbox.toLowerCase() === 'x' } : {}),
			tagId,
		});
	}

	return {
		monday: formatIsoDate(monday),
		note: note || '',
		days,
	};
}

// ---------------------------------------------------------------------------
// week skeleton: blank next-week template, matching the dashboard note's
// pre-existing pattern (Meeting(s) + SCRUM, Todo + one empty subtask, Friday's variant).
// Used both for first-run default data and by Roll Week (Phase 7) to build
// the fresh next-week block.
// ---------------------------------------------------------------------------

function blankDayItems(dayKey) {
	const meetingLabel = dayKey === 'fri' ? 'Meeting:' : 'Meeting(s):';
	const meetingSub = dayKey === 'fri' ? '1. Teams SCRUM Update' : '12:30 -> SCRUM';
	return [
		{ id: nextId('i'), text: meetingLabel, type: 'main', indent: 0, tagId: null },
		{ id: nextId('i'), text: meetingSub, type: 'sub', indent: 1, done: false, tagId: null },
		{ id: nextId('i'), text: 'Todo:', type: 'main', indent: 0, tagId: null },
		{ id: nextId('i'), text: '', type: 'sub', indent: 1, done: false, tagId: null },
	];
}

/** Builds a blank week data object for `monday` (a UTC Date), optionally with a note. */
function blankWeekSkeleton(monday, note) {
	const days = {};
	for (const dayKey of dayOrder()) days[dayKey] = blankDayItems(dayKey);
	return { monday: formatIsoDate(monday), note: note || '', days };
}

/**
 * Session C, Phase 8: copies `items` for storage inside a template,
 * stripping `id` and `done` — both are regenerated at apply time
 * (Phase 10), and keeping templates small is the only mitigation the
 * plan's measured-analysis section called for: `data.json` is rewritten
 * whole on every debounced save, and `id`/`done` are the two fields a
 * saved week carries that a template has no use for.
 */
function stripItemsForTemplate(items) {
	return (items || []).map((item) => {
		const copy = { text: item.text, type: item.type, indent: item.indent, tagId: item.tagId };
		if (item.description) copy.description = item.description;
		return copy;
	});
}

/** Builds the `days` object of a new template from a live week: same `dayOrder()` keys, items passed through `stripItemsForTemplate`. */
function buildTemplateDaysFromWeek(week) {
	const days = {};
	for (const dayKey of dayOrder()) {
		days[dayKey] = stripItemsForTemplate((week.days || {})[dayKey] || []);
	}
	return days;
}

/**
 * Session C, Phase 10: the inverse of `stripItemsForTemplate` — turns one
 * day of stored template items back into live items. Every item gets a
 * fresh `id` (ids are regenerated at apply time, never stored, so
 * applying the same template twice can never produce two items sharing
 * an id) and every subtask gets `done: false`, so a template can never
 * apply a day that starts out checked.
 */
function instantiateTemplateItems(items) {
	return (items || []).map((item) => {
		const live = {
			id: nextId('i'),
			text: item.text,
			type: item.type,
			indent: item.indent,
			tagId: item.tagId || null,
		};
		if (item.type === 'sub') live.done = false;
		if (item.description) live.description = item.description;
		return live;
	});
}

/** Builds a full week object for `monday` from `template`, in exactly the shape `blankWeekSkeleton` returns — so Roll Week can swap one for the other without any other code knowing which it got. */
function weekFromTemplate(template, monday) {
	const days = {};
	for (const dayKey of dayOrder()) {
		days[dayKey] = instantiateTemplateItems((template.days || {})[dayKey] || []);
	}
	return { monday: formatIsoDate(monday), note: template.note || '', days };
}

// Bumped to 3 by the settings tab: adds the `settings` object below. A v2
// (or v1) file's `Object.assign(buildDefaultData(), loaded)` merge in
// `onload` already fills the missing `settings` key from the default, so
// there is no separate migration function to maintain — same convention
// the v1-to-v2 bump used for `completions`/`retiredTags`/`heatmap`.
//
// Bumped to 4 when `newNoteFolder` was added to `settings`. That merge
// above only backfills a `settings` key that is *entirely absent*, which
// is not this case — a v3 file already has a `settings` object, just
// without this new key inside it. `onload` now additionally re-merges
// `buildDefaultData().settings` under whatever `settings` already loaded,
// specifically so an existing settings object gains new keys without
// needing a bump-specific migration function every time one is added.
//
// Bumped to 5 when `taskMenuWidth`/`taskMenuHeight` were added, for the
// same reason and through the same existing re-merge — no new migration
// function needed here either.
//
// Bumped to 6 for Phase 6's optional per-item `description` field and
// Phase 4's `settings.defaultTaskType` — both self-migrate through the
// same `Object.assign` merges (an absent `description` key is simply
// `undefined` on an old item; an absent `defaultTaskType` falls back to
// the default-settings re-merge), so this bump is a version marker, not
// a functional requirement.
//
// Bumped to 7 (Session C, Phase 8) for the new top-level `templates`
// array and `settings.defaultTemplateId`. Both self-migrate the same
// way: `onload`'s `Object.assign(buildDefaultData(), loaded)` backfills
// an entirely-absent `templates` key, and the existing settings re-merge
// backfills `defaultTemplateId` into a settings object that already
// exists on disk — no new migration function needed for either.
//
// Bumped to 8 for `lastSaved`, the cross-device sync guard.
//
// Bumped to 9 for the top-level `categories` array and the optional
// per-event `categoryId`. Both self-migrate: the same `Object.assign` merge
// backfills an absent `categories`, and an event with no `categoryId` is in
// the Default Category.
const SCHEMA_VERSION = 9;

/** Builds the first-run default data.json shape: this week and next week, both blank skeletons, plus the heatmap's completion log, retired-tag archive, and settings. */
function buildDefaultData() {
	const thisMonday = mondayOfDate(new Date());
	const nextMonday = addDays(thisMonday, 7);
	return {
		schemaVersion: SCHEMA_VERSION,
		lastSaved: 0,
		imported: false,
		tags: [],
		events: {},
		// Calendar event categories, `{ id, name, color }` like a tag but a
		// separate list. A `null` color follows the theme's accent.
		categories: [],
		thisWeek: blankWeekSkeleton(thisMonday, ''),
		nextWeek: blankWeekSkeleton(nextMonday, ''),
		undo: null,
		completions: [],
		retiredTags: [],
		heatmap: { enabledTagIds: null, colorScheme: 'lime' },
		// Session C, Phase 8: a saveable library of reusable weeks (see
		// `WorkDashboardPlugin#saveWeekAsTemplate`). Each entry's own
		// `days` items carry no `id`/`done` — see
		// `stripItemsForTemplate` — so this array stays small
		// regardless of how many templates accumulate.
		templates: [],
		// Phase 2: replaces the three compile-time constants above. Empty
		// strings/null are deliberate — an unset path must read as "not
		// configured", never silently fall back to the 0.2.0 vault-specific
		// default path, which would be wrong in every vault but the one
		// this plugin originally shipped in.
		settings: {
			dashboardNotePath: '',
			archiveNotePath: '',
			archiveBaseYear: null,
			weekLayout: 'mon-fri',
			startDate: null,
			// Where `PathChangeModal`'s "Create note here" creates a new
			// note when a configured path doesn't exist yet — empty means
			// the vault root, the same convention Obsidian's own "Default
			// location for new notes" setting uses for "Vault folder".
			newNoteFolder: '',
			// Task Menu's own last-saved size in pixels, set only once the
			// owner actually drags a resize handle (see `TaskMenuModal`).
			// `null` means "never resized" — leave Obsidian's own default
			// modal sizing (the `.work-tm-modal` CSS rule) alone, rather
			// than writing a size no one chose.
			taskMenuWidth: null,
			taskMenuHeight: null,
			// Which type Add Task preselects.
			defaultTaskType: 'main',
			// Session C, Phase 8: which template Roll Week's new Next
			// Week uses instead of `blankWeekSkeleton` (wired in
			// Phase 10) and which Select as Default preselects. `null`
			// until Phase 10's Select as Default writes it — no template
			// is the default on a fresh install or an upgraded one.
			defaultTemplateId: null,
		},
		// `idsDeduped` is deliberately absent here. It guards the one-time
		// scan in `dedupeItemIds`, and Object.assign(buildDefaultData(),
		// loaded) only takes a default when `loaded` lacks the key — an
		// existing v1 file on disk needs that scan to run at least once, so
		// the default must not pre-seed it true and skip the scan. A truly
		// fresh install still just pays for one trivial no-op scan before
		// the flag is set, which is fine.
	};
}

/** Today's date as "YYYY-MM-DD" in the local timezone (dates in data.json are also local-date, not UTC-shifted). */
function todayIsoDateLocal() {
	const now = new Date();
	return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

// ---------------------------------------------------------------------------
// archive entry builder (Roll Week): serializes a finished week into the
// archive note's heading shape and finds where to insert it. Kept pure
// (string in, string out) so it is testable without touching the vault.
// ---------------------------------------------------------------------------

/**
 * Builds "### Week N - MM.DD - MM.DD[ - note]", no weeks-in-year
 * denominator (the archive heading format, distinct from the live week
 * label). Both ends come from `weekSpan(week)`, matching `weekRangeLabel`
 * above, so a rolled week's heading names the same days its board did.
 */
function archiveWeekHeading(week) {
	const monday = parseIsoDate(week.monday);
	const { start, end } = weekSpan(week);
	const { week: isoWeek } = isoWeekInfo(monday);
	const range = `${formatMonthDay(start)} - ${formatMonthDay(end)}`;
	const base = `### Week ${isoWeek} - ${range}`;
	return week.note ? `${base} - ${week.note}` : base;
}

/** Strips exactly one leading tab from every line, matching the archive's one-tab-shallower body convention (see PLAN.md Phase 3 deviation). */
function deindentOneTab(text) {
	return text
		.split('\n')
		.map((line) => (line.startsWith('\t') ? line.slice(1) : line))
		.join('\n');
}

/** Builds the five de-indented day blocks (no header bullet; the archive heading line replaces it). */
function serializeWeekBodyForArchive(week, tags) {
	const lines = [];
	for (const dayKey of dayOrder()) {
		lines.push(serializeDayBlock(dayKey, (week.days || {})[dayKey] || [], tags));
	}
	return deindentOneTab(lines.join('\n'));
}

/** Builds the full "### Week ..." heading plus body for one archived week. */
function buildArchiveEntry(week, tags) {
	return `${archiveWeekHeading(week)}\n${serializeWeekBodyForArchive(week, tags)}`;
}

/**
 * Matches a fenced ```work-archive ... ``` code block anywhere in a note's
 * text, across any number of lines (the fence is always empty — the live
 * widget renders into it, nothing is ever written inside it on disk).
 */
const ARCHIVE_FENCE_RE = /```work-archive\r?\n[\s\S]*?```/;

/**
 * Index just past the end of the note's `work-archive` fence, or null if
 * the note has no such fence. Used as the anchor for "no month/year
 * structure exists yet" in `insertArchiveEntry`, instead of a blind search
 * for the first `## ` heading at any level.
 *
 * A blind `## ` search is only safe when every level-2 heading in the note
 * is a month name, which holds for a dedicated archive note but not when
 * the dashboard and archive notes are the **same** note (an edge case the
 * settings tab warns about but does not forbid): `## This Week - Work
 * List` and `## Backlog x Free Time Logistics` are also `## ` headings,
 * and a blind search would insert the very first archived month's block
 * above them instead of after the `work-archive` fence where the widget
 * itself renders. Anchoring on the fence's own position is correct in
 * both cases and does not need to know the note is shared.
 */
function archiveFenceEnd(noteText) {
	const match = noteText.match(ARCHIVE_FENCE_RE);
	return match ? match.index + match[0].length : null;
}

// ---------------------------------------------------------------------------
// Phase 3: fence scaffolds for auto-populating an empty dashboard or archive
// note. The heading text carries nothing vault-specific, so it is safe to
// ship to strangers. These are pure string builders; the write-safety and
// branch-selection logic that calls them lives on the plugin class below,
// next to `applySettings`/`archiveFileReady`/`dashboardFileReady`.
// ---------------------------------------------------------------------------

/** One { heading, fenceId } pair per dashboard-role fence, in the fixed render order. */
const DASHBOARD_FENCE_SECTIONS = [
	{ heading: '## Calendar', fenceId: 'work-calendar' },
	{ heading: '## This Week - Work List', fenceId: 'work-week' },
	{ heading: '### NEXT Week Todo:', fenceId: 'work-week-next' },
	{ heading: '## Todo Heatmap', fenceId: 'work-heatmap' },
];

/**
 * The archive fence's heading text and level depend on whether the note
 * also plays the dashboard role: `##`, matching the dashboard's own
 * heading level, when the two roles share one note (see
 * `TEST-shared-note.md`); `#`, the level the archive navigator has always
 * been documented under, for a dedicated archive note.
 */
function archiveFenceSection(isShared) {
	return {
		heading: isShared ? '## Todo Archive History' : '# Todo Archive History',
		fenceId: 'work-archive',
	};
}

/** Renders one { heading, fenceId } pair as "<heading>\n\n```<fenceId>\n```". */
function renderFenceSection(section) {
	return `${section.heading}\n\n\`\`\`${section.fenceId}\n\`\`\``;
}

/**
 * Builds scaffold text for the fences in `fenceIds` (any subset of the five
 * fence ids), always in the fixed order calendar / week / next / heatmap /
 * archive, with the archive fence last. That ordering is load-bearing in
 * the shared-note case: `insertArchiveEntry`'s "no month heading yet"
 * fallback anchors on `archiveFenceEnd`, so a rolled week accumulates below
 * the dashboard's own headings only when the archive fence is the last
 * thing in the note, never the first.
 */
function buildNoteScaffold(fenceIds, isShared) {
	const sections = DASHBOARD_FENCE_SECTIONS.filter((section) => fenceIds.includes(section.fenceId));
	if (fenceIds.includes('work-archive')) sections.push(archiveFenceSection(isShared));
	return sections.map(renderFenceSection).join('\n\n');
}

/** True if `noteText` already contains an opening ` ```<fenceId> ` fence anywhere. */
function hasFence(noteText, fenceId) {
	return noteText.includes('```' + fenceId);
}

/** The subset of `fenceIds` that `noteText` does not already have an opening fence for. */
function missingFences(noteText, fenceIds) {
	return fenceIds.filter((id) => !hasFence(noteText, id));
}

/**
 * The general form of `ARCHIVE_FENCE_RE`, usable for any fence id, not
 * just `work-archive`. Only `appendMissingFences` needs this: it has to
 * find where an *existing* fence starts so a newly-appended dashboard
 * section can be inserted before it when the archive-last ordering rule
 * requires that (see `appendMissingFences`'s own doc comment). Kept
 * separate from `ARCHIVE_FENCE_RE` rather than replacing it, since that
 * constant is already referenced elsewhere for the work-archive case
 * specifically and this generalization is Phase 3 append-only.
 */
function fenceRegex(fenceId) {
	return new RegExp('```' + fenceId + '\\r?\\n[\\s\\S]*?```');
}

/** Index where an existing ` ```<fenceId> ` fence begins in `noteText`, or null if it has none. */
function fenceStart(noteText, fenceId) {
	const match = noteText.match(fenceRegex(fenceId));
	return match ? match.index : null;
}

/**
 * Index where the archive *section* begins — the heading line directly
 * above the `work-archive` fence, not just the fence marker itself. The
 * heading's level differs between a dedicated archive note (`#`) and a
 * shared note (`##`), per `archiveFenceSection`, so both are matched.
 * Inserting before just the fence (via `fenceStart`) would wedge new
 * content between the archive heading and its own fence instead of
 * before the heading, which is the bug `appendMissingFences` hit in
 * Scenario 2 of the Phase 3/4 deviation below. Falls back to the fence's
 * own start when no matching heading line sits immediately above it
 * (e.g. the heading was deleted by hand but the fence stayed), so there
 * is always a defined insertion point.
 */
function archiveSectionStart(noteText) {
	const match = noteText.match(/(?:^|\n)#{1,2} Todo Archive History\n\n```work-archive\r?\n[\s\S]*?```/);
	if (match) {
		return match.index + (match[0].startsWith('\n') ? 1 : 0);
	}
	return fenceStart(noteText, 'work-archive');
}

/**
 * Inserts `week`'s archive entry into `noteText`, newest-first within its
 * month. Returns { text, rollover }. `rollover` is true when the week's
 * Monday falls after ARCHIVE_NOTE_YEAR, in which case the entry is filed
 * under a trailing "# <year>" section instead of the month structure above,
 * per the Phase 7 year-rollover rule.
 */
function insertArchiveEntry(noteText, week, tags) {
	const monday = parseIsoDate(week.monday);
	const year = monday.getUTCFullYear();
	const monthName = MONTH_NAMES[monday.getUTCMonth()];
	const entry = buildArchiveEntry(week, tags);
	const rollover = year > ARCHIVE_NOTE_YEAR;

	if (!rollover) {
		const monthHeading = `\n## ${monthName}\n`;
		const idx = noteText.indexOf(monthHeading);
		if (idx !== -1) {
			const insertAt = idx + monthHeading.length;
			return { text: noteText.slice(0, insertAt) + entry + '\n' + noteText.slice(insertAt), rollover: false };
		}
		// No month heading yet: a freshly rolled week is always the newest
		// entry in the note, so a new month heading goes at the very top of
		// the month/week structure — right after the work-archive fence,
		// wherever that fence actually sits in the note, ahead of every
		// existing month. Search for the first `## ` heading only from
		// that point forward (not from the start of the note) so a
		// dashboard heading above the fence is never mistaken for one.
		let workingText = noteText;
		let fenceEnd = archiveFenceEnd(workingText);
		if (fenceEnd === null) {
			// The fence itself is missing (deleted by hand, or a shared
			// note that never had one) — regenerate it at the end of the
			// note rather than falling back to the first `## ` heading
			// anywhere, which is what originally mistook a dashboard
			// heading for a month heading. Only the fence is regenerated
			// (no "# Todo Archive History" heading); it is the functional
			// anchor the widget renders into and Roll Week anchors on.
			const needsBreak = workingText.length > 0 && !workingText.endsWith('\n');
			workingText += `${needsBreak ? '\n' : ''}\n\`\`\`work-archive\n\`\`\`\n`;
			fenceEnd = archiveFenceEnd(workingText);
		}
		const firstMonthIdx = workingText.indexOf('\n## ', fenceEnd);
		const insertPoint = firstMonthIdx === -1 ? fenceEnd : firstMonthIdx;
		const block = `\n## ${monthName}\n${entry}\n`;
		return { text: workingText.slice(0, insertPoint) + block + workingText.slice(insertPoint), rollover: false };
	}

	const yearHeading = `\n# ${year}\n`;
	const yearIdx = noteText.indexOf(yearHeading);
	if (yearIdx !== -1) {
		const afterYear = yearIdx + yearHeading.length;
		const monthHeading = `\n## ${monthName}\n`;
		const monthIdx = noteText.indexOf(monthHeading, afterYear);
		if (monthIdx !== -1) {
			const insertAt = monthIdx + monthHeading.length;
			return { text: noteText.slice(0, insertAt) + entry + '\n' + noteText.slice(insertAt), rollover: true };
		}
		const block = `\n## ${monthName}\n${entry}\n`;
		return { text: noteText.slice(0, afterYear) + block + noteText.slice(afterYear), rollover: true };
	}
	const block = `\n# ${year}\n\n## ${monthName}\n${entry}\n`;
	return { text: `${noteText}\n${block}`, rollover: true };
}

// ---------------------------------------------------------------------------
// Phase 9: opt-in legacy archive import. Everything below is pure (string
// in, report or string out) so it is testable without touching the vault.
// Two commands only call into it (`dryRunLegacyImport`, `importLegacyArchive`
// on the plugin class, further down) — nothing in the settings tab or any
// fence triggers this, and nothing runs automatically on detecting a
// non-matching archive, per the plan's "commands only" rule. The plugin
// never rewrites what it can't confidently parse; see `analyzeLegacyArchive`'s
// doc comment for exactly what "confidently" means here.
// ---------------------------------------------------------------------------

/** A legacy week-bullet header line, tolerant of leading indent and of a trailing note joined by "-" or any other punctuation (the 14.01 feasibility sample includes "-> Sushi Kingdom", not just "- note"). Unlike `HEADER_RE`, this does not anchor the whole line with `$]` after the note group, so trailing punctuation variance in real data doesn't reject an otherwise-good header. */
const LEGACY_HEADER_RE = /^\s*-\s*(\d{2})\.(\d{2})\s*-\s*(\d{2})\.(\d{2})\s*\(Week\s*(\d+)\/(\d+)\)(?:\s*[-:]*\s*(.*))?$/;

/** A legacy item line: one or more leading tabs, then a bullet, optionally a checkbox. Same shape as `ITEM_RE`, just tolerant of extra space around the dash/brackets that the canonical serializer never produces but hand-edited legacy notes sometimes have. */
const LEGACY_ITEM_RE = /^(\t+)-\s*(?:\[([ xXoO])\]\s*(.*)|(.*))$/;

/** Number of leading tab characters on `line`. Legacy notes observed in the feasibility section use tabs for both shapes (`<mark>` and plain-text), so this is the one indentation unit this importer understands; a line indented with spaces instead of tabs simply won't register as "deeper" than its day marker and is reported as unparseable rather than guessed at. */
function tabIndentOf(line) {
	let n = 0;
	while (line[n] === '\t') n++;
	return n;
}

/**
 * Resolves a bullet line to a day key, whether it's the canonical
 * `<mark style="...">Monday</mark>` shape or either of the two legacy
 * shapes from the feasibility section: a plain-text day name, or the same
 * name wrapped in `**bold**`. Returns `null` for anything else (including
 * a week-header line, which never reduces to a bare day name). Matching
 * all three shapes through one function — strip the bullet dash, strip
 * `<mark>`/`</mark>`/`**`, look up what's left in `NAME_TO_KEY` — is
 * deliberately simpler than three separate regexes, since the thing that
 * actually varies between the shapes is markup around an otherwise
 * identical day name, not the name itself.
 */
function legacyDayKeyFromLine(line) {
	const bulletMatch = line.match(/^\t*-\s*(.*)$/);
	if (!bulletMatch) return null;
	const stripped = bulletMatch[1]
		.replace(/<mark[^>]*>/gi, '')
		.replace(/<\/mark>/gi, '')
		.replace(/\*\*/g, '')
		.trim();
	return NAME_TO_KEY[stripped] || null;
}

/** The HTML comment written immediately above every block `importLegacyArchive` actually converts, so a converted region is identifiable later and never mistaken for something the owner wrote by hand. */
function buildLegacyImportComment() {
	return `<!-- work-dashboard: auto-converted from legacy format by Work Dashboard's legacy importer on ${todayIsoDateLocal()} -->`;
}

/**
 * Scans `noteText` for legacy week-bullet blocks and classifies each one
 * `convertible` (parsed cleanly, a `week` object is ready to serialize) or
 * `partial` (a header line was found, but something after it didn't fit
 * the expected shape, so the *whole* block is left alone — this importer
 * never converts part of a week and leaves the rest). Every line that
 * isn't inside some block's own range — free prose, an image, a link, or
 * anything else interleaved between weeks per the feasibility section —
 * is counted in `outsideBlockLineCount` and is never touched by either
 * command, which is also why a block's own range stops at the first line
 * that doesn't fit: a block never swallows the prose that follows it.
 *
 * `tags` is carried through unchanged on the returned report so
 * `applyLegacyArchiveImport` can serialize with it later without a second
 * scan; `anchorDate` disambiguates each header's year-less Monday exactly
 * as `resolveMonday` already does for the canonical importer.
 */
function analyzeLegacyArchive(noteText, tags, anchorDate) {
	const lines = noteText.split('\n');
	const convertible = [];
	const partial = [];
	let outsideBlockLineCount = 0;
	let i = 0;

	while (i < lines.length) {
		const headerMatch = lines[i].match(LEGACY_HEADER_RE);
		if (!headerMatch) {
			outsideBlockLineCount++;
			i++;
			continue;
		}

		const blockStart = i;
		const days = {};
		let currentDayKey = null;
		let currentMarkerTabs = 0;
		let reason = null;
		let j = i + 1;

		while (j < lines.length) {
			const line = lines[j];
			if (line.trim() === '') {
				j++;
				continue;
			}
			if (/^#{1,6}\s/.test(line)) break; // a heading always ends the block
			if (LEGACY_HEADER_RE.test(line)) break; // the next week's header ends this one

			const dayKey = legacyDayKeyFromLine(line);
			if (dayKey) {
				if (days[dayKey]) {
					reason = `day "${dayKey}" appears twice in this block`;
					break;
				}
				currentDayKey = dayKey;
				currentMarkerTabs = tabIndentOf(line);
				days[currentDayKey] = [];
				j++;
				continue;
			}

			const itemMatch = line.match(LEGACY_ITEM_RE);
			if (itemMatch && currentDayKey && tabIndentOf(line) > currentMarkerTabs) {
				const [, tabs, checkbox, checkedText, plainText] = itemMatch;
				const indent = tabs.length - currentMarkerTabs - 1;
				const isSub = checkbox !== undefined;
				let text = isSub ? checkedText : plainText;
				let tagId = null;
				const tagMatch = isSub ? (text || '').match(/^(.*) \(([^()]+)\)$/) : null;
				if (tagMatch) {
					const existingTag = (tags || []).find((t) => t.name === tagMatch[2]);
					if (existingTag) {
						text = tagMatch[1];
						tagId = existingTag.id;
					}
				}
				days[currentDayKey].push({
					id: nextId('i'),
					text,
					type: isSub ? 'sub' : 'main',
					indent,
					...(isSub ? { done: checkbox.toLowerCase() === 'x' } : {}),
					tagId,
				});
				j++;
				continue;
			}

			// Doesn't fit the week-block shape at all: end the block here
			// without consuming this line, so it falls outside any block
			// on the next pass through the outer loop instead of being
			// swallowed into a week it isn't part of.
			break;
		}

		if (reason === null) {
			const [, mm, dd, , , weekStr, denomStr, note] = headerMatch;
			try {
				const monday = resolveMonday(Number(mm), Number(dd), Number(weekStr), Number(denomStr), anchorDate);
				convertible.push({
					startLine: blockStart,
					endLine: j,
					week: { monday: formatIsoDate(monday), note: (note || '').trim(), days },
				});
			} catch (err) {
				reason = `could not resolve a Monday for this header: ${err.message}`;
			}
		}

		if (reason !== null) {
			partial.push({ startLine: blockStart, endLine: j, reason, preview: lines.slice(blockStart, Math.min(j, blockStart + 3)).join(' / ') });
		}

		i = j;
	}

	return { convertible, partial, outsideBlockLineCount, totalLines: lines.length, tags };
}

/**
 * Applies `report`'s `convertible` blocks to `noteText`, replacing each
 * one in place with an explanatory comment plus the canonical
 * `### Week ...` heading and day blocks — reusing `buildArchiveEntry`, the
 * exact same heading+body builder Roll Week itself writes, so a converted
 * legacy week is byte-for-byte the same shape a freshly-rolled one would
 * be. `partial` blocks and everything `outsideBlockLineCount` counted are
 * never touched: only the line ranges listed in `convertible` are ever
 * replaced. Blocks are applied highest-line-number first so replacing one
 * never shifts the line numbers a later (in this loop, earlier-in-file)
 * replacement still needs.
 */
function applyLegacyArchiveImport(noteText, report) {
	const lines = noteText.split('\n');
	const sorted = [...report.convertible].sort((a, b) => b.startLine - a.startLine);
	for (const block of sorted) {
		const replacement = [buildLegacyImportComment(), buildArchiveEntry(block.week, report.tags)];
		lines.splice(block.startLine, block.endLine - block.startLine, ...replacement.join('\n').split('\n'));
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// board rendering: builds the 3-over-2 weekday card grid from a week's data.
// Shared by work-week (This Week, with toolbar) and work-week-next (board
// only). Checkbox clicks mutate the in-memory item and schedule a debounced
// save; they never trigger a re-render of the board (see PLAN.md Phase 10).
// ---------------------------------------------------------------------------

// Phase 4: `<br` is included so a line that still carries a literal '<br>'
// (the archive's line-break encoding, normally decoded back to '\n' by
// `importWeekBlock` before it ever reaches here) always takes the
// `MarkdownRenderer` branch below rather than displaying the tag
// literally as plain text.
const MARKDOWN_HINT_RE = /\[\[|\]\(|<mark|<br|`|\*\*/;

/** True if `text` contains markdown syntax expensive enough to need MarkdownRenderer. */
function needsMarkdownRender(text) {
	return MARKDOWN_HINT_RE.test(text || '');
}

/** Renders `text` into `el`: MarkdownRenderer only when markdown syntax is present, else plain textContent. Returns the render's promise in the first case. */
function renderItemText(el, text, plugin, ctx) {
	if (needsMarkdownRender(text)) {
		const child = new MarkdownRenderChild(el);
		ctx.addChild(child);
		// Phase 4: a task's own internal line break is stored in memory as
		// a plain '\n' (see TaskMenuModal's textarea). CommonMark treats a
		// single '\n' inside one paragraph as a soft break -- rendered as
		// a plain space -- so an explicit '<br>' is spliced in here to
		// force the same hard break the plain-text fast path below gets
		// for free from `.work-item-text`'s `white-space: pre-wrap`.
		const rendered = (text || '').replace(/\n/g, '<br>\n');
		return MarkdownRenderer.render(plugin.app, rendered, el, WORK_LIST_PATH, child);
	}
	el.setText(text || '');
	return undefined;
}

/** `text` without Highlightr's `<mark>` tags, for places that show a title as plain text. */
function stripHighlights(text) {
	return (text || '').replace(/<\/?mark\b[^>]*>/g, '');
}

/**
 * Appends a one-text-line-tall slot to a task row and returns it. The
 * checkbox, description glyph, and tag chip each sit in one, so on a task
 * whose text wraps they line up with its first line instead of the middle
 * of the block. The height comes from the row's own line box (see
 * `.work-item-first-line-slot` in styles.css), not a measured offset.
 * Shared by the live board, the Template Menu's read-only preview, and
 * calendar events.
 */
function createFirstLineSlot(rowEl) {
	return rowEl.createSpan({ cls: 'work-item-first-line-slot' });
}

/**
 * Renders a day's flat, indent-tagged item array as a nested <ul>, matching
 * tab depth to list nesting. A stack of <ul> elements tracks the currently
 * open list at each indent level; a stack of "last <li> seen at this level"
 * supplies the parent to descend into when indent increases.
 */
function renderDayItems(rootUl, items, tags, plugin, ctx) {
	const ulStack = [rootUl];
	const liAtLevel = [];

	for (const item of items || []) {
		const level = Math.max(0, item.indent || 0);

		while (ulStack.length > level + 1) ulStack.pop();
		while (ulStack.length < level + 1) {
			const parentLi = liAtLevel[ulStack.length - 1];
			if (!parentLi) break; // malformed indent jump; render at current depth rather than throw
			ulStack.push(parentLi.createEl('ul', { cls: 'work-item-list' }));
		}

		const ul = ulStack[ulStack.length - 1];
		const li = ul.createEl('li', { cls: `work-item-row work-item-${item.type}` });
		liAtLevel[ulStack.length - 1] = li;
		liAtLevel.length = ulStack.length;

		const row = li.createDiv({ cls: 'work-item-row-inner' });

		if (item.type === 'sub') {
			const checkbox = createFirstLineSlot(row).createEl('input', { cls: 'work-item-checkbox' });
			checkbox.type = 'checkbox';
			checkbox.checked = !!item.done;
			li.toggleClass('is-done', !!item.done);
			checkbox.addEventListener('change', () => {
				item.done = checkbox.checked;
				li.toggleClass('is-done', item.done);
				if (item.done) {
					plugin.recordCompletion(item);
					plugin.notifyCompletionChange(Date.now());
				} else {
					const removedTs = plugin.removeCompletion(item);
					plugin.notifyCompletionChange(removedTs != null ? removedTs : Date.now());
				}
				plugin.scheduleSave();
			});
		}

		const textEl = row.createSpan({ cls: 'work-item-text' });
		renderItemText(textEl, item.text, plugin, ctx);
		// Phase 7: opens Task Details for this item. A sibling of
		// the checkbox's slot above, not a wrapper around it, so a
		// click here can never also toggle the checkbox. The pointer
		// cursor (styles.css) is unconditional -- every row's text is a
		// click target, not just rows that already carry a description,
		// since this is also how a description gets added in the first
		// place.
		textEl.addEventListener('click', () => {
			new TaskDetailsModal(plugin.app, plugin, item).open();
		});

		// Phase 7: a persistent glyph marking a row that already carries
		// a description, so the affordance above is discoverable even
		// when nothing is expanded to show it (unlike the Task Menu
		// row's own toggle button, there is no open/closed state here --
		// the board has no equivalent of the Task Menu's inline
		// description row to toggle). Hovering it shows the description.
		if (item.description) {
			const glyph = createFirstLineSlot(row).createSpan({ cls: 'work-item-desc-glyph', text: '📝' });
			plugin.bindTooltip(glyph, (tooltipEl, component) =>
				renderItemText(tooltipEl.createDiv({ cls: 'work-text-tooltip-body' }), item.description, plugin, component)
			);
		}

		const tagName = tagNameFor(taskTagId(item), tags);
		if (tagName) {
			const tag = (tags || []).find((t) => t.id === item.tagId);
			const chip = createFirstLineSlot(row).createSpan({ cls: 'work-item-tag-chip' });
			chip.setText(tagName);
			if (tag && tag.color) chip.style.backgroundColor = tag.color;
		}

		if (item.type === 'main') {
			const addBtn = createFirstLineSlot(row).createEl('button', {
				cls: 'work-btn work-btn-ghost work-item-add-btn',
				text: '+',
				attr: { 'aria-label': 'Add Task' },
			});
			// Hidden on a narrow card, leaving just the "+" (see styles.css).
			addBtn.createSpan({ cls: 'work-item-add-label', text: 'Add Task' });
			addBtn.addEventListener('click', () => openAddTaskBelow(plugin, item.id));
		}
	}
}

/** Opens Add Task for the Main Task `mainItemId` on the board. A Main Task added here takes over as the one the next task goes under, so Add Another Task builds a list top to bottom. */
function openAddTaskBelow(plugin, mainItemId) {
	let anchorId = mainItemId;
	new AddTaskModal(plugin.app, plugin, (draft) => {
		const added = plugin.insertTaskAfter(anchorId, draft);
		if (added && added.type === 'main') anchorId = added.id;
		plugin.refreshWorkListViews();
	}).open();
}

/**
 * Renders one weekday card: colored accent, today ring, and the nested item
 * list. The card's date is `addDays(monday, dayOffset(dayKey))` — the same
 * `weekSpan` math every other date in the board uses — not
 * `dayOrder().indexOf(dayKey)`, which would be wrong for `sun` under
 * `sun-sat` (index 0, but seven days *before* the following Saturday, i.e.
 * offset -1, not 0).
 */
function renderDayCard(boardEl, week, dayKey, plugin, ctx) {
	const info = DAY_INFO[dayKey];
	const monday = parseIsoDate(week.monday);
	const cardDate = addDays(monday, dayOffset(dayKey));

	const card = boardEl.createDiv({ cls: 'work-day-card' });
	card.style.borderLeftColor = info.color;
	if (formatIsoDate(cardDate) === todayIsoDateLocal()) {
		card.addClass('is-today');
	}

	const header = card.createDiv({ cls: 'work-day-card-header' });
	header.setText(`${info.name} ${formatMonthDay(cardDate)}`);

	const list = card.createEl('ul', { cls: 'work-item-list work-item-list-root' });
	renderDayItems(list, (week.days || {})[dayKey] || [], plugin.data.tags, plugin, ctx);
	return card;
}

/**
 * Grid class for one board row, keyed on that row's own card count, not
 * its position: every 3-card row (there can be two of them under a 7-day
 * layout) gets `-row-top`'s 3-column grid, a 2-card row gets
 * `-row-bottom`'s 2-column grid, and the 3/3/1 case's trailing 1-card row
 * gets the full-width `-row-single`.
 *
 * Lifted out of `renderWeekBoard`'s own closure so `TemplateMenuModal`'s
 * read-only preview groups days through this exact rule rather than a
 * second grid of its own — the preview was laying all seven days out in
 * one left-to-right strip while the live board grouped them 3/3/1, so a
 * template never previewed as the week it would actually apply.
 */
function weekBoardRowClassForCount(count) {
	if (count === 3) return 'work-week-board-row-top';
	if (count === 2) return 'work-week-board-row-bottom';
	return 'work-week-board-row-single';
}

/** The This Week board's view choices, in dropdown order. */
const WEEK_VIEWS = [
	{ id: 'today', label: 'Today' },
	{ id: 'three-days', label: '3-Days' },
	{ id: 'week', label: 'Week' },
];

/** Where the chosen view is kept on this device, see `WorkDashboard#setWeekView`. */
const WEEK_VIEW_STORAGE_KEY = 'work-dashboard-week-view';

/**
 * Which of `week`'s days a view shows. "3-Days" is today and the next two,
 * sliding back near the end of the week so there are always three. When
 * `todayIso` is not one of the week's days (a weekend under Monday-Friday, or
 * a week not rolled yet), every view shows the whole week.
 */
function visibleDayKeys(week, view, todayIso) {
	const days = dayOrder();
	const monday = parseIsoDate(week.monday);
	const today = days.findIndex((dayKey) => formatIsoDate(addDays(monday, dayOffset(dayKey))) === todayIso);
	if (view === 'week' || today === -1) return days;
	if (view === 'today') return [days[today]];
	const start = Math.min(today, days.length - 3);
	return days.slice(start, start + 3);
}

/**
 * Renders the weekday grid for `week` into `containerEl`, showing `days`
 * (the whole week unless a view narrows it). One rule, for any number of
 * days: chunk into rows of three, and stretch the final row to fill the
 * width. Five days give 3/2 — the existing `-row-top` /
 * `-row-bottom` classes, byte-identical to the pre-Phase-8 board. Seven
 * days give 3/3/1, with the last row's single card using the new
 * `-row-single` class (full width, see `styles.css`) — Sunday under
 * `mon-sun`, Saturday under `sun-sat`, which is also the layout's planning
 * day and the widest card, per the plan's design decisions.
 */
function renderWeekBoard(containerEl, week, plugin, ctx, days = dayOrder()) {
	const board = containerEl.createDiv({ cls: 'work-week-board' });
	for (let i = 0; i < days.length; i += 3) {
		const rowDays = days.slice(i, i + 3);
		const row = board.createDiv({ cls: `work-week-board-row ${weekBoardRowClassForCount(rowDays.length)}` });
		for (const dayKey of rowDays) {
			renderDayCard(row, week, dayKey, plugin, ctx);
		}
	}
	return board;
}

// ---------------------------------------------------------------------------
// task menu: structural editing for both in-flight weeks. The board can add,
// edit, and delete one task at a time through its own small modals (Live
// Preview cannot host interactive structural edits, only a modal can);
// reordering, keyboard entry, and undo live only here.
// ---------------------------------------------------------------------------

// Added after Session D's live verification, on request: Task Menu's own
// resize, for the same reason Obsidian's Settings window is resizable —
// the editing surface is noticeably tighter once a 7-day layout is active,
// and a fixed modal size can't adapt to that. `TASK_MENU_MIN_WIDTH`/
// `TASK_MENU_MIN_HEIGHT` floor the drag at a size the day columns are
// still legible at; there is no fixed ceiling here — `clampTaskMenuSize`
// bounds the other side against the *current* viewport instead, so the
// limit tracks whatever screen the modal is actually open on.
const TASK_MENU_MIN_WIDTH = 480;
const TASK_MENU_MIN_HEIGHT = 360;

/**
 * Clamps a candidate Task Menu width/height to a usable range: never
 * smaller than `TASK_MENU_MIN_WIDTH`/`TASK_MENU_MIN_HEIGHT`, never larger
 * than 95% of the given viewport so a drag can never push the modal
 * partly off-screen. Pure (no DOM) so the resize math itself is testable
 * without a real pointer; `TaskMenuModal`'s drag handlers are the only
 * caller, passing `window.innerWidth`/`innerHeight` from the modal's own
 * `ownerDocument.defaultView` (correct for a popped-out window too, not
 * just the main one).
 */
function clampTaskMenuSize(width, height, viewportWidth, viewportHeight) {
	// The minimum always wins over the viewport ceiling: on a small
	// enough screen, 95% of the viewport can fall below the usable
	// minimum, and a slightly-oversized-for-the-screen modal is still
	// better than one too cramped to use.
	const maxWidth = Math.max(Math.floor(viewportWidth * 0.95), TASK_MENU_MIN_WIDTH);
	const maxHeight = Math.max(Math.floor(viewportHeight * 0.95), TASK_MENU_MIN_HEIGHT);
	return {
		width: Math.min(Math.max(width, TASK_MENU_MIN_WIDTH), maxWidth),
		height: Math.min(Math.max(height, TASK_MENU_MIN_HEIGHT), maxHeight),
	};
}

/** Resizes a `<textarea>` to exactly fit its current content: collapse to `auto` first so shrinking (deleting a line) is measured correctly, then set the height to the resulting `scrollHeight`. Shared by the Task Menu row's title and (Phase 6) description fields. */
function autoGrowTextarea(el) {
	el.style.height = 'auto';
	el.style.height = `${el.scrollHeight}px`;
}

/** Runs `action` when Enter is pressed in a modal's text field. Shift+Enter still adds a line, and holding Enter down acts once. */
function onPlainEnter(el, action) {
	el.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
		e.preventDefault();
		if (!e.repeat) action();
	});
}

/** Builds a live, unchecked task from what `AddTaskModal` submits. */
function taskFromDraft({ text, type, tagId, description }, indent) {
	const item = { id: nextId('i'), text, type, indent, tagId: tagId || null };
	if (type === 'sub') item.done = false;
	if (description) item.description = description;
	return item;
}

/** Finds the contiguous run [startIndex, endIndex) that belongs to the item at startIndex: itself plus every following item with a strictly deeper indent. */
function chunkRange(items, startIndex) {
	const baseIndent = items[startIndex].indent;
	let end = startIndex + 1;
	while (end < items.length && items[end].indent > baseIndent) end++;
	return end;
}

/** Splices a contiguous chunk out of `sourceItems` and into `targetItems` at `targetIndex`, correcting for the same-array shift when moving forward. Returns `{ chunk, insertAt }` — the resolved insertion index, not just the requested one — so a caller building a Phase 4 undo entry can invert the move exactly. */
function moveChunk(sourceItems, startIndex, endIndex, targetItems, targetIndex) {
	const chunk = sourceItems.splice(startIndex, endIndex - startIndex);
	let insertAt = targetIndex;
	if (sourceItems === targetItems && startIndex < targetIndex) {
		insertAt -= chunk.length;
	}
	insertAt = Math.max(0, Math.min(insertAt, targetItems.length));
	targetItems.splice(insertAt, 0, ...chunk);
	return { chunk, insertAt };
}

/** Bound applied to `UndoStack` so a long Task Menu session cannot grow its history unbounded in memory. */
const UNDO_STACK_MAX_ENTRIES = 200;

/** Typing in one Task Menu field with no pause longer than this undoes as a single step. */
const TEXT_EDIT_PAUSE_MS = 1000;

/**
 * Shared confirm dialog: a title, a body (plain text, or a callback that
 * builds richer content like `StartingPointArchiveTrimModal`'s list),
 * Cancel, and a confirm button whose label and destructive styling are
 * both configurable. `extraButtons` (each `{ text, cls, onClick }`) covers
 * a three-way choice like `ShortenWeekConfirmModal`'s "Discard and switch
 * anyway". Resolves at most once: `onConfirm` fires only from the confirm
 * button, and `onCancel` fires from the Cancel button, Esc, or a click
 * outside — the same `resolved`-flag pattern the existing bespoke confirm
 * modals already use — so every non-confirm path is a true no-op from the
 * caller's point of view.
 */
class ConfirmModal extends Modal {
	constructor(app, { title, body, confirmText = 'Confirm', cancelText = 'Cancel', destructive = false, extraButtons = [], onConfirm, onCancel }) {
		super(app);
		this.titleText = title;
		this.body = body;
		this.confirmText = confirmText;
		this.cancelText = cancelText;
		this.destructive = destructive;
		this.extraButtons = extraButtons;
		this.onConfirm = onConfirm;
		this.onCancel = onCancel;
		this.resolved = false;
	}

	onOpen() {
		this.titleEl.setText(this.titleText);
		const { contentEl } = this;

		if (typeof this.body === 'function') {
			this.body(contentEl);
		} else if (this.body) {
			contentEl.createEl('p', { text: this.body });
		}

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: this.cancelText });
		cancelBtn.addEventListener('click', () => {
			this.resolved = true;
			this.close();
			if (this.onCancel) this.onCancel();
		});
		for (const extra of this.extraButtons) {
			const btn = actions.createEl('button', { cls: extra.cls || 'work-btn', text: extra.text });
			btn.addEventListener('click', () => {
				this.resolved = true;
				this.close();
				extra.onClick();
			});
		}
		const confirmBtn = actions.createEl('button', {
			cls: `work-btn ${this.destructive ? 'work-btn-warning' : 'work-btn-primary'}`,
			text: this.confirmText,
		});
		confirmBtn.addEventListener('click', () => {
			this.resolved = true;
			this.close();
			this.onConfirm();
		});
	}

	onClose() {
		this.contentEl.empty();
		if (!this.resolved && this.onCancel) this.onCancel();
	}
}

/**
 * Tiny linear undo/redo stack for the Task Menu: its structural operations
 * (delete row, add task, drag-reorder, convert task type, apply template)
 * and its text edits, in the one order they happened. Each pushed entry is a pair of
 * closures, `{ undo, redo }`, captured by the caller at the moment of the
 * operation; the stack itself holds no knowledge of what changed, only
 * where the cursor sits. `push` drops any redo history past the current
 * point, matching standard editor undo semantics, and the history is
 * capped at `UNDO_STACK_MAX_ENTRIES`.
 */
class UndoStack {
	constructor() {
		this.entries = [];
		this.cursor = -1; // index of the last-applied entry; -1 means nothing to undo
	}

	push(entry) {
		this.entries.splice(this.cursor + 1); // drop any redo history past this point
		this.entries.push(entry);
		if (this.entries.length > UNDO_STACK_MAX_ENTRIES) this.entries.shift();
		this.cursor = this.entries.length - 1;
	}

	/** Whether `entry` is the last thing that happened: applied, with nothing after it. */
	isLatest(entry) {
		return this.cursor === this.entries.length - 1 && this.entries[this.cursor] === entry;
	}

	canUndo() {
		return this.cursor >= 0;
	}

	canRedo() {
		return this.cursor < this.entries.length - 1;
	}

	undo() {
		if (!this.canUndo()) return false;
		this.entries[this.cursor].undo();
		this.cursor--;
		return true;
	}

	redo() {
		if (!this.canRedo()) return false;
		this.cursor++;
		this.entries[this.cursor].redo();
		return true;
	}
}

/**
 * The part of Obsidian's `Editor` interface that Highlightr uses, over a
 * plain text box, so its commands can edit a field inside a modal.
 *
 * Highlightr computes some positions past the ends of a line or the text
 * (looking for tags around the selection), so every position is clamped.
 */
class TextFieldEditor {
	constructor(el) {
		this.el = el;
	}

	posToOffset({ line, ch }) {
		const lines = this.el.value.split('\n');
		if (line < 0) return 0;
		if (line >= lines.length) return this.el.value.length;
		const lineStart = lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0);
		return lineStart + Math.max(0, Math.min(ch, lines[line].length));
	}

	offsetToPos(offset) {
		const before = this.el.value.slice(0, Math.max(0, offset)).split('\n');
		return { line: before.length - 1, ch: before[before.length - 1].length };
	}

	getCursor(side = 'head') {
		return this.offsetToPos(side === 'from' ? this.el.selectionStart : this.el.selectionEnd);
	}

	setCursor(pos, ch = 0) {
		const offset = this.posToOffset(typeof pos === 'number' ? { line: pos, ch } : pos);
		this.el.setSelectionRange(offset, offset);
	}

	getSelection() {
		return this.el.value.slice(this.el.selectionStart, this.el.selectionEnd);
	}

	getRange(from, to) {
		return this.el.value.slice(this.posToOffset(from), this.posToOffset(to));
	}

	replaceSelection(text) {
		this.write(text, this.el.selectionStart, this.el.selectionEnd);
	}

	replaceRange(text, from, to = from) {
		this.write(text, this.posToOffset(from), this.posToOffset(to));
	}

	/** Edits as if typed, so the field's own undo keeps working and its `input` listeners save the result. Picking a color from the menu takes focus off the field first, hence the `focus`. */
	write(text, start, end) {
		this.el.focus();
		this.el.setSelectionRange(start, end);
		this.el.ownerDocument.execCommand(text ? 'insertText' : 'delete', false, text);
	}

	focus() {
		this.el.focus();
	}

	hasFocus() {
		return this.el.ownerDocument.activeElement === this.el;
	}

	/** Where Highlightr opens its menu: under the field, so the text stays readable. */
	cursorCoords() {
		const { left, bottom } = this.el.getBoundingClientRect();
		return { left, right: left, top: bottom, bottom };
	}
}

/** Command ids forwarded from a task field start with this. */
const HIGHLIGHTR_COMMAND_PREFIX = 'highlightr-plugin:';

/** Whether a keypress is `hotkey` (`{ modifiers, key }`, as Obsidian stores them). `ctx` is what Obsidian passes a scope handler alongside the event. */
function hotkeyMatches(hotkey, event, ctx) {
	const mod = Platform.isMacOS ? 'Meta' : 'Ctrl';
	const wanted = hotkey.modifiers.map((modifier) => (modifier === 'Mod' ? mod : modifier));
	const pressed = [
		event.ctrlKey && 'Ctrl',
		event.metaKey && 'Meta',
		event.altKey && 'Alt',
		event.shiftKey && 'Shift',
	].filter(Boolean);
	if (wanted.length !== pressed.length || !wanted.every((modifier) => pressed.includes(modifier))) return false;
	return hotkey.key === ctx.vkey || hotkey.key.toLowerCase() === (ctx.key || '').toLowerCase();
}

/**
 * Highlighting for the task title and description fields of one modal.
 *
 * Highlightr can't reach these on its own, for two reasons: a modal's
 * keyboard scope has no parent, so plugin hotkeys never fire while one is
 * open; and its commands act on Obsidian's active editor, which a text box is
 * not. So this passes Highlightr's own hotkeys through while a task field has
 * focus, after presenting that field as the active editor. Without
 * Highlightr installed there is nothing to pass through, and keys behave as
 * they always did.
 *
 * A text box also can't show color. While a field containing markup is not
 * being edited, a rendered copy stands in for it. The real field stays in
 * place, only invisible, so focusing it by any route brings it back.
 */
class TaskFieldHighlighter {
	constructor(modal, plugin) {
		this.plugin = plugin;
		this.workspace = plugin.app.workspace;
		// Field element -> { el, previewEl, rendered }.
		this.fields = new Map();
		// What this modal last put in `workspace.activeEditor`.
		this.activeInfo = null;
		modal.scope.register(null, null, (event, ctx) => this.handleKey(event, ctx));
	}

	/** Adds a field that is already in its row; the rendered copy goes right after it. */
	attach(el) {
		const previewEl = el.ownerDocument.createElement('div');
		previewEl.className = `${el.className} work-field-preview`;
		previewEl.style.display = 'none';
		el.after(previewEl);
		el.parentElement.classList.add('has-field-preview');
		this.fields.set(el, { el, previewEl, rendered: null });

		el.addEventListener('focus', () => this.refresh(el));
		el.addEventListener('blur', () => this.refreshAfterMenu(el));
		previewEl.addEventListener('click', (e) => {
			e.preventDefault(); // a rendered link should open the field, not navigate
			el.focus();
			el.setSelectionRange(el.value.length, el.value.length);
		});
		this.refresh(el);
	}

	/** Shows the field or its rendered copy, whichever its focus and current text call for. */
	refresh(el) {
		const field = this.fields.get(el);
		const showPreview = el.ownerDocument.activeElement !== el && needsMarkdownRender(el.value);
		this.clearRendered(field);
		el.classList.toggle('is-previewed', showPreview);
		field.previewEl.style.display = showPreview ? '' : 'none';
		if (showPreview) {
			field.rendered = new MarkdownRenderChild(field.previewEl);
			field.rendered.load();
			renderItemText(field.previewEl, el.value, this.plugin, field.rendered);
		} else if (el.tagName === 'TEXTAREA') {
			autoGrowTextarea(el);
		}
	}

	/** `refresh` once no menu is open: clicking a Highlightr color blurs the field, but the color is about to be applied to it. */
	refreshAfterMenu(el) {
		if (!this.fields.has(el)) return;
		if (el.ownerDocument.querySelector('.menu')) {
			window.setTimeout(() => this.refreshAfterMenu(el), 100);
			return;
		}
		this.refresh(el);
	}

	clearRendered(field) {
		if (field.rendered) field.rendered.unload();
		field.rendered = null;
		field.previewEl.replaceChildren();
	}

	/** Forgets fields a redraw has removed. */
	prune() {
		for (const [el, field] of this.fields) {
			if (el.isConnected) continue;
			this.clearRendered(field);
			this.fields.delete(el);
		}
	}

	/** Runs the Highlightr command bound to this keypress, if any. Returning nothing leaves the key to everything else. */
	handleKey(event, ctx) {
		const { commands, hotkeyManager } = this.plugin.app;
		const el = event.target;
		if (!this.fields.has(el) || !commands || !hotkeyManager) return undefined;
		const commandId = Object.keys(commands.commands).find((id) => {
			if (!id.startsWith(HIGHLIGHTR_COMMAND_PREFIX)) return false;
			const hotkeys = hotkeyManager.getHotkeys(id) || hotkeyManager.getDefaultHotkeys(id) || [];
			return hotkeys.some((hotkey) => hotkeyMatches(hotkey, event, ctx));
		});
		if (!commandId) return undefined;

		this.activeInfo = {
			app: this.plugin.app,
			editor: new TextFieldEditor(el),
			file: null,
			hoverPopover: null,
			getMode: () => 'source',
		};
		// Left in place until the modal closes: the menu's colors are
		// commands of their own, and look the editor up again when clicked.
		this.workspace.activeEditor = this.activeInfo;
		commands.executeCommandById(commandId);
		return false;
	}

	/** Call when the modal closes. Hands `activeEditor` back, unless something else has taken it since. */
	unload() {
		if (this.activeInfo && this.workspace.activeEditor === this.activeInfo) this.workspace.activeEditor = null;
		for (const field of this.fields.values()) this.clearRendered(field);
		this.fields.clear();
	}
}

/**
 * Phase 7: opened by clicking a board item's own text (`.work-item-text`,
 * see `renderDayItems`). Edits the task's title, description, and (for a
 * Subtask) tag, and can delete it. There is no Cancel/Save pair: title and
 * tag are written as they change, and the description in `onClose`, which
 * Obsidian calls on every close path (the "Done" button, Esc, or an outside
 * click alike).
 *
 * Holds the task's id, not the task: a sync from another device replaces
 * every item object in memory, and a write to the old one would be lost.
 */
class TaskDetailsModal extends Modal {
	constructor(app, plugin, item) {
		super(app);
		this.plugin = plugin;
		this.itemId = item.id;
		this.deleted = false;
	}

	/** The task as it is in memory right now, or `null` if it no longer exists. */
	currentItem() {
		const found = this.plugin.findTask(this.itemId);
		return found && found.items[found.index];
	}

	onOpen() {
		this.titleEl.setText('Task Details');
		const { contentEl } = this;
		const item = this.currentItem();

		const titleRow = contentEl.createDiv({ cls: 'work-tm-field-row work-tm-field-row-description' });
		titleRow.createEl('label', { text: 'Title' });
		const titleInput = titleRow.createEl('textarea', { cls: 'work-tm-text-input', attr: { rows: '1' } });
		titleInput.value = item.text || '';
		titleInput.addEventListener('input', () => {
			autoGrowTextarea(titleInput);
			const current = this.currentItem();
			if (!current) return;
			current.text = titleInput.value;
			this.plugin.scheduleSave();
		});
		onPlainEnter(titleInput, () => this.close());

		if (item.type === 'sub') {
			const tagRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
			tagRow.createEl('label', { text: 'Tag' });
			const tagSelect = tagRow.createEl('select', { cls: 'work-tm-select work-tm-tag-select' });
			bindTagSelect(tagSelect, this.plugin, {
				getSelectedId: () => taskTagId(this.currentItem() || item),
				onSelect: (tagId) => {
					const current = this.currentItem();
					if (!current) return;
					current.tagId = tagId;
					this.plugin.syncCompletionTag(current, tagId);
					this.plugin.scheduleSave();
				},
			});
		}

		// Same shared single-line-growing textarea idiom as the Task
		// Menu row's own description field (see `buildTaskRow`), not a
		// new input type.
		const descRow = contentEl.createDiv({ cls: 'work-tm-field-row work-tm-field-row-description' });
		descRow.createEl('label', { text: 'Description' });
		this.descTextarea = descRow.createEl('textarea', {
			cls: 'work-tm-text-input work-tm-description-input',
			attr: { placeholder: 'Optional', rows: '1' },
		});
		this.descTextarea.value = item.description || '';
		this.descTextarea.addEventListener('input', () => autoGrowTextarea(this.descTextarea));
		onPlainEnter(this.descTextarea, () => this.close());
		this.descTextarea.focus();
		// `scrollHeight` reads 0 against a still-detached textarea --
		// deferred one tick past `onOpen`'s synchronous DOM build, the
		// same reason `renderDayList` sizes the Task Menu's own
		// textareas in a pass after they are appended.
		window.setTimeout(() => {
			autoGrowTextarea(titleInput);
			autoGrowTextarea(this.descTextarea);
		}, 0);
		this.highlighter = new TaskFieldHighlighter(this, this.plugin);
		this.highlighter.attach(titleInput);
		this.highlighter.attach(this.descTextarea);

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const deleteBtn = actions.createEl('button', {
			cls: 'work-btn work-btn-warning work-td-delete-btn',
			text: 'Delete Task',
		});
		deleteBtn.addEventListener('click', () => this.confirmDelete());
		const doneBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Done' });
		doneBtn.addEventListener('click', () => this.close());
	}

	/** Deletes the task, and a Main Task's Subtasks with it, after a confirm: unlike the Task Menu, the board has no undo. */
	confirmDelete() {
		const found = this.plugin.findTask(this.itemId);
		if (!found) {
			this.close();
			return;
		}
		const { items, index } = found;
		const title = stripHighlights(items[index].text).trim();
		const subtaskCount = chunkRange(items, index) - index - 1;
		const subtasks = subtaskCount ? ` and its ${subtaskCount} Subtask${subtaskCount === 1 ? '' : 's'}` : '';
		new ConfirmModal(this.app, {
			title: 'Delete Task',
			body: `Delete ${title ? `"${title}"` : 'this untitled task'}${subtasks}? This can't be undone.`,
			confirmText: 'Delete',
			destructive: true,
			onConfirm: () => {
				// Looked up again: the day may have changed behind the confirm.
				const target = this.plugin.findTask(this.itemId);
				if (target) this.plugin.deleteTaskChunk(target.items, target.index);
				this.deleted = true;
				this.close();
			},
		}).open();
	}

	onClose() {
		if (!this.deleted) {
			const item = this.currentItem();
			if (item) item.description = this.descTextarea.value.trim() || undefined;
			else new Notice('[work-dashboard] this task no longer exists, so its changes were not saved');
		}
		this.highlighter.unload();
		this.contentEl.empty();
		this.plugin.scheduleSave();
		// Phase 7: the widget registry rerender, not the old
		// `setViewState` round trip (see the cross-phase deviation) --
		// this repaints every open board in place, glyph included,
		// without disturbing the reader's scroll position.
		this.plugin.refreshWorkListViews();
	}
}

/**
 * Small modal for naming and coloring a new label. `title` and `noun` (used
 * in the empty-name notice) default to a tag's. `presets` is the swatch list,
 * see `buildColorPresetList`; one with a `null` color stands for the theme's
 * accent. The first is preselected. Calls onSubmit({ name, color }) once, or
 * nothing if cancelled; `color` is `null` only while the accent swatch is the
 * one selected.
 */
class CreateLabelModal extends Modal {
	constructor(app, { title = 'Create Tag', noun = 'tag', presets, onSubmit }) {
		super(app);
		this.titleText = title;
		this.noun = noun;
		this.presets = presets;
		this.onSubmit = onSubmit;
	}

	onOpen() {
		this.titleEl.setText(this.titleText);
		const { contentEl } = this;

		const nameRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
		nameRow.createEl('label', { text: 'Name' });
		const nameInput = nameRow.createEl('input', { type: 'text', cls: 'work-tm-text-input' });
		nameInput.focus();

		const colorRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
		colorRow.createEl('label', { text: 'Color' });
		const colorInput = colorRow.createEl('input', { type: 'color' });

		const { presets } = this;
		// Kept beside the input rather than read from it: the input can only
		// hold a hex value, so on its own it cannot tell "follow the theme"
		// from a fixed color that happens to match the theme today.
		let selectedColor = null;

		const presetsRow = contentEl.createDiv({ cls: 'work-tm-color-presets' });
		const swatchEls = [];
		const selectColor = (color) => {
			selectedColor = color;
			const key = color && color.toLowerCase();
			swatchEls.forEach((el, i) => {
				const presetColor = presets[i].color;
				el.toggleClass('is-selected', (presetColor && presetColor.toLowerCase()) === key);
			});
		};
		const pickPreset = (preset) => {
			colorInput.value = preset.color || resolveAccentHex();
			selectColor(preset.color);
		};
		presets.forEach((preset) => {
			const swatch = presetsRow.createEl('button', {
				cls: 'work-tm-color-swatch',
				attr: { type: 'button', title: preset.label },
			});
			applyLabelBackground(swatch, preset.color);
			swatch.addEventListener('click', () => pickPreset(preset));
			swatchEls.push(swatch);
		});
		pickPreset(presets[0]);
		colorInput.addEventListener('input', () => selectColor(colorInput.value));

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const createBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Create' });
		const submit = () => {
			const name = nameInput.value.trim();
			if (!name) {
				new Notice(`[work-dashboard] ${this.noun} name cannot be empty`);
				return;
			}
			this.onSubmit({ name, color: selectedColor });
			this.close();
		};
		createBtn.addEventListener('click', submit);
		nameInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') submit();
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

/** Small modal for adding a new task to a specific day: title, Main (bullet) or Subtask (checkbox), and for a Subtask an optional tag, including Create Tag inline. Calls `onSubmit(draft)` once per task: Add closes the modal, Add Another Task leaves it open for the next one. */
class AddTaskModal extends Modal {
	constructor(app, plugin, onSubmit) {
		super(app);
		this.plugin = plugin;
		this.onSubmit = onSubmit;
		this.selectedTagId = null;
	}

	onOpen() {
		this.titleEl.setText('Add Task');
		const { contentEl } = this;

		const titleRow = contentEl.createDiv({ cls: 'work-tm-field-row work-tm-field-row-description' });
		titleRow.createEl('label', { text: 'Title' });
		const titleInput = titleRow.createEl('textarea', { cls: 'work-tm-text-input', attr: { rows: '1' } });
		titleInput.addEventListener('input', () => autoGrowTextarea(titleInput));
		titleInput.focus();

		const typeRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
		typeRow.createEl('label', { text: 'Type' });
		const typeSelect = typeRow.createEl('select', { cls: 'work-tm-select' });
		typeSelect.createEl('option', { value: 'main', text: 'Main Task (bullet)' });
		typeSelect.createEl('option', { value: 'sub', text: 'Subtask (checkbox)' });
		typeSelect.value = this.plugin.data.settings.defaultTaskType || 'main';

		const tagRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
		tagRow.createEl('label', { text: 'Tag' });
		const tagSelect = tagRow.createEl('select', { cls: 'work-tm-select work-tm-tag-select' });
		const refreshTagSelect = bindTagSelect(tagSelect, this.plugin, {
			getSelectedId: () => this.selectedTagId,
			onSelect: (tagId) => {
				this.selectedTagId = tagId;
			},
		});
		const syncTagRow = () => {
			tagRow.style.display = typeSelect.value === 'sub' ? '' : 'none';
		};
		syncTagRow();
		typeSelect.addEventListener('change', syncTagRow);

		// Phase 6: optional, free-text, carried into the archive as `> `
		// continuation lines under the task's own line (see
		// `serializeDayBlock`).
		const descRow = contentEl.createDiv({ cls: 'work-tm-field-row work-tm-field-row-description' });
		descRow.createEl('label', { text: 'Description' });
		const descInput = descRow.createEl('textarea', {
			cls: 'work-tm-text-input work-tm-description-input',
			attr: { placeholder: 'Optional', rows: '1' },
		});
		descInput.addEventListener('input', () => autoGrowTextarea(descInput));
		this.highlighter = new TaskFieldHighlighter(this, this.plugin);
		this.highlighter.attach(titleInput);
		this.highlighter.attach(descInput);

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const addAnotherBtn = actions.createEl('button', { cls: 'work-btn', text: 'Add Another Task' });
		const addBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Add' });
		const submitDraft = () => {
			// An empty title is allowed: a blank week's own skeleton already
			// carries an empty subtask, and the archive round-trips it.
			const text = titleInput.value.trim();
			const description = descInput.value.trim();
			this.onSubmit({
				text,
				type: typeSelect.value,
				tagId: typeSelect.value === 'sub' ? this.selectedTagId : null,
				description: description || undefined,
			});
		};
		const submit = () => {
			submitDraft();
			this.close();
		};
		addBtn.addEventListener('click', submit);
		// The type stays: several tasks in a row are usually the same kind.
		const submitAndContinue = () => {
			submitDraft();
			titleInput.value = '';
			descInput.value = '';
			this.selectedTagId = null;
			refreshTagSelect();
			titleInput.focus();
			this.highlighter.refresh(titleInput);
			this.highlighter.refresh(descInput);
		};
		addAnotherBtn.addEventListener('click', submitAndContinue);
		onPlainEnter(titleInput, submitAndContinue);
		onPlainEnter(descInput, submitAndContinue);
	}

	onClose() {
		this.highlighter.unload();
		this.contentEl.empty();
	}
}

/**
 * The one name prompt for templates: a week section's "Save as Template"
 * button (Phase 8) and the Template Menu row's rename button both open
 * it, differing only in title, confirm label, prefilled name, and what
 * `onSubmit` does with the result. Shipped as a save-only
 * `SaveTemplateModal`; generalized when rename arrived so there is a
 * single definition of "is this name empty or already taken" rather than
 * two that can drift. Duplicates are matched case-insensitively,
 * mirroring `findTagByName`'s own convention for the same question.
 */
class TemplateNameModal extends Modal {
	constructor(app, plugin, { title, confirmText, initialName = '', excludeId = null, onSubmit }) {
		super(app);
		this.plugin = plugin;
		this.titleText = title;
		this.confirmText = confirmText;
		this.initialName = initialName;
		// The template being renamed, excluded from the duplicate check
		// so re-confirming a template's existing name is not rejected as
		// a collision with itself. `null` when naming a brand-new one.
		this.excludeId = excludeId;
		this.onSubmit = onSubmit;
	}

	onOpen() {
		this.titleEl.setText(this.titleText);
		const { contentEl } = this;

		const nameRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
		nameRow.createEl('label', { text: 'Name' });
		const nameInput = nameRow.createEl('input', { type: 'text', cls: 'work-tm-text-input' });
		nameInput.value = this.initialName;
		nameInput.focus();
		nameInput.select();

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const confirmBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: this.confirmText });
		const submit = () => {
			const name = nameInput.value.trim();
			if (!name) {
				new Notice('[work-dashboard] template name cannot be empty');
				return;
			}
			const lower = name.toLowerCase();
			const duplicate = (this.plugin.data.templates || []).some(
				(t) => t.id !== this.excludeId && t.name.toLowerCase() === lower
			);
			if (duplicate) {
				new Notice(`[work-dashboard] a template named "${name}" already exists`);
				return;
			}
			this.onSubmit(name);
			this.close();
		};
		confirmBtn.addEventListener('click', submit);
		nameInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') submit();
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

class TaskMenuModal extends Modal {
	constructor(app, plugin) {
		super(app);
		this.plugin = plugin;
		this.dragState = null; // { items, startIndex, endIndex }
		// Phase 4: one undo stack per Task Menu session, covering delete
		// row, add task, drag-reorder, and converting a task between Main
		// Task and Subtask -- see the
		// `UndoStack` doc comment for the full list and why tag delete
		// and (later) template delete are deliberately not on it.
		this.undoStack = new UndoStack();
		// What a Subtask lost when it became a Main Task, by item id:
		// `{ tagId, done, completion }`. Turning it back restores all
		// three, so a stray Shift+Tab costs nothing. Session-only: closing
		// the Task Menu makes the conversion final.
		this.convertedTasks = new Map();
		// The text field currently on screen for each undo key, see
		// `bindTextEdits`. A redraw rebinds, so an old undo entry always
		// reaches the live field rather than a detached one.
		this.textFields = new Map();
		// The undo entry that further typing may still extend.
		this.openTextEdit = null;
	}

	onOpen() {
		this.titleEl.setText('Task Menu');
		this.modalEl.addClass('work-tm-modal');
		this.contentEl.addClass('work-tm-content');
		this.applySavedSize();
		this.attachResizeHandles();
		this.attachUndoKeyHandler();
		this.highlighter = new TaskFieldHighlighter(this, this.plugin);
		this.render();
	}

	/**
	 * Control+Z / Command+Z undoes the last thing done in this menu, text
	 * or structure; +Shift redoes it. On macOS both keys work. Registered on `this.scope` (every `Modal` gets
	 * one from Obsidian's `Component` base) rather than a plain
	 * `addEventListener` on `modalEl` -- Obsidian's own command hotkeys
	 * (e.g. the editor's built-in undo/redo, also bound to Mod+Z) are
	 * matched by a document-level *capture*-phase listener that calls
	 * `stopPropagation`, which runs before any bubble-phase listener on
	 * an element inside the modal ever sees the event. A `Modal`'s scope
	 * is pushed onto Obsidian's own keymap stack while the modal is open
	 * and is checked *before* those global hotkeys -- the same mechanism
	 * that already lets Escape close this modal -- so registering here
	 * is the only way to reliably win that race.
	 *
	 * Handled inside text fields too, in place of the browser's own undo:
	 * Enter and Tab leave the cursor in a field, and the browser's history
	 * knows nothing about rows and is lost whenever a row is redrawn. See
	 * ADR-0007.
	 */
	attachUndoKeyHandler() {
		const handleKey = (isRedo) => () => {
			this.openTextEdit = null;
			// Each pushed entry's own `undo`/`redo` closure re-renders
			// exactly as much as that operation needs -- one day's list
			// or the whole menu -- rather than uniformly here.
			if (isRedo) this.undoStack.redo();
			else this.undoStack.undo();
			return false; // tells Obsidian's keymap to preventDefault + stopPropagation
		};
		// `Mod` is Command on macOS and Control elsewhere.
		for (const modifier of ['Mod', 'Ctrl']) {
			this.scope.register([modifier], 'z', handleKey(false));
			this.scope.register([modifier, 'Shift'], 'z', handleKey(true));
		}
	}

	/**
	 * Saves a text field's edits and puts them on the undo stack. `key` names
	 * the field across redraws; `read`/`write` reach its value in the data;
	 * `sync`, if given, updates whatever else depends on the text.
	 */
	bindTextEdits(el, key, { read, write, sync = () => {} }) {
		this.textFields.set(key, { el, read, write, sync });
		el.addEventListener('input', () => this.applyTextEdit(key));
	}

	/** Records the change between the data and what field `key` now shows. Continuous typing extends one undo step; a new line always gets its own, so undoing Shift+Enter removes just the line break. */
	applyTextEdit(key) {
		const { el, read, write, sync } = this.textFields.get(key);
		const before = read();
		const after = el.value;
		if (before === after) return;
		write(after);
		this.plugin.scheduleSave();
		sync();

		const at = Date.now();
		const caretAfter = el.selectionStart;
		const addsLine = after.split('\n').length > before.split('\n').length;
		const open = this.openTextEdit;
		if (
			open &&
			open.key === key &&
			!addsLine &&
			at - open.at < TEXT_EDIT_PAUSE_MS &&
			this.undoStack.isLatest(open)
		) {
			Object.assign(open, { after, caretAfter, at });
			return;
		}

		const entry = { key, before, after, at, caretAfter, caretBefore: caretAfter - (after.length - before.length) };
		entry.undo = () => this.restoreText(key, entry.before, entry.caretBefore);
		entry.redo = () => this.restoreText(key, entry.after, entry.caretAfter);
		this.undoStack.push(entry);
		this.openTextEdit = addsLine ? null : entry;
	}

	/** Undo/redo of a text edit: puts `text` back in the data and in the live field, with the cursor where it was. */
	restoreText(key, text, caret) {
		const { el, write, sync } = this.textFields.get(key);
		write(text);
		this.plugin.scheduleSave();
		el.value = text;
		sync();
		el.focus();
		el.setSelectionRange(caret, caret);
	}

	onClose() {
		this.detachActiveResizeListeners();
		this.highlighter.unload();
		this.contentEl.empty();
		this.plugin.flushSave();
		this.plugin.refreshWorkListViews();
		// A category deleted in here changes chips on the calendar.
		this.plugin.refreshCalendarViews();
	}

	/** Restores the last-saved width/height from `settings.taskMenuWidth`/`taskMenuHeight`, if either was ever set. Both start `null` (see `buildDefaultData`), so a fresh install leaves Obsidian's own default modal sizing — driven by the `.work-tm-modal` CSS rule's `width`/`max-width` — untouched. */
	applySavedSize() {
		const { taskMenuWidth, taskMenuHeight } = this.plugin.data.settings;
		if (taskMenuWidth) this.modalEl.style.width = `${taskMenuWidth}px`;
		if (taskMenuHeight) this.modalEl.style.height = `${taskMenuHeight}px`;
	}

	/**
	 * Adds three drag handles to the modal's own element — right edge,
	 * bottom edge, and the bottom-right corner — the same affordances
	 * Obsidian's own Settings window offers. Each handle resizes
	 * `modalEl` directly via inline `style.width`/`style.height` rather
	 * than a CSS `resize: both` (which would fight Obsidian's own
	 * centering transform on `.modal`), and persists the final size to
	 * `settings.taskMenuWidth`/`taskMenuHeight` on pointerup through the
	 * plugin's existing debounced `scheduleSave` — the same save path
	 * every other settings write already goes through, not a new one.
	 * Listeners are attached to the modal's own `ownerDocument` (not the
	 * global `document`) so a drag that starts over the modal still
	 * tracks correctly if Task Menu is ever opened in a popped-out window.
	 */
	attachResizeHandles() {
		const doc = this.modalEl.ownerDocument;

		const startDrag = (startEvent, axis) => {
			startEvent.preventDefault();
			const startWidth = this.modalEl.offsetWidth;
			const startHeight = this.modalEl.offsetHeight;
			const startX = startEvent.clientX;
			const startY = startEvent.clientY;
			const view = doc.defaultView;

			const onPointerMove = (moveEvent) => {
				let width = startWidth;
				let height = startHeight;
				if (axis === 'right' || axis === 'corner') width = startWidth + (moveEvent.clientX - startX);
				if (axis === 'bottom' || axis === 'corner') height = startHeight + (moveEvent.clientY - startY);
				const clamped = clampTaskMenuSize(width, height, view.innerWidth, view.innerHeight);
				this.modalEl.style.width = `${clamped.width}px`;
				this.modalEl.style.height = `${clamped.height}px`;
			};
			const onPointerUp = () => {
				this.detachActiveResizeListeners();
				this.plugin.data.settings.taskMenuWidth = this.modalEl.offsetWidth;
				this.plugin.data.settings.taskMenuHeight = this.modalEl.offsetHeight;
				this.plugin.scheduleSave();
			};

			// Tracked on `this` (not just local closures) so `onClose` can
			// remove them if the modal is closed mid-drag — e.g. Esc while
			// still holding the pointer down — rather than leaking a
			// document-level listener onto a detached modal.
			this.activePointerMove = onPointerMove;
			this.activePointerUp = onPointerUp;
			doc.addEventListener('pointermove', onPointerMove);
			doc.addEventListener('pointerup', onPointerUp);
		};

		const rightHandle = this.modalEl.createDiv({ cls: 'work-tm-resize-handle work-tm-resize-handle-right' });
		rightHandle.addEventListener('pointerdown', (e) => startDrag(e, 'right'));
		const bottomHandle = this.modalEl.createDiv({ cls: 'work-tm-resize-handle work-tm-resize-handle-bottom' });
		bottomHandle.addEventListener('pointerdown', (e) => startDrag(e, 'bottom'));
		const cornerHandle = this.modalEl.createDiv({ cls: 'work-tm-resize-handle work-tm-resize-handle-corner' });
		cornerHandle.addEventListener('pointerdown', (e) => startDrag(e, 'corner'));
	}

	/** Removes whichever pointermove/pointerup listeners a drag in progress registered, if any. Safe to call when no drag is active (both refs are `null` by default). */
	detachActiveResizeListeners() {
		const doc = this.modalEl.ownerDocument;
		if (this.activePointerMove) doc.removeEventListener('pointermove', this.activePointerMove);
		if (this.activePointerUp) doc.removeEventListener('pointerup', this.activePointerUp);
		this.activePointerMove = null;
		this.activePointerUp = null;
	}

	/**
	 * Rebuilds the modal's content from scratch. Called on open, and again
	 * after any change that needs to show up in more than one place at once
	 * (a new tag appearing in every day's dropdown and in the tag manager, or
	 * a deleted tag disappearing from every row that referenced it).
	 *
	 * `contentEl` is the scrolling element (`.work-tm-content`), and
	 * emptying it resets its scroll to the top, so the position is carried
	 * across the rebuild. On first open it is simply 0.
	 */
	render() {
		const { contentEl } = this;
		const { scrollTop } = contentEl;
		contentEl.empty();

		// Maps each day's live items array to its current <ul>, so a cross-day
		// drop can re-render the source day's list even though the drop handler
		// only has direct access to the target day's `listEl`.
		this.dayListRegistry = [];

		this.renderTagManager(contentEl);
		this.renderCategoryManager(contentEl);
		for (const weekKey of ['thisWeek', 'nextWeek']) {
			this.renderWeekSection(contentEl, weekKey);
		}
		contentEl.scrollTop = scrollTop;
	}

	/** Lists every saved tag; deleting one clears it off every task that referenced it. */
	renderTagManager(parentEl) {
		this.renderLabelManager(parentEl, {
			heading: 'Tags',
			noun: 'tag',
			items: this.plugin.data.tags,
			emptyText: 'No tags yet. Create one from any task row or Add Task.',
			deleteEffect: 'It is removed from every task that currently uses it.',
			onDelete: (tagId) => this.plugin.deleteTag(tagId),
		});
	}

	/** Lists every saved calendar category; deleting one returns its events to the Default Category. */
	renderCategoryManager(parentEl) {
		this.renderLabelManager(parentEl, {
			heading: 'Categories',
			noun: 'category',
			items: this.plugin.data.categories,
			emptyText: 'No categories yet. Create one from any calendar event.',
			deleteEffect: `Every event that uses it goes back to ${DEFAULT_CATEGORY_NAME}.`,
			onDelete: (categoryId) => this.plugin.deleteCategory(categoryId),
		});
	}

	/** One manager section: a heading, then each label with its color swatch and a delete button behind a confirm. */
	renderLabelManager(parentEl, { heading, noun, items, emptyText, deleteEffect, onDelete }) {
		const section = parentEl.createDiv({ cls: 'work-tm-tag-manager' });
		section.createEl('h3', { text: heading });

		if (!items || !items.length) {
			section.createEl('p', { cls: 'work-tm-tag-manager-empty', text: emptyText });
			return;
		}

		const list = section.createDiv({ cls: 'work-tm-tag-manager-list' });
		for (const item of items) {
			const row = list.createDiv({ cls: 'work-tm-tag-manager-row' });
			applyLabelBackground(row.createDiv({ cls: 'work-tm-tag-swatch' }), item.color);
			row.createSpan({ cls: 'work-tm-tag-manager-name', text: item.name });
			const deleteBtn = row.createEl('button', {
				cls: 'work-btn work-btn-ghost work-tm-delete-btn',
				text: '✕',
				attr: { title: `Delete ${noun} "${item.name}"` },
			});
			deleteBtn.addEventListener('click', () => {
				new ConfirmModal(this.app, {
					title: `Delete ${noun}`,
					body: `Delete ${noun} "${item.name}"? ${deleteEffect}`,
					confirmText: 'Delete',
					destructive: true,
					onConfirm: () => {
						onDelete(item.id);
						this.render();
					},
				}).open();
			});
		}
	}

	renderWeekSection(parentEl, weekKey) {
		const week = this.plugin.data[weekKey];
		const section = parentEl.createDiv({ cls: 'work-tm-week-section' });

		// Session C, Phase 8: a right-aligned [Save as Template]
		// [Template Menu] pair on *each* week section header — settled
		// placement, see the plan's "Resolved open items". Each Save as
		// Template saves the week it sits on, so there is never an
		// ambiguous "which week am I saving" question.
		const header = section.createDiv({ cls: 'work-tm-week-header' });
		header.createEl('h3', { text: weekKey === 'thisWeek' ? 'This Week' : 'Next Week' });
		const headerActions = header.createDiv({ cls: 'work-tm-week-actions' });
		const saveTplBtn = headerActions.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Save as Template' });
		saveTplBtn.addEventListener('click', () => {
			new TemplateNameModal(this.app, this.plugin, {
				title: 'Save as Template',
				confirmText: 'Save',
				onSubmit: (name) => {
					this.plugin.saveWeekAsTemplate(name, week);
					new Notice(`[work-dashboard] saved template "${name}"`);
				},
			}).open();
		});
		const tplMenuBtn = headerActions.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Template Menu' });
		tplMenuBtn.addEventListener('click', () => {
			// Passes this Task Menu through so Phase 10's apply can push
			// onto its undo stack and re-render it.
			new TemplateMenuModal(this.app, this.plugin, this).open();
		});

		const noteRow = section.createDiv({ cls: 'work-tm-field-row' });
		noteRow.createEl('label', { text: 'Week note' });
		const noteInput = noteRow.createEl('input', { type: 'text', cls: 'work-tm-text-input' });
		noteInput.value = week.note || '';
		this.bindTextEdits(noteInput, `${weekKey}:note`, {
			read: () => week.note || '',
			write: (text) => {
				week.note = text;
			},
		});

		const daysWrap = section.createDiv({ cls: 'work-tm-days' });
		for (const dayKey of dayOrder()) {
			this.renderDaySection(daysWrap, weekKey, week, dayKey);
		}
	}

	renderDaySection(parentEl, weekKey, week, dayKey) {
		const info = DAY_INFO[dayKey];
		const dayEl = parentEl.createDiv({ cls: 'work-tm-day' });
		dayEl.style.borderTopColor = info.color;

		const header = dayEl.createDiv({ cls: 'work-tm-day-header' });
		header.createSpan({ text: info.name });
		const addBtn = header.createEl('button', { cls: 'work-btn work-btn-ghost work-tm-add-btn', text: '+ Add Task' });

		const list = dayEl.createEl('ul', { cls: 'work-tm-list' });
		if (!week.days[dayKey]) week.days[dayKey] = [];
		this.dayListRegistry.push({ items: week.days[dayKey], listEl: list });
		this.renderDayList(list, week.days[dayKey]);

		addBtn.addEventListener('click', () => {
			new AddTaskModal(this.app, this.plugin, (draft) => {
				const items = week.days[dayKey];
				let indent = 0;
				if (draft.type === 'sub') {
					let nearestMain = null;
					for (let i = items.length - 1; i >= 0; i--) {
						if (items[i].type === 'main') {
							nearestMain = items[i];
							break;
						}
					}
					indent = nearestMain ? nearestMain.indent + 1 : 1;
				}
				const item = taskFromDraft(draft, indent);
				items.push(item);
				// A brand-new item is never done yet, so this is a no-op today;
				// it exists so the tag-sync rule stays wired at every place an
				// item's tagId is assigned, not just the edit-row dropdown.
				this.plugin.syncCompletionTag(item, item.tagId);
				this.plugin.scheduleSave();
				// Phase 4: undo removes exactly the item just added, redo
				// re-adds it at the same index. Added after `scheduleSave`,
				// mirroring the delete-row entry's shape below.
				this.undoStack.push({
					undo: () => {
						const idx = items.indexOf(item);
						if (idx !== -1) items.splice(idx, 1);
						this.plugin.scheduleSave();
						this.render();
					},
					redo: () => {
						items.push(item);
						this.plugin.syncCompletionTag(item, item.tagId);
						this.plugin.scheduleSave();
						this.render();
					},
				});
				// Full rebuild, not just this day's list: a tag created from
				// Add Task must also show up in every other day's dropdown and
				// in the tag manager above.
				this.render();
			}).open();
		});
	}

	/** Rebuilds a day's row list from scratch. Used for structural changes (add/delete/drag), not for text edits or indent changes. */
	renderDayList(listEl, items) {
		listEl.empty();
		items.forEach((item) => {
			const li = this.buildTaskRow(listEl, items, item);
			listEl.appendChild(li);
		});
		// Phase 4: a `<textarea>`'s `scrollHeight` only reflects its real
		// content height once it is attached to the live document --
		// sized here, after every row's `<li>` above has actually been
		// appended, rather than inside `buildTaskRow` itself where the
		// element is still a detached fragment and would measure 0.
		listEl.querySelectorAll('textarea').forEach((ta) => autoGrowTextarea(ta));
		this.highlighter.prune();
		this.attachListDropZone(listEl, items);
	}

	/**
	 * Enter in a task's title: adds an empty task of the same type and moves
	 * the cursor into it. It goes after the task's whole chunk, so a Main
	 * Task keeps its Subtasks instead of handing them to the new one.
	 */
	addTaskBelow(items, item) {
		const at = chunkRange(items, items.indexOf(item));
		const added = { id: nextId('i'), text: '', type: item.type, indent: item.indent, tagId: null };
		if (added.type === 'sub') added.done = false;
		const insert = () => {
			items.splice(at, 0, added);
			this.plugin.scheduleSave();
			this.refreshDayList(items);
			this.focusTitle(added, 0);
		};
		insert();
		this.undoStack.push({
			undo: () => {
				const index = items.indexOf(added);
				if (index !== -1) items.splice(index, 1);
				this.plugin.scheduleSave();
				this.refreshDayList(items);
				this.focusTitle(item, item.text.length);
			},
			redo: insert,
		});
	}

	/** Tab / Shift+Tab in a task's title: turns a Main Task into a Subtask or back, leaving the cursor where it was. A no-op when the task already is that type. */
	convertTask(items, item, type, titleEl) {
		if (item.type === type) return;
		const previousType = item.type;
		const start = items.indexOf(item);
		const previousIndents = items.slice(start, chunkRange(items, start)).map((entry) => [entry, entry.indent]);
		const { selectionStart, selectionEnd } = titleEl;
		const convert = () => {
			this.setTaskType(items, item, type);
			this.refreshDayList(items);
			this.focusTitle(item, selectionStart, selectionEnd);
		};
		convert();
		this.undoStack.push({
			undo: () => {
				this.setTaskType(items, item, previousType);
				for (const [entry, indent] of previousIndents) entry.indent = indent;
				this.refreshDayList(items);
				this.focusTitle(item, selectionStart, selectionEnd);
			},
			redo: convert,
		});
	}

	/**
	 * Changes a task's type in the data. A Main Task can't be checked or
	 * tagged, so becoming one clears the checkmark, the tag, and the
	 * completion event (see ADR-0006); `convertedTasks` keeps them for the
	 * way back.
	 */
	setTaskType(items, item, type) {
		const { completions } = this.plugin.data;
		if (type === 'main') {
			// Only imported data nests deeper than a Subtask; keep it one
			// level below its parent.
			const start = items.indexOf(item);
			for (const child of items.slice(start + 1, chunkRange(items, start))) child.indent -= 1;

			const completion = completions.filter((event) => event.itemId === item.id).pop() || null;
			this.convertedTasks.set(item.id, { tagId: item.tagId, done: item.done, completion });
			if (completion) {
				this.plugin.removeCompletion(item);
				this.plugin.notifyCompletionChange(completion.ts);
			}
			item.type = 'main';
			item.indent = 0;
			item.tagId = null;
			delete item.done;
		} else {
			const saved = this.convertedTasks.get(item.id) || {};
			this.convertedTasks.delete(item.id);
			item.type = 'sub';
			item.indent = 1;
			item.done = !!saved.done;
			// The tag may have been deleted from this same menu meanwhile.
			// Its completion still comes back: deleting a tag keeps history.
			const tagExists = (this.plugin.data.tags || []).some((tag) => tag.id === saved.tagId);
			item.tagId = tagExists ? saved.tagId : null;
			if (saved.completion) {
				completions.push(saved.completion);
				this.plugin.notifyCompletionChange(saved.completion.ts);
			}
		}
		this.plugin.scheduleSave();
	}

	/** Puts the cursor in a task's title, on the row currently showing it. */
	focusTitle(item, selectionStart, selectionEnd = selectionStart) {
		const { el } = this.textFields.get(`${item.id}:text`);
		el.focus();
		el.setSelectionRange(selectionStart, selectionEnd);
	}

	buildTaskRow(listEl, items, item) {
		const li = document.createElement('li');
		li.className = `work-tm-row work-tm-row-${item.type}`;
		li.style.paddingLeft = `${item.indent * 1.2}em`;
		li.dataset.itemId = item.id;

		// Phase 6: the row now has two stacked parts -- `rowMain` (drag
		// handle, title, tag, delete, description toggle, all in a flex
		// line) and an optional `descRow` below it. Splitting them keeps
		// `attachDrag`'s drag-image and drop-indicator math working
		// against `li` exactly as before (it already measured the whole
		// row, not just the flex line), while giving the description
		// textarea its own full-width line underneath.
		const rowMain = document.createElement('div');
		// Named `work-tm-row-head`, not `work-tm-row-main` -- the `<li>`
		// itself already carries `work-tm-row-${item.type}`, so a Main
		// task's `<li>` would otherwise ALSO match a `.work-tm-row-main`
		// selector meant only for this inner wrapper, turning the whole
		// `<li>` into a flex row (via that selector's `display: flex`)
		// and cramming this line and `descRow` side-by-side instead of
		// stacked. Subtasks (`work-tm-row-sub` on the `<li>`) never hit
		// this collision, which is why only Main Tasks showed it.
		rowMain.className = 'work-tm-row-head';
		li.appendChild(rowMain);

		const handleEl = document.createElement('span');
		handleEl.className = 'work-tm-drag-handle';
		handleEl.textContent = '⠿';
		handleEl.draggable = true;
		rowMain.appendChild(handleEl);

		// Phase 4: an auto-growing `<textarea>`, not `<input type="text">`
		// -- an `input` cannot hold a newline at all, and a task's own
		// Shift+Enter line break needs one. Plain Enter adds a new task
		// instead of the textarea's default newline; Shift+Enter is
		// left alone, so the browser's own default textarea behavior
		// inserts the break and `bindTextEdits` picks it up like any other
		// edit.
		const textInput = document.createElement('textarea');
		textInput.rows = 1;
		textInput.className = 'work-tm-text-input work-tm-row-text';
		textInput.value = item.text;
		this.bindTextEdits(textInput, `${item.id}:text`, {
			read: () => item.text,
			write: (text) => {
				item.text = text;
			},
			sync: () => autoGrowTextarea(textInput),
		});
		textInput.addEventListener('keydown', (e) => {
			// An input method uses these same keys to confirm a character.
			if (e.isComposing) return;
			if (e.key === 'Enter' && !e.shiftKey) {
				// Shift+Enter is the way to grow this task's text onto a
				// second line. A held key must not add a run of tasks.
				e.preventDefault();
				if (!e.repeat) this.addTaskBelow(items, item);
				return;
			}
			if (e.key === 'Tab') {
				e.preventDefault();
				this.convertTask(items, item, e.shiftKey ? 'main' : 'sub', textInput);
			}
		});
		rowMain.appendChild(textInput);
		this.highlighter.attach(textInput);

		// Subtasks only: a Main Task carries no tag, see `taskTagId`.
		if (item.type === 'sub') {
			const tagSelect = document.createElement('select');
			tagSelect.className = 'work-tm-select work-tm-tag-select';
			bindTagSelect(tagSelect, this.plugin, {
				getSelectedId: () => item.tagId,
				onSelect: (tagId, { created }) => {
					item.tagId = tagId;
					this.plugin.syncCompletionTag(item, item.tagId);
					this.plugin.scheduleSave();
					// Full rebuild so the new tag also appears in every other
					// row's dropdown and in the tag manager above.
					if (created) this.render();
				},
			});
			rowMain.appendChild(tagSelect);
		}

		// Phase 6: toggles the description row below. Highlighted
		// (`is-active`) whenever the item already carries a description,
		// so a row with hidden content stays discoverable without the
		// description row actually being expanded by default.
		const descToggleBtn = document.createElement('button');
		descToggleBtn.className = 'work-btn work-btn-ghost work-tm-desc-toggle-btn';
		descToggleBtn.textContent = '✎';
		descToggleBtn.setAttribute('title', 'Description');
		rowMain.appendChild(descToggleBtn);

		const deleteBtn = document.createElement('button');
		deleteBtn.className = 'work-btn work-btn-ghost work-tm-delete-btn';
		deleteBtn.textContent = '✕';
		deleteBtn.addEventListener('click', () => {
			const start = items.indexOf(item);
			if (start === -1) return;
			const { chunk, removedCompletions } = this.plugin.deleteTaskChunk(items, start);
			// Phase 4: undo re-inserts the exact same item objects at the
			// same index and replays their removed completion events
			// (restoring the heatmap state Phase 3's row-delete cleared);
			// redo just runs the same delete again at that index.
			this.undoStack.push({
				undo: () => {
					items.splice(start, 0, ...chunk);
					for (const rc of removedCompletions) {
						this.plugin.data.completions.push({ ts: rc.ts, tagId: rc.tagId, itemId: rc.itemId });
					}
					this.plugin.scheduleSave();
					if (removedCompletions.length) {
						this.plugin.notifyCompletionChange(removedCompletions[removedCompletions.length - 1].ts);
					}
					this.render();
				},
				redo: () => {
					this.plugin.deleteTaskChunk(items, start);
					this.render();
				},
			});
			this.renderDayList(listEl, items);
		});
		rowMain.appendChild(deleteBtn);

		// Phase 6: the description row itself -- a free-text textarea
		// carried into the archive as `> ` continuation lines (see
		// `serializeDayBlock`), shown/hidden by `descToggleBtn` above.
		// Starts open only when the item already has a description, so a
		// freshly-added task's row stays single-line by default.
		const descRow = document.createElement('div');
		descRow.className = 'work-tm-row-description';
		const descTextarea = document.createElement('textarea');
		descTextarea.rows = 1;
		descTextarea.className = 'work-tm-text-input work-tm-description-input';
		descTextarea.placeholder = 'Description (optional)';
		descTextarea.value = item.description || '';
		this.bindTextEdits(descTextarea, `${item.id}:description`, {
			read: () => item.description || '',
			write: (text) => {
				item.description = text || undefined;
			},
			sync: () => {
				descToggleBtn.classList.toggle('is-active', !!item.description);
				// Undoing "Delete description" brings text back to a closed row.
				if (item.description && !descOpen) {
					descOpen = true;
					applyDescOpenState();
				}
				autoGrowTextarea(descTextarea);
			},
		});
		descRow.appendChild(descTextarea);
		this.highlighter.attach(descTextarea);
		// Reserves exactly the width of `descToggleBtn` above, so the
		// textarea ends where the tag select ends instead of running on
		// under the row's own buttons, and this row's ✕ sits directly
		// under that ✕. Carries the toggle's own classes rather than a
		// hand-copied width so the two boxes cannot drift apart if that
		// button's padding ever changes; `visibility: hidden` keeps the
		// space while hiding the glyph.
		const descSpacer = document.createElement('button');
		descSpacer.className = 'work-btn work-btn-ghost work-tm-desc-toggle-btn work-tm-desc-spacer';
		descSpacer.textContent = '✎';
		descSpacer.disabled = true;
		descSpacer.tabIndex = -1;
		descSpacer.setAttribute('aria-hidden', 'true');
		descRow.appendChild(descSpacer);
		// Clears the description outright (distinct from the toggle
		// button above, which only hides the row without touching the
		// text) and collapses the row closed, matching the empty-
		// description default every other row starts in.
		const descDeleteBtn = document.createElement('button');
		descDeleteBtn.className = 'work-btn work-btn-ghost work-tm-desc-delete-btn';
		descDeleteBtn.textContent = '✕';
		descDeleteBtn.setAttribute('title', 'Delete description');
		descDeleteBtn.addEventListener('click', () => {
			descTextarea.value = '';
			this.openTextEdit = null;
			this.applyTextEdit(`${item.id}:description`);
			this.highlighter.refresh(descTextarea);
			descOpen = false;
			applyDescOpenState();
		});
		descRow.appendChild(descDeleteBtn);
		li.appendChild(descRow);

		// Initial sizing for an already-open description (loaded with
		// existing multi-line text) happens in `renderDayList`'s
		// post-append pass, not here -- `descTextarea` is still a
		// detached fragment at this point and `scrollHeight` would read 0.
		let descOpen = !!item.description;
		const applyDescOpenState = () => {
			// `flex`, not `block` -- `.work-tm-row-description` is a flex
			// row (textarea + delete button side by side, see
			// styles.css), and this inline style otherwise overrides
			// that class's `display: flex` (inline styles always beat a
			// class selector), silently falling back to block-stacking
			// the textarea and button whenever the row is open. That
			// stacking was the reported "X button below and attached to
			// the description" -- unrelated to the `work-tm-row-head`
			// rename, which only fixed the outer `<li>` collision.
			descRow.style.display = descOpen ? 'flex' : 'none';
		};
		applyDescOpenState();
		descToggleBtn.classList.toggle('is-active', !!item.description);
		descToggleBtn.addEventListener('click', () => {
			descOpen = !descOpen;
			applyDescOpenState();
			// Safe to measure here (unlike at initial build time): this
			// row's `<li>` has been part of the live document since
			// `renderDayList` appended it, so `scrollHeight` already
			// reflects the textarea's real content height.
			if (descOpen) {
				autoGrowTextarea(descTextarea);
				descTextarea.focus();
			}
		});

		this.attachDrag(li, handleEl, items, item);
		return li;
	}

	attachDrag(li, handleEl, items, item) {
		handleEl.addEventListener('dragstart', (e) => {
			const start = items.indexOf(item);
			if (start === -1) return;
			const end = chunkRange(items, start);
			this.dragState = { items, startIndex: start, endIndex: end };
			e.dataTransfer.effectAllowed = 'move';
			try {
				e.dataTransfer.setDragImage(li, 10, 10);
			} catch (_err) {
				// setDragImage can throw in some embedded contexts; dragging still works without a custom image.
			}
			li.addClass('is-dragging');
		});
		handleEl.addEventListener('dragend', () => {
			li.removeClass('is-dragging');
			this.clearDropIndicator();
			this.dragState = null;
		});
		li.addEventListener('dragover', (e) => {
			if (!this.dragState) return;
			e.preventDefault();
			const rect = li.getBoundingClientRect();
			const before = e.clientY - rect.top < rect.height / 2;
			this.showDropIndicator(li, before);
		});
	}

	attachListDropZone(listEl, items) {
		listEl.addEventListener('dragover', (e) => {
			if (this.dragState) e.preventDefault();
		});
		listEl.addEventListener('drop', (e) => {
			if (!this.dragState) return;
			e.preventDefault();
			const { items: sourceItems, startIndex, endIndex } = this.dragState;
			const targetLi = e.target.closest ? e.target.closest('li.work-tm-row') : null;
			let targetIndex = items.length;
			if (targetLi && targetLi.parentElement === listEl) {
				const rect = targetLi.getBoundingClientRect();
				const before = e.clientY - rect.top < rect.height / 2;
				const rawIndex = Array.from(listEl.children).indexOf(targetLi);
				targetIndex = before ? rawIndex : rawIndex + 1;
			}
			const { insertAt } = moveChunk(sourceItems, startIndex, endIndex, items, targetIndex);
			this.plugin.scheduleSave();
			this.clearDropIndicator();
			this.dragState = null;
			this.renderDayList(listEl, items);
			// If the drag crossed into a different day's list, that source list is now stale; re-render it too.
			if (sourceItems !== items) {
				const sourceEntry = this.dayListRegistry.find((entry) => entry.items === sourceItems);
				if (sourceEntry) this.renderDayList(sourceEntry.listEl, sourceItems);
			}
			// Phase 4: undo moves the chunk straight back to its exact
			// original position (`startIndex` in `sourceItems`); redo
			// replays the same move from wherever undo just put it back.
			// Both closures re-render through `refreshDayList`, which
			// looks the current <ul> up fresh by array identity rather
			// than closing over today's `listEl` — a full `render()` from
			// some other undo entry in between (add/delete) rebuilds
			// every day's <ul> from scratch, which would otherwise leave
			// this closure patching a detached element.
			const movedItems = items;
			const chunkLength = endIndex - startIndex;
			this.undoStack.push({
				undo: () => {
					moveChunk(movedItems, insertAt, insertAt + chunkLength, sourceItems, startIndex);
					this.refreshDayList(movedItems);
					if (sourceItems !== movedItems) this.refreshDayList(sourceItems);
				},
				redo: () => {
					moveChunk(sourceItems, startIndex, startIndex + chunkLength, movedItems, insertAt);
					this.refreshDayList(movedItems);
					if (sourceItems !== movedItems) this.refreshDayList(sourceItems);
				},
			});
		});
	}

	/** Re-renders whichever day's `<ul>` currently backs `itemsArr`, looked up fresh in `dayListRegistry` rather than through a possibly-stale captured `listEl` — a full `render()` rebuilds every day's list element, which would otherwise leave an older undo/redo closure patching a detached node. A no-op if `itemsArr` is no longer registered (the day it belonged to was itself restructured). */
	refreshDayList(itemsArr) {
		const entry = this.dayListRegistry.find((e) => e.items === itemsArr);
		if (!entry) return;
		// The list is briefly shorter while it is rebuilt, which near the
		// bottom of the menu would pull the scroll position up.
		const { scrollTop } = this.contentEl;
		this.renderDayList(entry.listEl, itemsArr);
		this.contentEl.scrollTop = scrollTop;
	}

	showDropIndicator(li, before) {
		this.clearDropIndicator();
		li.addClass(before ? 'work-tm-drop-before' : 'work-tm-drop-after');
	}

	clearDropIndicator() {
		this.contentEl.querySelectorAll('.work-tm-drop-before, .work-tm-drop-after').forEach((el) => {
			el.classList.remove('work-tm-drop-before', 'work-tm-drop-after');
		});
	}
}

/** "MM.DD.YY" for an epoch-ms timestamp, local time — reuses `formatMonthDayLocal`'s own month/day convention rather than inventing a second date format for the template list. */
function formatTemplateDate(ts) {
	const d = new Date(ts);
	return `${formatMonthDayLocal(d)}.${String(d.getFullYear()).slice(-2)}`;
}

/**
 * Session C, Phase 9: opened from a week section's "Template Menu"
 * button (see `TaskMenuModal#renderWeekSection`), stacked on top of the
 * Task Menu rather than replacing its content — the plan's "Two modals,
 * not one re-skinned modal" decision. Left column: search, a sort
 * selector, and the filtered/sorted list with a destructive-guarded
 * delete per row. Right column: a full read-only preview of whichever
 * template is selected. A keystroke in the search box or a change to the
 * sort selector only rebuilds the left list (`renderList`) — the right
 * column (`renderPreview`) is untouched until the selection itself
 * changes, matching the plan's "never the preview" rule.
 */
class TemplateMenuModal extends Modal {
	constructor(app, plugin, taskMenu) {
		super(app);
		this.plugin = plugin;
		// The Task Menu this was opened from. Phase 10's apply pushes its
		// undo entry onto that modal's own `undoStack` (there is one per
		// Task Menu session) and re-renders it afterwards, so Control+Z
		// in the Task Menu reverses an apply the same way it reverses a
		// deleted row.
		this.taskMenu = taskMenu || null;
		this.searchTerm = '';
		this.sortMode = 'alpha';
		this.selectedId = null;
	}

	onOpen() {
		this.titleEl.setText('Template Menu');
		this.modalEl.addClass('work-tplm-modal');
		this.render();
	}

	onClose() {
		this.contentEl.empty();
	}

	render() {
		const { contentEl } = this;
		contentEl.empty();

		const layout = contentEl.createDiv({ cls: 'work-tplm-layout' });
		const left = layout.createDiv({ cls: 'work-tplm-left' });
		const right = layout.createDiv({ cls: 'work-tplm-right' });
		this.previewEl = right;

		const searchInput = left.createEl('input', {
			type: 'text',
			cls: 'work-tm-text-input work-tplm-search',
			attr: { placeholder: 'Search Templates' },
		});
		searchInput.value = this.searchTerm;

		const sortRow = left.createDiv({ cls: 'work-tm-field-row' });
		sortRow.createEl('label', { text: 'Sort' });
		const sortSelect = sortRow.createEl('select', { cls: 'work-tm-select' });
		sortSelect.createEl('option', { value: 'alpha', text: 'Alphabetical' });
		sortSelect.createEl('option', { value: 'created', text: 'Date created' });
		sortSelect.createEl('option', { value: 'chosen', text: 'Recently chosen' });
		sortSelect.value = this.sortMode;

		// Tracked on `this` as well as locally so the Phase 10 actions in
		// the preview column (which can reorder the list under
		// "recently chosen", or clear a deleted default) can rebuild it
		// without reaching back through the DOM.
		const listEl = left.createDiv({ cls: 'work-tplm-list' });
		this.listEl = listEl;

		// Search and sort only ever touch `listEl` -- `this.previewEl`
		// is rebuilt only from inside `renderList`'s own selection logic
		// (unchanged selection -> no preview rebuild at all), never
		// directly from these two listeners.
		searchInput.addEventListener('input', () => {
			this.searchTerm = searchInput.value;
			this.renderList(listEl);
		});
		sortSelect.addEventListener('change', () => {
			this.sortMode = sortSelect.value;
			this.renderList(listEl);
		});

		this.renderList(listEl);
	}

	/** In-memory filter (case-insensitive substring on `name`) + sort against `data.templates`. Never mutates `data.templates` itself. */
	getFilteredSortedTemplates() {
		const term = this.searchTerm.trim().toLowerCase();
		const templates = (this.plugin.data.templates || []).filter(
			(t) => !term || t.name.toLowerCase().includes(term)
		);
		if (this.sortMode === 'created') {
			templates.sort((a, b) => b.createdAt - a.createdAt);
		} else if (this.sortMode === 'chosen') {
			// `lastChosenAt` is `null` for every template until Phase
			// 10's Select as Default writes it -- sorted last (by name,
			// as a stable tiebreak) rather than hidden or treated as
			// "most recent," per the plan's Phase 9 note.
			templates.sort((a, b) => {
				if (a.lastChosenAt == null && b.lastChosenAt == null) return a.name.localeCompare(b.name);
				if (a.lastChosenAt == null) return 1;
				if (b.lastChosenAt == null) return -1;
				return b.lastChosenAt - a.lastChosenAt;
			});
		} else {
			templates.sort((a, b) => a.name.localeCompare(b.name));
		}
		return templates;
	}

	/** Rebuilds only the left list: search box and sort selector call this directly, and it is also the thing a row click or a delete confirms into. Calls `renderPreview` at the end so a selection change (but never a bare re-sort/re-filter of the same selection) also repaints the right column. */
	renderList(listEl) {
		listEl.empty();
		const templates = this.getFilteredSortedTemplates();

		if (!templates.length) {
			listEl.createEl('p', { cls: 'work-tm-tag-manager-empty', text: 'No templates match.' });
			if (!(this.plugin.data.templates || []).some((t) => t.id === this.selectedId)) {
				this.selectedId = null;
			}
			this.renderPreview();
			return;
		}

		// Keeps the current selection if it is still present in this
		// filtered/sorted list; otherwise falls back to the first row,
		// so the right column is never left pointing at a row that is
		// no longer visible.
		if (!templates.some((t) => t.id === this.selectedId)) {
			this.selectedId = templates[0].id;
		}

		for (const template of templates) {
			const row = listEl.createDiv({ cls: 'work-tplm-row' });
			row.toggleClass('is-selected', template.id === this.selectedId);
			const main = row.createDiv({ cls: 'work-tplm-row-main' });
			main.createDiv({ cls: 'work-tplm-row-name', text: template.name });
			main.createDiv({ cls: 'work-tplm-row-date', text: formatTemplateDate(template.createdAt) });
			main.addEventListener('click', () => {
				if (template.id === this.selectedId) return;
				this.selectedId = template.id;
				listEl.querySelectorAll('.work-tplm-row').forEach((el) => el.removeClass('is-selected'));
				row.addClass('is-selected');
				this.renderPreview();
			});

			const renameBtn = row.createEl('button', {
				cls: 'work-btn work-btn-ghost work-tplm-rename-btn',
				text: '✎',
				attr: { title: `Rename template "${template.name}"` },
			});
			renameBtn.addEventListener('click', (e) => {
				e.stopPropagation(); // otherwise bubbles to `main`'s click-to-select handler above
				new TemplateNameModal(this.app, this.plugin, {
					title: 'Rename Template',
					confirmText: 'Rename',
					initialName: template.name,
					excludeId: template.id,
					onSubmit: (name) => {
						this.plugin.renameTemplate(template.id, name);
						// Repaints the row's own label and, through
						// `renderList`'s closing `renderPreview`, the
						// preview heading that also carries the name.
						this.renderList(listEl);
					},
				}).open();
			});

			const deleteBtn = row.createEl('button', {
				cls: 'work-btn work-btn-ghost work-tm-delete-btn',
				text: '✕',
				attr: { title: `Delete template "${template.name}"` },
			});
			deleteBtn.addEventListener('click', (e) => {
				e.stopPropagation(); // otherwise bubbles to `main`'s click-to-select handler above
				new ConfirmModal(this.app, {
					title: 'Delete template',
					body: `Delete template "${template.name}"? This cannot be undone.`,
					confirmText: 'Delete',
					destructive: true,
					onConfirm: () => {
						this.plugin.deleteTemplate(template.id);
						this.renderList(listEl);
					},
				}).open();
			});
		}

		this.renderPreview();
	}

	/** Rebuilds the right column from `this.selectedId` only -- never called by a bare keystroke or sort change against an unchanged selection (see `renderList`). */
	renderPreview() {
		const template = (this.plugin.data.templates || []).find((t) => t.id === this.selectedId);
		this.renderTemplatePreview(this.previewEl, template);
	}

	/**
	 * A read-only week preview: deliberately not a call into
	 * `renderDayItems` -- that function wires checkbox listeners straight
	 * into `plugin.recordCompletion`/`removeCompletion`, which would let
	 * clicking a preview checkbox write a real heatmap event for a
	 * template item that was never actually completed. Template items
	 * also carry no `done` at all (see `stripItemsForTemplate`), so
	 * there is nothing for a checkbox to reflect here beyond "this is a
	 * subtask."
	 */
	renderTemplatePreview(container, template) {
		container.empty();
		if (!template) {
			container.createEl('p', { cls: 'work-tm-tag-manager-empty', text: 'No template selected.' });
			return;
		}

		const header = container.createDiv({ cls: 'work-tplm-preview-header' });
		header.createEl('h3', { text: template.name });
		if (template.note) {
			header.createEl('p', { cls: 'work-tplm-preview-note', text: template.note });
		}
		this.renderPreviewActions(header, template);

		// Same containers and the same row-grouping rule the live board
		// uses (`work-week-board` + `weekBoardRowClassForCount`), so a
		// seven-day template previews as 3/3/1 and a five-day one as
		// 3/2 — matching what applying it will actually look like.
		// Day cards carry no date: a template has no `monday` to derive
		// one from, which is the only thing this drops versus
		// `renderDayCard`.
		const board = container.createDiv({ cls: 'work-week-board' });
		const days = dayOrder();
		for (let i = 0; i < days.length; i += 3) {
			const rowDays = days.slice(i, i + 3);
			const row = board.createDiv({ cls: `work-week-board-row ${weekBoardRowClassForCount(rowDays.length)}` });
			for (const dayKey of rowDays) {
				const info = DAY_INFO[dayKey];
				const card = row.createDiv({ cls: 'work-day-card' });
				card.style.borderLeftColor = info.color;
				card.createDiv({ cls: 'work-day-card-header', text: info.name });
				const list = card.createEl('ul', { cls: 'work-item-list work-item-list-root work-tplm-preview-list' });
				this.renderPreviewItems(list, (template.days || {})[dayKey] || []);
			}
		}
	}

	/**
	 * Session C, Phase 10: the selected template's own actions — the
	 * default-template controls, and Apply to This Week / Apply to Next
	 * Week.
	 *
	 * A template that is not `settings.defaultTemplateId` offers "Select
	 * as Default". The one that is shows an inert "Current Default" status
	 * button plus a separate "Clear Default" — short of deleting the
	 * template, the only way back to "Roll Week starts Next Week blank",
	 * which is a state the owner can legitimately want again.
	 */
	renderPreviewActions(parentEl, template) {
		const actions = parentEl.createDiv({ cls: 'work-tplm-preview-actions' });
		const isDefault = this.plugin.data.settings.defaultTemplateId === template.id;

		if (isDefault) {
			const currentBtn = actions.createEl('button', {
				cls: 'work-btn work-btn-selected',
				text: '✓ Current Default',
				attr: { title: 'Roll Week builds Next Week from this template' },
			});
			currentBtn.disabled = true;
			const clearBtn = actions.createEl('button', {
				cls: 'work-btn work-btn-ghost',
				text: 'Clear Default',
				attr: { title: 'Make Roll Week start Next Week blank again' },
			});
			clearBtn.addEventListener('click', () => {
				this.plugin.clearDefaultTemplate();
				new Notice('[work-dashboard] no default template — Next Week will start blank');
				this.renderList(this.listEl);
			});
		} else {
			const selectBtn = actions.createEl('button', {
				cls: 'work-btn',
				text: 'Select as Default',
				attr: { title: 'Make Roll Week build Next Week from this template' },
			});
			selectBtn.addEventListener('click', () => {
				this.plugin.chooseTemplate(template.id);
				new Notice(`[work-dashboard] default template is now "${template.name}"`);
				// Rebuilds the list too, not just the preview: choosing
				// stamps `lastChosenAt`, which is exactly what the "recently
				// chosen" sort orders on.
				this.renderList(this.listEl);
			});
		}

		for (const weekKey of ['thisWeek', 'nextWeek']) {
			const label = weekKey === 'thisWeek' ? 'This Week' : 'Next Week';
			const applyBtn = actions.createEl('button', { cls: 'work-btn', text: `Apply to ${label}` });
			applyBtn.addEventListener('click', () => this.confirmApply(template, weekKey));
		}
	}

	/**
	 * The apply choice, through `ConfirmModal`'s own `extraButtons`
	 * rather than a hand-rolled modal. Cancel, Esc and an outside click
	 * all leave the week alone — nothing is passed as `onCancel`, so
	 * every non-choice path is a no-op.
	 *
	 * This Week offers all four buttons: Cancel / Replace Including
	 * Today / Replace Excluding Today / Replace Entirely. **Next Week
	 * offers only Cancel and Replace Entirely** — none of next week has
	 * happened yet, so "today" names no day inside it and the two
	 * today-relative options would both be synonyms for replacing the
	 * whole thing.
	 */
	confirmApply(template, weekKey) {
		const isThisWeek = weekKey === 'thisWeek';
		const label = isThisWeek ? 'This Week' : 'Next Week';
		// Excluding Today is the one that preserves the most, so it
		// carries the suggested-action styling; Replace Entirely sits in
		// the confirm slot at the end and takes the warning styling
		// through `destructive`, matching how `ShortenWeekConfirmModal`
		// marks its own discard path.
		const extraButtons = isThisWeek
			? [
					{
						text: 'Replace Including Today',
						cls: 'work-btn',
						onClick: () => this.runApply(template, weekKey, 'includingToday'),
					},
					{
						text: 'Replace Excluding Today',
						cls: 'work-btn work-btn-primary',
						onClick: () => this.runApply(template, weekKey, 'excludingToday'),
					},
				]
			: [];
		const body = isThisWeek
			? `Apply template "${template.name}" to This Week? Replace Including Today overwrites today onward, Replace Excluding Today overwrites tomorrow onward, and Replace Entirely overwrites every day of this week — including days already past. Control+Z in the Task Menu reverses any of them in one step.`
			: `Apply template "${template.name}" to Next Week? Every day of next week is replaced; This Week is not touched. Control+Z in the Task Menu reverses this in one step.`;

		new ConfirmModal(this.app, {
			title: `Apply to ${label}`,
			body,
			cancelText: 'Cancel',
			extraButtons,
			confirmText: 'Replace Entirely',
			destructive: true,
			onConfirm: () => this.runApply(template, weekKey, 'entireWeek'),
		}).open();
	}

	/** Applies in one of `applyTemplateToWeek`'s three modes, then pushes the single undo entry the plan calls for and repaints the Task Menu behind this modal plus any live board. */
	runApply(template, weekKey, mode) {
		const label = weekKey === 'thisWeek' ? 'This Week' : 'Next Week';
		const snapshot = this.plugin.applyTemplateToWeek(template, weekKey, mode);
		const dayCount = Object.keys(snapshot.replacedDays).length;
		new Notice(
			`[work-dashboard] applied "${template.name}" to ${label} — ${dayCount} day${dayCount === 1 ? '' : 's'} replaced`
		);

		if (this.taskMenu) {
			// One entry for the whole apply, both directions: undo puts
			// every replaced day's original items (and their completion
			// events) back, redo runs the same apply again.
			this.taskMenu.undoStack.push({
				undo: () => {
					this.plugin.restoreWeekSnapshot(snapshot);
					this.taskMenu.render();
					this.plugin.refreshWorkListViews();
				},
				redo: () => {
					this.plugin.applyTemplateToWeek(template, weekKey, mode);
					this.taskMenu.render();
					this.plugin.refreshWorkListViews();
				},
			});
			this.taskMenu.render();
		}
		this.plugin.refreshWorkListViews();
	}

	/** Read-only nested list for one day of a template preview. Mirrors `renderDayItems`' own indent-to-nesting stack, but with no checkbox listeners and plain text instead of `MarkdownRenderer` -- see the class-level doc comment on why. */
	renderPreviewItems(rootUl, items) {
		const ulStack = [rootUl];
		const liAtLevel = [];

		for (const item of items || []) {
			const level = Math.max(0, item.indent || 0);
			while (ulStack.length > level + 1) ulStack.pop();
			while (ulStack.length < level + 1) {
				const parentLi = liAtLevel[ulStack.length - 1];
				if (!parentLi) break;
				ulStack.push(parentLi.createEl('ul', { cls: 'work-item-list' }));
			}

			const ul = ulStack[ulStack.length - 1];
			const li = ul.createEl('li', { cls: `work-item-row work-item-${item.type}` });
			liAtLevel[ulStack.length - 1] = li;
			liAtLevel.length = ulStack.length;

			const row = li.createDiv({ cls: 'work-item-row-inner' });
			if (item.type === 'sub') {
				const checkbox = createFirstLineSlot(row).createEl('input', { cls: 'work-item-checkbox' });
				checkbox.type = 'checkbox';
				checkbox.disabled = true;
			}
			row.createSpan({ cls: 'work-item-text', text: stripHighlights(item.text) });

			const tagName = tagNameFor(taskTagId(item), this.plugin.data.tags);
			if (tagName) {
				const tag = (this.plugin.data.tags || []).find((t) => t.id === item.tagId);
				const chip = createFirstLineSlot(row).createSpan({ cls: 'work-item-tag-chip', text: tagName });
				if (tag && tag.color) chip.style.backgroundColor = tag.color;
			}
		}
	}
}

/** Names the week being archived and the week being created, before Roll Week touches anything. */
class RollWeekConfirmModal extends Modal {
	constructor(app, plugin) {
		super(app);
		this.plugin = plugin;
	}

	onOpen() {
		this.titleEl.setText('Roll Week');
		const { contentEl } = this;

		const archivingLabel = weekRangeLabel(this.plugin.data.thisWeek);
		const promotedLabel = weekRangeLabel(this.plugin.data.nextWeek);
		const creatingMonday = addDays(parseIsoDate(this.plugin.data.nextWeek.monday), 7);
		const creatingLabel = weekRangeLabel({ monday: formatIsoDate(creatingMonday), note: '' });

		contentEl.createEl('p', {
			text: `Archive "${archivingLabel}" into the archive note, promote "${promotedLabel}" to This Week, and create a new Next Week: "${creatingLabel}".`,
		});

		// Phase 10: names the template the new Next Week will be built
		// from, since that is now a choice the owner made earlier (in the
		// Template Menu) rather than always the blank skeleton.
		const defaultTemplate = this.plugin.defaultTemplate();
		contentEl.createEl('p', {
			cls: 'work-td-hint',
			text: defaultTemplate
				? `The new Next Week will be built from template "${defaultTemplate.name}".`
				: 'The new Next Week will start blank — choose a default template in the Template Menu to change that.',
		});

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const confirmBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Confirm' });
		confirmBtn.addEventListener('click', () => {
			this.close();
			this.plugin.performRollWeek();
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Phase 8: blocks a week-layout switch that would drop a day with items on
 * it (shortening seven days to five). Lists each day about to disappear
 * with its total item count across This Week and Next Week combined, and
 * offers three outcomes — "Move those items to Friday", "Discard and
 * switch anyway" (added after live verification, on explicit request —
 * see the plan's Deviations section), or Cancel. Discard is the one path
 * that actually deletes items rather than moving them; it exists
 * alongside Move, not instead of it, and is never the default action
 * (that's still Cancel/Esc via `onClose`, below) — so a switch still
 * never drops anything *without* a deliberate, explicitly-labeled choice.
 */
class ShortenWeekConfirmModal extends Modal {
	constructor(app, atRiskDays, { onMove, onDiscard, onCancel }) {
		super(app);
		this.atRiskDays = atRiskDays;
		this.onMove = onMove;
		this.onDiscard = onDiscard;
		this.onCancel = onCancel;
		this.resolved = false;
	}

	onOpen() {
		this.titleEl.setText('Move items before shortening the week');
		const { contentEl } = this;

		const names = this.atRiskDays.map(({ dayKey, count }) => `${DAY_INFO[dayKey].name} (${count} item${count === 1 ? '' : 's'})`);
		contentEl.createEl('p', {
			text: `This layout no longer shows ${names.join(' and ')}. Nothing is deleted automatically unless you choose to — move those items to Friday, discard them and switch anyway, or cancel and switch layouts first without losing anything.`,
		});

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => {
			this.resolved = true;
			this.close();
			this.onCancel();
		});
		const discardBtn = actions.createEl('button', { cls: 'work-btn work-btn-warning', text: 'Discard and switch anyway' });
		discardBtn.addEventListener('click', () => {
			this.resolved = true;
			this.close();
			this.onDiscard();
		});
		const moveBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Move those items to Friday' });
		moveBtn.addEventListener('click', () => {
			this.resolved = true;
			this.close();
			this.onMove();
		});
	}

	onClose() {
		this.contentEl.empty();
		if (!this.resolved) this.onCancel();
	}
}

// ---------------------------------------------------------------------------
// calendar widget and event modal (Phase 8): Sunday-start month grid with
// date-keyed events in data.json. Current month/year is view state only,
// kept in a closure `state` object owned by the render call below, not
// persisted; events themselves live in `this.data.events`.
// ---------------------------------------------------------------------------

const WEEKDAY_SHORT_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_FULL_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MAX_VISIBLE_CHIPS = 3;

/** "YYYY-MM-DD" for a local Date, matching todayIsoDateLocal's convention (events are keyed by local date, not UTC-shifted). */
function isoDateLocal(date) {
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Builds a fixed 42-cell (6x7) Sunday-start grid of local Dates spanning `month`, so every month renders the same cell count and row height. */
function getMonthMatrix(year, month) {
	const first = new Date(year, month, 1);
	const startOffset = first.getDay(); // Sunday = 0, matches Date#getDay() directly
	const start = new Date(year, month, 1 - startOffset);
	const days = [];
	for (let i = 0; i < 42; i++) {
		days.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
	}
	return days;
}

/** "Monday, November 30, 2026" from a "YYYY-MM-DD" key, for the event modal's date label. */
function formatDisplayDate(dateKey) {
	const [y, m, d] = dateKey.split('-').map(Number);
	const date = new Date(y, m - 1, d);
	return `${WEEKDAY_FULL_NAMES[date.getDay()]}, ${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${y}`;
}

/** Add/edit modal for one event. Title is required; Description is free text; Category colors the event on the calendar. Shows Delete only when editing, and Add Another Event only when adding. Calls `onSaved()` after any save or delete, or nothing on cancel. */
class EventModal extends Modal {
	constructor(app, plugin, dateKey, existingEvent, onSaved) {
		super(app);
		this.plugin = plugin;
		this.dateKey = dateKey;
		this.existingEvent = existingEvent;
		this.onSaved = onSaved;
	}

	onOpen() {
		this.titleEl.setText(this.existingEvent ? 'Edit Event' : 'Add Event');
		const { contentEl } = this;

		contentEl.createEl('p', { cls: 'work-calendar-modal-date', text: formatDisplayDate(this.dateKey) });

		const titleRow = contentEl.createDiv({ cls: 'work-tm-field-row work-tm-field-row-description' });
		titleRow.createEl('label', { text: 'Title' });
		const titleInput = titleRow.createEl('textarea', { cls: 'work-tm-text-input', attr: { rows: '1' } });
		titleInput.value = this.existingEvent ? this.existingEvent.title : '';
		titleInput.addEventListener('input', () => autoGrowTextarea(titleInput));
		autoGrowTextarea(titleInput);
		titleInput.focus();

		const categoryRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
		categoryRow.createEl('label', { text: 'Category' });
		const categorySelect = categoryRow.createEl('select', { cls: 'work-tm-select work-tm-tag-select' });
		let categoryId = (this.existingEvent && this.existingEvent.categoryId) || null;
		const refreshCategorySelect = bindCategorySelect(categorySelect, this.plugin, {
			getSelectedId: () => categoryId,
			onSelect: (id) => {
				categoryId = id;
			},
		});

		const descRow = contentEl.createDiv({ cls: 'work-tm-field-row' });
		descRow.createEl('label', { text: 'Description' });
		const descInput = descRow.createEl('textarea', { cls: 'work-tm-text-input work-calendar-desc-input' });
		descInput.value = this.existingEvent ? this.existingEvent.description || '' : '';

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		if (this.existingEvent) {
			const deleteBtn = actions.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Delete' });
			deleteBtn.addEventListener('click', () => {
				this.plugin.deleteEvent(this.dateKey, this.existingEvent.id);
				this.close();
				if (this.onSaved) this.onSaved();
			});
		}
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		/** Returns false, leaving the modal as it is, when there is no title. */
		const save = () => {
			const title = titleInput.value.trim();
			if (!title) {
				new Notice('[work-dashboard] event title cannot be empty');
				return false;
			}
			if (this.existingEvent) {
				this.plugin.updateEvent(this.dateKey, this.existingEvent.id, title, descInput.value, categoryId);
			} else {
				this.plugin.addEvent(this.dateKey, title, descInput.value, categoryId);
			}
			if (this.onSaved) this.onSaved();
			return true;
		};
		const saveAndClose = () => {
			if (save()) this.close();
		};
		const saveAndContinue = () => {
			if (!save()) return;
			titleInput.value = '';
			descInput.value = '';
			categoryId = null;
			refreshCategorySelect();
			autoGrowTextarea(titleInput);
			titleInput.focus();
		};
		if (!this.existingEvent) {
			const addAnotherBtn = actions.createEl('button', { cls: 'work-btn', text: 'Add Another Event' });
			addAnotherBtn.addEventListener('click', saveAndContinue);
		}
		const saveBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Save' });
		saveBtn.addEventListener('click', saveAndClose);
		// As with tasks: Enter keeps adding when adding, and finishes when editing.
		const onEnter = this.existingEvent ? saveAndClose : saveAndContinue;
		onPlainEnter(titleInput, onEnter);
		onPlainEnter(descInput, onEnter);
	}

	onClose() {
		this.contentEl.empty();
	}
}

/** Lists every event on one day, each row opening EventModal to edit; backs the chip grid's "+N more" overflow. Calls `onChanged()` after any edit so the calling calendar cell can re-render its chips. */
class DayEventsModal extends Modal {
	constructor(app, plugin, dateKey, onChanged) {
		super(app);
		this.plugin = plugin;
		this.dateKey = dateKey;
		this.onChanged = onChanged;
	}

	onOpen() {
		this.titleEl.setText(formatDisplayDate(this.dateKey));
		this.render();
	}

	render() {
		const { contentEl } = this;
		contentEl.empty();
		this.plugin.hideTooltip(); // the row it belongs to is gone

		const events = (this.plugin.data.events || {})[this.dateKey] || [];
		const list = contentEl.createDiv({ cls: 'work-calendar-day-list' });
		for (const ev of events) {
			const row = list.createDiv({ cls: 'work-calendar-day-list-row' });
			const category = this.plugin.resolveCategory(ev.categoryId);
			applyLabelBackground(createFirstLineSlot(row).createDiv({ cls: 'work-tm-tag-swatch' }), category.color);
			row.createSpan({ cls: 'work-calendar-day-list-title', text: ev.title });
			this.plugin.bindEventDescription(row, ev);
			row.addEventListener('click', () => {
				new EventModal(this.app, this.plugin, this.dateKey, ev, () => {
					this.render();
					if (this.onChanged) this.onChanged();
				}).open();
			});
		}

		const addBtn = contentEl.createEl('button', { cls: 'work-btn', text: '+ Add Event' });
		addBtn.addEventListener('click', () => {
			new EventModal(this.app, this.plugin, this.dateKey, null, () => {
				this.render();
				if (this.onChanged) this.onChanged();
			}).open();
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

// ---------------------------------------------------------------------------
// archive navigator (Phase 9): month chips plus a per-week progress list,
// built entirely from parsing the archive note's own headings and checkbox
// lines so there is no duplicated state to drift from the archive's real content.
// Cached against the file's mtime, so re-renders between edits are free.
// ---------------------------------------------------------------------------

const MONTH_HEADING_RE = new RegExp(`^## (${MONTH_NAMES.join('|')})$`);
const WEEK_HEADING_RE = /^### (Week \d+ - \d{2}\.\d{2} - \d{2}\.\d{2}(?: - .+)?)$/;
const YEAR_HEADING_RE = /^# (\d{4})$/;
const ANY_HEADING_RE = /^#{1,3} /;
const CHECKBOX_RE = /^\s*- \[([ xX])\]/;
const ATX_HEADING_RE = /^(#{1,6})\s/;

/**
 * Obsidian FoldInfo for every level-3 (`### Week ...`) heading in an
 * archive note. `from`/`to` are 0-based inclusive document line numbers,
 * matching `MarkdownPreviewView.applyFoldInfo`. Levels 1 and 2 are
 * omitted on purpose: level 1 is the note's own title (`# Todo Archive
 * History`) or a `# 2025` year rollover, which Close Dropdown leaves open
 * so the `work-archive` navigator sitting between the title and the first
 * month stays on screen; level 2 is `## <Month>`, left expanded so a
 * month's weeks collapse without the month itself disappearing. Headings
 * with no body (`to === from`) are omitted because there is nothing to
 * fold.
 */
function archiveHeadingFoldInfo(text) {
	const lines = typeof text === 'string' ? text.split('\n') : [];
	const folds = [];
	for (let i = 0; i < lines.length; i++) {
		const match = lines[i].match(ATX_HEADING_RE);
		if (!match || match[1].length !== 3) continue;
		const level = match[1].length;
		let to = lines.length - 1;
		for (let j = i + 1; j < lines.length; j++) {
			const next = lines[j].match(ATX_HEADING_RE);
			if (next && next[1].length <= level) {
				to = j - 1;
				break;
			}
		}
		if (to > i) folds.push({ from: i, to });
	}
	return { folds, lines: lines.length };
}

/**
 * Clicks the collapse chevron on every still-open h3–h6 in `root`. `h2`
 * is deliberately excluded so `## <Month>` stays open — only weeks and
 * anything nested under them fold. Live Preview uses
 * `.HyperMD-header-N .collapse-indicator`; Reading view uses
 * `hN .heading-collapse-indicator`. Returns how many icons were clicked.
 * Bottom-to-top so a parent heading is not collapsed before its children
 * have been folded.
 */
function clickOpenHeadingFolds(root) {
	if (!root || typeof root.querySelectorAll !== 'function') return 0;
	const icons = root.querySelectorAll(
		[
			'h3 .heading-collapse-indicator',
			'h4 .heading-collapse-indicator',
			'h5 .heading-collapse-indicator',
			'h6 .heading-collapse-indicator',
			'.HyperMD-header-3 .collapse-indicator',
			'.HyperMD-header-4 .collapse-indicator',
			'.HyperMD-header-5 .collapse-indicator',
			'.HyperMD-header-6 .collapse-indicator',
		].join(', ')
	);
	let clicked = 0;
	for (let i = icons.length - 1; i >= 0; i--) {
		const icon = icons[i];
		const heading = icon.parentElement;
		const wrap = heading && heading.parentElement;
		if (
			(heading && heading.classList.contains('is-collapsed')) ||
			(wrap && wrap.classList.contains('is-collapsed'))
		) {
			continue;
		}
		icon.click();
		clicked++;
	}
	return clicked;
}

/**
 * Parses an archive note's full text into `{ months: [{ name, year, weeks: [{ heading, done, total }] }] }`.
 * Months and weeks stay in document order (newest first, per Phase 3/7's
 * insertion convention). A week's done/total counts every `- [ ]` / `- [x]`
 * line between its heading and the next heading of level 1-3.
 *
 * `year` matters because week headings carry only `MM.DD` (no year, see the
 * data model notes): the current calendar year starts at `baseYear` (the
 * archive note's own year) and switches at each `# <year>` rollover heading
 * (`insertArchiveEntry`'s Phase 7 convention), so a month section's weeks
 * are correctly attributed to the year they were actually archived under —
 * which is what lets a heatmap day click (`findArchiveWeekHeading`) tell a
 * real archived week apart from an unarchived future day that merely
 * shares the same `MM.DD`.
 */
function parseArchiveStructure(text, baseYear) {
	const lines = text.split('\n');
	const months = [];
	let currentMonth = null;
	let currentWeek = null;
	let currentYear = baseYear;

	for (const line of lines) {
		const yearMatch = line.match(YEAR_HEADING_RE);
		if (yearMatch) {
			currentYear = Number(yearMatch[1]);
			currentWeek = null;
			continue;
		}
		const monthMatch = line.match(MONTH_HEADING_RE);
		if (monthMatch) {
			currentMonth = { name: monthMatch[1], year: currentYear, weeks: [] };
			months.push(currentMonth);
			currentWeek = null;
			continue;
		}
		const weekMatch = line.match(WEEK_HEADING_RE);
		if (weekMatch) {
			if (!currentMonth) continue; // malformed: a week heading with no month heading above it
			currentWeek = { heading: weekMatch[1], done: 0, total: 0 };
			currentMonth.weeks.push(currentWeek);
			continue;
		}
		if (ANY_HEADING_RE.test(line)) {
			// Any other heading level 1-3 (the note's own "# Todo Archive
			// History") ends the current week's checkbox scan without
			// starting a new month group. A year-rollover "# <year>" is
			// handled above and never reaches here.
			currentWeek = null;
			continue;
		}
		if (currentWeek) {
			const cbMatch = line.match(CHECKBOX_RE);
			if (cbMatch) {
				currentWeek.total += 1;
				if (cbMatch[1].toLowerCase() === 'x') currentWeek.done += 1;
			}
		}
	}
	return { months };
}

// ---------------------------------------------------------------------------
// Phase 6: pure helpers for Starting Point's past-date archive trim. Reuses
// `YEAR_HEADING_RE`/`MONTH_HEADING_RE`/`WEEK_HEADING_RE`/`ANY_HEADING_RE`
// from `parseArchiveStructure` above rather than inventing a second set of
// matchers; the difference here is that removal needs each section's line
// range, not just its checkbox totals, so this is a separate walk rather
// than a reuse of `parseArchiveStructure` itself.
// ---------------------------------------------------------------------------

/** Matches just the "MM.DD" immediately after "Week N - " in a week heading's captured text (`parseArchiveStructure`'s `weekMatch[1]` shape), to recover the week's start date. */
const WEEK_HEADING_START_RE = /^Week \d+ - (\d{2})\.(\d{2}) - \d{2}\.\d{2}/;

/**
 * The archived week's own Monday (UTC midnight Date), from a week heading's
 * captured text plus the calendar year its month section is filed under.
 * Null if the heading text doesn't match the expected shape.
 *
 * The heading's start date is the week's first displayed day, which under
 * `sun-sat` is the Sunday before its Monday (see `weekSpan`). A Sunday is
 * therefore advanced by one day to recover the Monday this function
 * promises. No layout check is involved and none is possible — the heading
 * carries no layout marker — but none is needed either, since no Monday is
 * ever a Sunday: a heading written under any other layout already starts on
 * its Monday and passes through untouched.
 *
 * This matters beyond cosmetics: `removeArchiveWeekSectionsOnOrAfter`
 * compares this against a cutoff Monday to decide which archive sections
 * Starting Point deletes, so a Sunday read as the Monday would shift that
 * boundary by a day in the one direction that spares a week it should
 * remove.
 */
function weekHeadingMonday(headingText, year) {
	const match = headingText.match(WEEK_HEADING_START_RE);
	if (!match) return null;
	const start = new Date(Date.UTC(year, Number(match[1]) - 1, Number(match[2])));
	return start.getUTCDay() === 0 ? addDays(start, 1) : start;
}

/**
 * Line-indexed counterpart to `parseArchiveStructure`: same month/week
 * grouping and the same year-rollover handling, but keeps each week
 * section's `[startLine, endLine)` range (its heading line through the
 * line before the next level 1-3 heading) and each month heading's own
 * line number, so a caller can delete exact line ranges rather than
 * re-deriving them from text offsets a second time.
 */
function parseArchiveLineStructure(noteText, baseYear) {
	const lines = noteText.split('\n');
	const months = [];
	let currentMonth = null;
	let currentYear = baseYear;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const yearMatch = line.match(YEAR_HEADING_RE);
		if (yearMatch) {
			currentYear = Number(yearMatch[1]);
			currentMonth = null;
			continue;
		}
		const monthMatch = line.match(MONTH_HEADING_RE);
		if (monthMatch) {
			currentMonth = { year: currentYear, name: monthMatch[1], startLine: i, weeks: [] };
			months.push(currentMonth);
			continue;
		}
		const weekMatch = line.match(WEEK_HEADING_RE);
		if (weekMatch && currentMonth) {
			const start = i;
			let end = i + 1;
			while (end < lines.length && !ANY_HEADING_RE.test(lines[end])) end++;
			currentMonth.weeks.push({ startLine: start, endLine: end, headingText: weekMatch[1] });
		}
	}
	return { lines, months };
}

/**
 * Removes every archived week section whose own Monday is on or after
 * `cutoffMonday` ("now sits ahead of the new start" per PLAN.md Phase 6),
 * plus any `## <Month>` heading this removal leaves with zero weeks under
 * it. Never touches a month heading that already had zero weeks for an
 * unrelated reason, and never touches the `work-archive` fence itself —
 * this walk only ever sees `## `/`### ` heading lines and the lines
 * directly under them, never the fence line. Returns `{ text,
 * removedHeadings }`; `removedHeadings` is `[]` (and `text === noteText`)
 * when nothing qualifies, so a caller can skip writing/prompting entirely
 * on a no-op.
 */
function removeArchiveWeekSectionsOnOrAfter(noteText, baseYear, cutoffMonday) {
	const { lines, months } = parseArchiveLineStructure(noteText, baseYear);
	const removedHeadings = [];
	const linesToDelete = new Set();

	for (const month of months) {
		let removedAllWeeks = month.weeks.length > 0;
		for (const week of month.weeks) {
			const monday = weekHeadingMonday(week.headingText, month.year);
			if (monday && monday >= cutoffMonday) {
				for (let i = week.startLine; i < week.endLine; i++) linesToDelete.add(i);
				removedHeadings.push(`${month.name} ${month.year}: ${week.headingText}`);
			} else {
				removedAllWeeks = false;
			}
		}
		if (removedAllWeeks) linesToDelete.add(month.startLine);
	}

	if (linesToDelete.size === 0) return { text: noteText, removedHeadings: [] };
	const keptLines = lines.filter((_, idx) => !linesToDelete.has(idx));
	return { text: keptLines.join('\n'), removedHeadings };
}

// ---------------------------------------------------------------------------
// heatmap data (Phase 1): pure bucketing helpers over the completion event
// log. All date/hour math goes through `estParts`, formatting every
// timestamp in America/New_York, so the heatmap's axis stays EST/EDT
// regardless of the machine's local timezone or travel. No markdown is
// involved; every count below comes from `data.completions`.
// ---------------------------------------------------------------------------

/** `{ year, month (1-indexed), day, hour (0-23) }` for epoch-ms `ts`, in America/New_York. */
function estParts(ts) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/New_York',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		hour12: false,
	}).formatToParts(new Date(ts));
	const get = (type) => parts.find((p) => p.type === type).value;
	let hour = Number(get('hour'));
	if (hour === 24) hour = 0; // some ICU builds report midnight as "24" under hour12: false
	return { year: Number(get('year')), month: Number(get('month')), day: Number(get('day')), hour };
}

/** "YYYY-MM-DD" EST calendar-day key for epoch-ms `ts` — the heatmap grid's per-cell bucket key. */
function estDateKey(ts) {
	const { year, month, day } = estParts(ts);
	return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Buckets `completions` by EST calendar day, counting only events whose
 * `tagId` is in `tagSet` (a `Set` of ids), or every event if `tagSet` is
 * `null` (meaning "all tags enabled"). `range`, if given, is `{ start, end }`
 * inclusive epoch-ms bounds. Returns `Map<"YYYY-MM-DD", Map<tagId, count>>`
 * so the grid, hover tooltip, and stats line can all share one pass: a
 * day's total is the sum of its inner map's values.
 */
function bucketByDay(completions, tagSet, range) {
	const result = new Map();
	for (const ev of completions || []) {
		if (range && (ev.ts < range.start || ev.ts > range.end)) continue;
		if (tagSet && !tagSet.has(ev.tagId)) continue;
		const key = estDateKey(ev.ts);
		if (!result.has(key)) result.set(key, new Map());
		const perTag = result.get(key);
		perTag.set(ev.tagId, (perTag.get(ev.tagId) || 0) + 1);
	}
	return result;
}

/**
 * Buckets `completions` by EST hour-of-day (0-23), same `tagSet`/`range`
 * filtering as `bucketByDay`. Returns `Map<tagId, Map<hour, count>>` — one
 * series per tag, feeding the Phase 10 line graph directly.
 */
function bucketByHour(completions, tagSet, range) {
	const result = new Map();
	for (const ev of completions || []) {
		if (range && (ev.ts < range.start || ev.ts > range.end)) continue;
		if (tagSet && !tagSet.has(ev.tagId)) continue;
		const hour = estParts(ev.ts).hour;
		if (!result.has(ev.tagId)) result.set(ev.tagId, new Map());
		const perHour = result.get(ev.tagId);
		perHour.set(hour, (perHour.get(hour) || 0) + 1);
	}
	return result;
}

// ---------------------------------------------------------------------------
// heatmap widget (Phase 2): fence registration, header chrome, and the view
// switching rules. `state` is `{ view: 'week' | 'month' | 'year', cursor:
// Date, mode: 'grid' | 'graph' }`, owned by a render closure exactly like
// `renderCalendarWidget`'s `{ year, month }` — not persisted, matching the
// plan's "settings persist, navigation does not" rule. All date math here
// is local-time (the cursor is a plain `new Date()`, and "today" checks
// compare against another plain `new Date()`); EST is only for bucketing
// completion timestamps (`estParts` et al. above), not for the cursor.
// ---------------------------------------------------------------------------

const HEATMAP_VIEW_LEVEL = { week: 0, month: 1, year: 2 };

/** Sunday-start week boundary for `date`, at local midnight, matching the board's Sunday-start convention (see `getMonthMatrix`). */
function startOfWeekLocal(date) {
	const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
	d.setDate(d.getDate() - d.getDay());
	return d;
}

/** "MM.DD" for a local Date, the heatmap-local counterpart to the board's UTC `formatMonthDay`. */
function formatMonthDayLocal(date) {
	return `${pad2(date.getMonth() + 1)}.${pad2(date.getDate())}`;
}

/** Title text for the heatmap header, shaped to the active view: a bare year, "Month YYYY", or a Sunday-start week range. */
function heatmapTitleFor(view, cursor) {
	if (view === 'year') return `${cursor.getFullYear()}`;
	if (view === 'month') return `${MONTH_NAMES[cursor.getMonth()]} ${cursor.getFullYear()}`;
	const start = startOfWeekLocal(cursor);
	const end = new Date(start);
	end.setDate(end.getDate() + 6);
	return `${formatMonthDayLocal(start)} - ${formatMonthDayLocal(end)}, ${end.getFullYear()}`;
}

/** Steps `cursor` by one unit of `view` ("week" by 7 days, "month" by one month, "year" by one year), in the arrow's `delta` direction (-1 or 1). */
function stepHeatmapCursor(view, cursor, delta) {
	const d = new Date(cursor);
	if (view === 'week') d.setDate(d.getDate() + 7 * delta);
	else if (view === 'month') d.setMonth(d.getMonth() + delta);
	else d.setFullYear(d.getFullYear() + delta);
	return d;
}

/**
 * Narrowing rule (Year to Month, Year to Week, Month to Week): if
 * `fromView`'s period around `cursor` contains today, land on today;
 * otherwise land on that period's earliest moment (Jan 1 for a year,
 * the 1st for a month). The landing date works unchanged for either
 * narrower target view, so this takes only `fromView`, not `toView`.
 */
function narrowHeatmapCursor(fromView, cursor) {
	const today = new Date();
	if (fromView === 'year') {
		if (cursor.getFullYear() === today.getFullYear()) return new Date(today);
		return new Date(cursor.getFullYear(), 0, 1);
	}
	if (fromView === 'month') {
		if (cursor.getFullYear() === today.getFullYear() && cursor.getMonth() === today.getMonth()) {
			return new Date(today);
		}
		return new Date(cursor.getFullYear(), cursor.getMonth(), 1);
	}
	return new Date(cursor);
}

// ---------------------------------------------------------------------------
// heatmap grids (Phase 3/4): pure date-matrix and level helpers feeding the
// year/month/week renderers below. Grid cell dates are local-time, matching
// the cursor (see the comment above); the "YYYY-MM-DD" keys they produce
// (via `isoDateLocal`, already defined in the calendar-widget section) are
// compared directly against `bucketByDay`'s EST-keyed Map, which is accepted
// as equivalent for a machine running in America/New_York per the plan's
// data-model notes — this is the one place that assumption is load-bearing.
// ---------------------------------------------------------------------------

/**
 * Builds a 53-column x 7-row Sunday-start grid of local Dates spanning
 * `year`: column 0 starts on the Sunday on/before Jan 1, and the grid runs
 * 53 full weeks forward regardless of the year's actual week count, so
 * every year renders the same shape. Each cell carries `inRange: false`
 * when its date falls outside `year` (leading days from the prior year,
 * trailing days from the next).
 */
function getYearMatrix(year) {
	const jan1 = new Date(year, 0, 1);
	const start = new Date(year, 0, 1 - jan1.getDay());
	const weeks = [];
	for (let col = 0; col < 53; col++) {
		const week = [];
		for (let row = 0; row < 7; row++) {
			const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + col * 7 + row);
			week.push({ date, inRange: date.getFullYear() === year });
		}
		weeks.push(week);
	}
	return weeks;
}

/** Relative-to-busiest-day level: 0 for no completions, else 1-5 scaled so the busiest day in view lands on 5 and a quiet day still shows contrast rather than five near-identical cells. */
function heatmapLevel(count, maxInView) {
	if (!count || maxInView <= 0) return 0;
	return Math.max(1, Math.min(5, Math.ceil((count / maxInView) * 5)));
}

/** Local-time [start, end] Date bounds (inclusive, start-of-day to start-of-day) for the heatmap's current view, used to scope the color ramp's busiest-day scan. Year excludes the year-grid's leading/trailing padding days; it is strictly Jan 1 - Dec 31. */
function heatmapViewRange(view, cursor) {
	if (view === 'year') {
		return { start: new Date(cursor.getFullYear(), 0, 1), end: new Date(cursor.getFullYear(), 11, 31) };
	}
	if (view === 'month') {
		return {
			start: new Date(cursor.getFullYear(), cursor.getMonth(), 1),
			end: new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0),
		};
	}
	const start = startOfWeekLocal(cursor);
	const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
	return { start, end };
}

/** Sums one day's per-tag counts out of a `bucketByDay` Map; 0 if the day has no entry (nothing completed, or everything completed is filtered out by the tag set). */
function dayTotalFromMap(dayMap, dateKey) {
	const perTag = dayMap.get(dateKey);
	if (!perTag) return 0;
	let total = 0;
	for (const count of perTag.values()) total += count;
	return total;
}

/** Walks every day in `[start, end]` inclusive and returns the highest single-day total in `dayMap`, the denominator for `heatmapLevel` across the current view. */
function maxCountInRange(dayMap, start, end) {
	let max = 0;
	const d = new Date(start);
	while (d <= end) {
		const total = dayTotalFromMap(dayMap, isoDateLocal(d));
		if (total > max) max = total;
		d.setDate(d.getDate() + 1);
	}
	return max;
}

// ---------------------------------------------------------------------------
// heatmap stats (Phase 9): pure helpers over an already-bucketed, unranged
// `bucketByDay` Map (the widget's own `dayMap`, built with `range: null` so
// it spans the whole log) feeding the stats line under the grid. Daily
// average and days active are scoped to the elapsed portion of the current
// view's range (so a still-in-progress year is not diluted by days that
// have not happened yet); longest streak is confined to the view's range;
// current streak is always measured to today regardless of the view, per
// the plan's "navigating to last year does not report a stale current
// streak" rule — which is exactly why it takes no range argument at all.
// ---------------------------------------------------------------------------

/** `[start, min(end, today)]` inclusive, local-midnight bounds — the window "daily average" and "days active" are measured over, so a view whose range extends into the future (this year, before Dec 31) is not averaged against days that have not happened yet. Returns `null` if the whole range is still ahead of today. */
function heatmapElapsedRange(start, end) {
	const today = new Date();
	const todayLocal = new Date(today.getFullYear(), today.getMonth(), today.getDate());
	const effectiveEnd = end < todayLocal ? end : todayLocal;
	if (effectiveEnd < start) return null;
	return { start, end: effectiveEnd };
}

/** Sum of every day's total in `[start, end]` inclusive, from a `bucketByDay` Map. */
function heatmapTotalInRange(dayMap, start, end) {
	let total = 0;
	const d = new Date(start);
	while (d <= end) {
		total += dayTotalFromMap(dayMap, isoDateLocal(d));
		d.setDate(d.getDate() + 1);
	}
	return total;
}

/** Count of days in `[start, end]` inclusive with at least one (tag-filtered) completion. */
function heatmapDaysActiveInRange(dayMap, start, end) {
	let count = 0;
	const d = new Date(start);
	while (d <= end) {
		if (dayTotalFromMap(dayMap, isoDateLocal(d)) > 0) count++;
		d.setDate(d.getDate() + 1);
	}
	return count;
}

/** Longest run of consecutive calendar days with at least one completion, confined to `[start, end]` inclusive — the stats line's view-scoped streak, distinct from `heatmapCurrentStreak` below. */
function heatmapLongestStreakInRange(dayMap, start, end) {
	let longest = 0;
	let current = 0;
	const d = new Date(start);
	while (d <= end) {
		if (dayTotalFromMap(dayMap, isoDateLocal(d)) > 0) {
			current++;
			if (current > longest) longest = current;
		} else {
			current = 0;
		}
		d.setDate(d.getDate() + 1);
	}
	return longest;
}

/** Consecutive days with at least one completion, walking backward from today until the first empty day. Always measured to today, independent of the heatmap's current view/cursor; `dayMap` must be the widget's unranged, full-history Map, not a view-scoped slice, since a streak predating the current view's start must still count. */
function heatmapCurrentStreak(dayMap) {
	let streak = 0;
	const today = new Date();
	const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
	while (dayTotalFromMap(dayMap, isoDateLocal(d)) > 0) {
		streak++;
		d.setDate(d.getDate() - 1);
	}
	return streak;
}

/** The stats line's four numbers for the heatmap's current view/cursor and tag filter, computed from its already-bucketed (unranged) `dayMap`. */
function computeHeatmapStats(dayMap, view, cursor) {
	const range = heatmapViewRange(view, cursor);
	const elapsed = heatmapElapsedRange(range.start, range.end);
	let dailyAverage = 0;
	let daysActive = 0;
	if (elapsed) {
		const elapsedDays = Math.round((elapsed.end - elapsed.start) / 86400000) + 1;
		dailyAverage = heatmapTotalInRange(dayMap, elapsed.start, elapsed.end) / elapsedDays;
		daysActive = heatmapDaysActiveInRange(dayMap, elapsed.start, elapsed.end);
	}
	const longestStreak = heatmapLongestStreakInRange(dayMap, range.start, range.end);
	const currentStreak = heatmapCurrentStreak(dayMap);
	return { dailyAverage, daysActive, longestStreak, currentStreak };
}

// ---------------------------------------------------------------------------
// heatmap graph (Phase 10): hand-rolled inline SVG line chart — the plugin
// has no bundler, so no charting library. X axis is always hour-of-day 0-23
// in EST (from `bucketByHour`); Y is average completions per day, so Week,
// Month, and Year stay directly comparable instead of Year reading roughly
// 52x taller. Geometry constants and pure scaling helpers live here; the
// DOM/SVG construction and the Phase 5 refresh hook are `renderHeatmapGraph`
// / `refreshHeatmapGraph` (methods, below, alongside the grid renderers).
// ---------------------------------------------------------------------------

const HEATMAP_GRAPH_VB_W = 600;
const HEATMAP_GRAPH_VB_H = 240;
// left/bottom carry extra room (beyond tick labels) for the axis titles:
// "Avg. Completions per Day" rotated along the left edge, "Hour of Day
// (EST)" centered under the x-axis tick labels.
const HEATMAP_GRAPH_PAD = { left: 48, right: 12, top: 12, bottom: 40 };
const HEATMAP_GRAPH_TICK_HOURS = [0, 6, 12, 18, 23];

function heatmapGraphPlotWidth() {
	return HEATMAP_GRAPH_VB_W - HEATMAP_GRAPH_PAD.left - HEATMAP_GRAPH_PAD.right;
}

function heatmapGraphPlotHeight() {
	return HEATMAP_GRAPH_VB_H - HEATMAP_GRAPH_PAD.top - HEATMAP_GRAPH_PAD.bottom;
}

/** SVG x-coordinate for `hour` (0-23) across the chart's fixed 0-23 axis. */
function heatmapGraphX(hour) {
	return HEATMAP_GRAPH_PAD.left + (hour / 23) * heatmapGraphPlotWidth();
}

/** SVG y-coordinate for `value` against a `0..yMax` scale; 0 sits on the baseline, `yMax` at the top of the plot area. */
function heatmapGraphY(value, yMax) {
	const h = heatmapGraphPlotHeight();
	return HEATMAP_GRAPH_PAD.top + h - (yMax > 0 ? (value / yMax) * h : 0);
}

/** SVG `points` attribute for a 24-value (hour 0-23) series plotted against `yMax`. */
function heatmapGraphPointsAttr(values, yMax) {
	return values.map((v, h) => `${heatmapGraphX(h)},${heatmapGraphY(v, yMax)}`).join(' ');
}

/** Y-axis upper bound per the plan: the series maximum times 1.15 so the busiest point never touches the top. Never 0, so an all-zero chart (every enabled tag has no completions in range) still draws a real plot area instead of collapsing to a single line. */
function heatmapGraphYMax(rawMax) {
	return rawMax > 0 ? rawMax * 1.15 : 1;
}

/**
 * Epoch-ms `[start, end]` for the heatmap's current local-date view range,
 * inclusive of the end day's last millisecond — the window `bucketByHour`
 * filters against for the graph. Local-time, not EST, the same accepted
 * approximation `heatmapViewRange`'s other callers already rely on for a
 * machine running in America/New_York (see the grid-matrix section header).
 */
function heatmapGraphEpochRange(range) {
	return {
		start: range.start.getTime(),
		end: new Date(range.end.getFullYear(), range.end.getMonth(), range.end.getDate(), 23, 59, 59, 999).getTime(),
	};
}

/** Number of calendar days spanned by `range` (inclusive) — the denominator for "average completions per day" per hour bucket. */
function heatmapGraphDayCount(range) {
	return Math.round((range.end - range.start) / 86400000) + 1;
}

/** "H:00 AM/PM" 12-hour label for an hour 0-23, the graph hover tooltip's title (paired with an explicit "EST" suffix at the call site, since the axis itself carries no timezone-ambiguous date). */
function formatHeatmapHourLabel(hour) {
	const h12 = hour % 12 === 0 ? 12 : hour % 12;
	const suffix = hour < 12 ? 'AM' : 'PM';
	return `${h12}:00 ${suffix}`;
}

/** Parses an "YYYY-MM-DD" date key (local or EST, they share the same string shape) back into a local-midnight Date, the inverse of `isoDateLocal`. */
function parseLocalDateKey(key) {
	const [y, m, d] = key.split('-').map(Number);
	return new Date(y, m - 1, d);
}

/**
 * Recomputes one day's per-tag completion Map directly from the master
 * `completions` log, respecting the active tag filter. Used by the Phase 5
 * live-update path to refresh exactly the one date-key a toggle affected,
 * so a checkbox click never re-buckets the whole log (see `bucketByDay`,
 * which this intentionally does not call).
 */
function dayTotalsFor(completions, tagSet, dateKey) {
	const perTag = new Map();
	for (const ev of completions || []) {
		if (tagSet && !tagSet.has(ev.tagId)) continue;
		if (estDateKey(ev.ts) !== dateKey) continue;
		perTag.set(ev.tagId, (perTag.get(ev.tagId) || 0) + 1);
	}
	return perTag;
}

/**
 * Replaces `weekDateKeysFromMonday`. The "YYYY-MM-DD" keys (calendar
 * components only, no timezone shift, so they compare directly against
 * heatmap date keys) of every day `week` actually spans under the current
 * `WEEK_LAYOUT`, read via `weekSpan(week)` rather than a hardcoded
 * Sunday-to-Saturday padding around `week.monday`. Returns `[]` for a
 * falsy `week` or `week.monday`.
 *
 * Consequence, deliberately kept (see Phase 7 of the plan): under
 * `mon-fri`, this no longer includes the Saturday/Sunday that used to be
 * padded on either side of the five stored weekdays. Clicking those two
 * days in the heatmap now falls through to "no archived week found"
 * instead of "this week is not archived yet" — correct, since no
 * `mon-fri` archive heading ever covers them.
 */
function liveWeekDateKeys(week) {
	if (!week || !week.monday) return [];
	const { start, end } = weekSpan(week);
	const totalDays = Math.round((end - start) / (24 * 3600 * 1000));
	const keys = [];
	for (let i = 0; i <= totalDays; i++) {
		const d = addDays(start, i);
		keys.push(`${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`);
	}
	return keys;
}

/**
 * Whether `dateKey` ("YYYY-MM-DD") falls inside the archive week whose
 * heading spans `MM.DD` `start` to `end` and was filed under `monthYear`
 * (the calendar year of the `## <Month>` section it's filed under, from
 * `parseArchiveStructure`). Week headings carry no year of their own, so
 * the year check is load-bearing: `07.23` with no year match would
 * otherwise land on a 2026 week just because a future year's `07.23`
 * shares the same `MM.DD`. A week that wraps the year boundary
 * (`start > end`, e.g. "12.28 - 01.03") spans `monthYear` for its back
 * half and `monthYear + 1` for its front half.
 */
function dateKeyInArchiveWeek(dateKey, monthYear, start, end) {
	const targetYear = Number(dateKey.slice(0, 4));
	const target = dateKey.slice(5).replace('-', '.'); // "YYYY-MM-DD" -> "MM.DD"
	if (start <= end) return targetYear === monthYear && target >= start && target <= end;
	return (targetYear === monthYear && target >= start) || (targetYear === monthYear + 1 && target <= end);
}

/**
 * Finds the archive week heading (if any) whose `MM.DD - MM.DD` range, on
 * its section's actual calendar year, contains `dateKey` ("YYYY-MM-DD"),
 * scanning `structure.months` in document order. Returns `null` if
 * `structure` is `null` or no week's range contains the day — including a
 * day that is still in This Week or Next Week, or a day in a year nothing
 * has been archived under yet, both of which correctly have no heading.
 */
function findArchiveWeekHeading(structure, dateKey) {
	if (!structure) return null;
	for (const month of structure.months) {
		for (const week of month.weeks) {
			const m = week.heading.match(/(\d{2}\.\d{2}) - (\d{2}\.\d{2})/);
			if (!m) continue;
			if (dateKeyInArchiveWeek(dateKey, month.year, m[1], m[2])) return week.heading;
		}
	}
	return null;
}

/**
 * Title-click picker for the heatmap header, shaped to the active view:
 * - Week view: the cursor month as a calendar grid; hovering highlights a
 *   whole row, clicking a row selects that Sunday-start week.
 * - Month view: an Apple-Calendar-style year of 12 mini-months, each a
 *   real 7-column day grid from `getMonthMatrix`, cursor month highlighted;
 *   clicking anywhere in a month selects it.
 * - Year view: a grid of years with completion data plus the current year,
 *   cursor year highlighted.
 * Always just sets the cursor via `onSelect` and closes; the caller
 * re-renders the heatmap widget.
 */
class HeatmapPeriodPickerModal extends Modal {
	constructor(app, plugin, view, cursor, onSelect) {
		super(app);
		this.plugin = plugin;
		this.view = view;
		this.cursor = cursor;
		this.onSelect = onSelect;
	}

	onOpen() {
		this.modalEl.addClass('work-heatmap-picker-modal');
		if (this.view === 'week') this.renderWeekPicker();
		else if (this.view === 'month') this.renderMonthPicker();
		else this.renderYearPicker();
	}

	onClose() {
		this.contentEl.empty();
	}

	select(date) {
		this.onSelect(date);
		this.close();
	}

	renderWeekPicker() {
		this.titleEl.setText(`${MONTH_NAMES[this.cursor.getMonth()]} ${this.cursor.getFullYear()}`);
		const { contentEl } = this;

		const weekdayRow = contentEl.createDiv({ cls: 'work-heatmap-picker-weekdays' });
		for (const label of WEEKDAY_SHORT_LABELS) {
			weekdayRow.createDiv({ cls: 'work-heatmap-picker-weekday', text: label });
		}

		const matrix = getMonthMatrix(this.cursor.getFullYear(), this.cursor.getMonth());
		const cursorWeekStart = startOfWeekLocal(this.cursor).getTime();
		const grid = contentEl.createDiv({ cls: 'work-heatmap-picker-week-grid' });
		for (let row = 0; row < 6; row++) {
			const weekDates = matrix.slice(row * 7, row * 7 + 7);
			const weekRow = grid.createDiv({ cls: 'work-heatmap-picker-week-row' });
			if (startOfWeekLocal(weekDates[0]).getTime() === cursorWeekStart) weekRow.addClass('is-selected');
			for (const date of weekDates) {
				const cell = weekRow.createDiv({ cls: 'work-heatmap-picker-day', text: String(date.getDate()) });
				if (date.getMonth() !== this.cursor.getMonth()) cell.addClass('is-other-month');
			}
			weekRow.addEventListener('click', () => this.select(weekDates[0]));
		}
	}

	renderMonthPicker() {
		const year = this.cursor.getFullYear();
		this.titleEl.setText(`${year}`);
		const { contentEl } = this;

		const grid = contentEl.createDiv({ cls: 'work-heatmap-picker-month-grid' });
		for (let m = 0; m < 12; m++) {
			const monthBox = grid.createDiv({ cls: 'work-heatmap-picker-mini-month' });
			if (m === this.cursor.getMonth()) monthBox.addClass('is-selected');
			monthBox.createDiv({ cls: 'work-heatmap-picker-mini-month-label', text: MONTH_NAMES[m].slice(0, 3) });

			const miniWeekdays = monthBox.createDiv({ cls: 'work-heatmap-picker-mini-weekdays' });
			for (const label of WEEKDAY_SHORT_LABELS) {
				miniWeekdays.createDiv({ cls: 'work-heatmap-picker-mini-weekday', text: label.slice(0, 1) });
			}

			const miniGrid = monthBox.createDiv({ cls: 'work-heatmap-picker-mini-grid' });
			for (const date of getMonthMatrix(year, m)) {
				const cell = miniGrid.createDiv({ cls: 'work-heatmap-picker-mini-day', text: String(date.getDate()) });
				if (date.getMonth() !== m) cell.addClass('is-other-month');
			}
			monthBox.addEventListener('click', () => this.select(new Date(year, m, 1)));
		}
	}

	renderYearPicker() {
		this.titleEl.setText('Select year');
		const { contentEl } = this;

		const years = new Set([new Date().getFullYear()]);
		for (const ev of this.plugin.data.completions || []) years.add(estParts(ev.ts).year);
		const sorted = [...years].sort((a, b) => a - b);

		const grid = contentEl.createDiv({ cls: 'work-heatmap-picker-year-grid' });
		for (const year of sorted) {
			const cell = grid.createDiv({ cls: 'work-heatmap-picker-year', text: String(year) });
			if (year === this.cursor.getFullYear()) cell.addClass('is-selected');
			cell.addEventListener('click', () => this.select(new Date(year, 0, 1)));
		}
	}
}

/** Whether `tagId` counts under the heatmap's saved filter: every tag when `enabledTagIds` is `null` (the default), otherwise only ids present in that explicit array. */
function heatmapTagEnabled(heatmapData, tagId) {
	const ids = heatmapData && heatmapData.enabledTagIds;
	if (!Array.isArray(ids)) return true;
	return ids.includes(tagId);
}

/**
 * Tag Menu modal: every tag (live plus retired) laid out in centered rows
 * of five — swatch, name, toggle, mirroring the Task Menu tag chip with
 * the X replaced by a toggle — with Toggle All On/Off above the grid and a
 * Color scheme dropdown (Lime/Ice) below it. Both selections write
 * straight to `data.json`; the modal's own grid re-renders immediately,
 * and the heatmap widget behind it re-renders once, on close.
 */
class HeatmapTagMenuModal extends Modal {
	constructor(app, plugin, onClose) {
		super(app);
		this.plugin = plugin;
		this.onCloseCallback = onClose;
	}

	onOpen() {
		this.titleEl.setText('Tag Menu');
		this.modalEl.addClass('work-heatmap-tag-menu-modal');
		this.render();
	}

	onClose() {
		this.contentEl.empty();
		if (this.onCloseCallback) this.onCloseCallback();
	}

	allTags() {
		return [...(this.plugin.data.tags || []), ...(this.plugin.data.retiredTags || [])];
	}

	setEnabledIds(ids) {
		this.plugin.data.heatmap.enabledTagIds = ids;
		this.plugin.scheduleSave();
		this.render();
	}

	toggleTag(tagId) {
		const current = this.plugin.data.heatmap.enabledTagIds;
		let ids;
		if (!Array.isArray(current)) {
			// Currently "all on" (null): disable just this one by
			// materializing the explicit list as every other tag.
			ids = this.allTags()
				.map((t) => t.id)
				.filter((id) => id !== tagId);
		} else if (current.includes(tagId)) {
			ids = current.filter((id) => id !== tagId);
		} else {
			ids = [...current, tagId];
		}
		this.setEnabledIds(ids);
	}

	render() {
		const { contentEl } = this;
		contentEl.empty();

		const toggleAllRow = contentEl.createDiv({ cls: 'work-heatmap-tag-menu-toggle-all' });
		const allOnBtn = toggleAllRow.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Toggle All On' });
		allOnBtn.addEventListener('click', () => this.setEnabledIds(null));
		const allOffBtn = toggleAllRow.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Toggle All Off' });
		allOffBtn.addEventListener('click', () => this.setEnabledIds([]));

		const tags = this.allTags();
		const grid = contentEl.createDiv({ cls: 'work-heatmap-tag-menu-grid' });
		if (!tags.length) {
			grid.createEl('p', { cls: 'work-tm-tag-manager-empty', text: 'No tags yet.' });
		}
		for (const tag of tags) {
			const row = grid.createDiv({ cls: 'work-heatmap-tag-menu-row' });
			const swatch = row.createDiv({ cls: 'work-tm-tag-swatch' });
			swatch.style.backgroundColor = tag.color;
			row.createSpan({ cls: 'work-heatmap-tag-menu-name', text: tag.name });
			const toggle = row.createDiv({ cls: 'work-heatmap-tag-menu-toggle' });
			toggle.toggleClass('is-on', heatmapTagEnabled(this.plugin.data.heatmap, tag.id));
			toggle.addEventListener('click', () => this.toggleTag(tag.id));
		}

		const schemeRow = contentEl.createDiv({ cls: 'work-tm-field-row work-heatmap-tag-menu-scheme-row' });
		schemeRow.createEl('label', { text: 'Color scheme' });
		const schemeSelect = schemeRow.createEl('select', { cls: 'work-tm-select' });
		schemeSelect.createEl('option', { value: 'lime', text: 'Lime' });
		schemeSelect.createEl('option', { value: 'ice', text: 'Ice' });
		schemeSelect.value = this.plugin.data.heatmap.colorScheme || 'lime';
		schemeSelect.addEventListener('change', () => {
			this.plugin.data.heatmap.colorScheme = schemeSelect.value;
			this.plugin.scheduleSave();
		});
	}
}

// ---------------------------------------------------------------------------
// settings tab (Phase 2)
// ---------------------------------------------------------------------------

/**
 * Suggests vault markdown files for a note-path text field: matches the
 * typed text anywhere in the path, exact-prefix matches ranked first,
 * basename shown over path — the same convention Obsidian's own
 * Attachment-folder suggester uses. Only constructed when `AbstractInputSuggest`
 * exists in the installed Obsidian build; `WorkDashboardSettingTab` falls
 * back to a plain text field otherwise (see Phase 2's stop condition).
 */
class NotePathSuggest extends AbstractInputSuggest {
	constructor(app, inputEl, onChoose) {
		super(app, inputEl);
		this.onChoose = onChoose;
	}

	getSuggestions(query) {
		const q = (query || '').toLowerCase();
		const files = this.app.vault.getMarkdownFiles();
		const matches = q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
		matches.sort((a, b) => {
			const aPath = a.path.toLowerCase();
			const bPath = b.path.toLowerCase();
			const aPrefix = aPath.startsWith(q) ? 0 : 1;
			const bPrefix = bPath.startsWith(q) ? 0 : 1;
			if (aPrefix !== bPrefix) return aPrefix - bPrefix;
			return a.basename.localeCompare(b.basename);
		});
		return matches.slice(0, 50);
	}

	renderSuggestion(file, el) {
		el.createDiv({ cls: 'work-dashboard-suggest-basename', text: file.basename });
		el.createDiv({ cls: 'work-dashboard-suggest-path', text: file.path });
	}

	selectSuggestion(file) {
		this.setValue(file.path);
		this.close();
		this.onChoose(file.path);
	}
}

/**
 * Folder counterpart to `NotePathSuggest`, for the **New note location**
 * field: same typed-text-anywhere matching, exact-prefix-first ranking,
 * same `AbstractInputSuggest`-availability fallback, but over
 * `vault.getAllLoadedFiles()` filtered to `TFolder` instead of markdown
 * files. The vault root folder's own `path` is `/`, which is never a
 * value `buildNewNotePath` expects (it treats `''` as "vault root," the
 * same convention Obsidian's own "Default location for new notes" setting
 * uses) — `selectSuggestion` maps `/` to `''` before handing it back.
 */
class FolderSuggest extends AbstractInputSuggest {
	constructor(app, inputEl, onChoose) {
		super(app, inputEl);
		this.onChoose = onChoose;
	}

	getSuggestions(query) {
		const q = (query || '').toLowerCase();
		const folders = this.app.vault.getAllLoadedFiles().filter((f) => f instanceof TFolder);
		const matches = q ? folders.filter((f) => f.path.toLowerCase().includes(q)) : folders;
		matches.sort((a, b) => {
			const aPath = a.path.toLowerCase();
			const bPath = b.path.toLowerCase();
			const aPrefix = aPath.startsWith(q) ? 0 : 1;
			const bPrefix = bPath.startsWith(q) ? 0 : 1;
			if (aPrefix !== bPrefix) return aPrefix - bPrefix;
			return aPath.localeCompare(bPath);
		});
		return matches.slice(0, 50);
	}

	renderSuggestion(folder, el) {
		el.setText(folder.path === '/' ? '/ (vault root)' : folder.path);
	}

	selectSuggestion(folder) {
		const value = folder.path === '/' ? '' : folder.path;
		this.setValue(value);
		this.close();
		this.onChoose(value);
	}
}

/**
 * Validates a settings path field against the live vault and returns a
 * status the caller renders as an inline message: 'empty' (nothing typed
 * yet), 'missing' (no vault entry at that path), 'folder' (the path
 * resolves to a folder, not a note), or 'ok' (resolves to a markdown file).
 * Shared by both path fields and re-run on every keystroke and on tab open.
 */
function validateNotePath(vault, path) {
	if (!path) return { status: 'empty' };
	const entry = vault.getAbstractFileByPath(path);
	if (!entry) return { status: 'missing' };
	if (entry instanceof TFolder) return { status: 'folder' };
	if (entry instanceof TFile && path.endsWith('.md')) return { status: 'ok', path: entry.path };
	return { status: 'missing' };
}

/**
 * Builds a full, well-formed vault path for "Create note here": takes
 * only the *name* out of whatever was typed into a path field — anything
 * before the last `/` is discarded, since the typed text was never
 * guaranteed to be a real folder path and may not even end in `.md` (see
 * the Phase 4 deviation below: typing a bare name like "dwjaiodaw" and
 * choosing the old Move option renamed the existing note to that exact
 * extension-less string, which Obsidian then couldn't resolve as a note
 * at all) — appends `.md` if it's missing, and prefixes the configured
 * `newNoteFolder` (empty means the vault root, the same convention
 * Obsidian's own "Default location for new notes" setting uses for its
 * "Vault folder" option).
 */
function buildNewNotePath(typedPath, folder) {
	const trimmed = (typedPath || '').trim();
	const lastSlash = trimmed.lastIndexOf('/');
	let name = lastSlash === -1 ? trimmed : trimmed.slice(lastSlash + 1);
	name = name.trim() || 'Untitled';
	if (!name.toLowerCase().endsWith('.md')) name += '.md';
	const cleanFolder = (folder || '').trim().replace(/\/+$/, '');
	return cleanFolder ? `${cleanFolder}/${name}` : name;
}

/**
 * Phase 3's only entry point for writing into a note that already has
 * content: lists the fences it is missing and offers Append (adds just
 * those fences at the end of the note, existing content untouched) or
 * Cancel. No other code path ever writes into a non-empty note.
 */
class InsertBlocksModal extends Modal {
	constructor(app, plugin, file, missingFenceIds, isShared) {
		super(app);
		this.plugin = plugin;
		this.file = file;
		this.missingFenceIds = missingFenceIds;
		this.isShared = isShared;
	}

	onOpen() {
		this.titleEl.setText('Insert dashboard blocks');
		const { contentEl } = this;
		const plural = this.missingFenceIds.length === 1 ? '' : 's';
		const names = this.missingFenceIds.map((id) => '`' + id + '`').join(', ');
		contentEl.createEl('p', {
			text: `"${this.file.path}" has content but is missing ${names}. Append the missing block${plural} to the end of the note? Everything already there is left untouched.`,
		});

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const appendBtn = actions.createEl('button', {
			cls: 'work-btn work-btn-primary',
			text: 'Append the missing blocks',
		});
		appendBtn.addEventListener('click', () => {
			this.close();
			this.plugin.appendMissingFences(this.file, this.missingFenceIds, this.isShared);
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Phase 4: opened from `WorkDashboardSettingTab#commitPath` when a path
 * field commits to a value different from the one that was there, and a
 * note still exists at the *old* path. No branch here ever deletes a
 * note — see PLAN.md Phase 4's design decision "path changes move, never
 * delete".
 *
 * There is no "Move" option. There was one — `fileManager.renameFile` on
 * the old note — but moving a note to relocate it is already handled by
 * drag-and-drop (`handleVaultRename` follows it automatically), Move
 * duplicated that with none of drag-and-drop's safety, and typing a bare
 * name with no folder or `.md` extension and choosing Move renamed the
 * existing note to that exact literal string, which Obsidian could then
 * no longer resolve as a note at all — see the Phase 4 deviation entry
 * below for the full bug. Removed rather than fixed in place.
 */
class PathChangeModal extends Modal {
	constructor(app, plugin, settingTab, { settingsKey, oldPath, newPath, onDone, onCancel, onCleanup }) {
		super(app);
		this.plugin = plugin;
		this.settingTab = settingTab;
		this.settingsKey = settingsKey;
		this.oldPath = oldPath;
		this.newPath = newPath;
		this.onDone = onDone;
		this.onCancel = onCancel;
		this.onCleanup = onCleanup;
		// Set to true by Create note here / Use this note, right before
		// each calls `this.close()` — never by Cancel, the built-in "x"
		// button, Esc, or a backdrop click, all of which close the modal
		// without going through either of our own button handlers.
		// `onClose` reads this to tell the two cases apart.
		this.resolved = false;
	}

	/**
	 * By the time this modal is constructed, `commitPath` has already
	 * ruled out the one case that does not belong here at all: a target
	 * that exists but is genuinely empty. That case commits directly with
	 * no prompt, the same as pointing at any other empty note (see Phase
	 * 3's "an empty note gets filled in... no prompt" rule) — "a note
	 * already exists there" is not itself a reason to ask, an existing
	 * note with real content to protect is. So a target file found here
	 * is guaranteed to have real content.
	 */
	onOpen() {
		const { contentEl } = this;
		const targetFile = resolveMarkdownFile(this.app.vault, this.newPath);
		if (targetFile) {
			this.renderOccupied(contentEl);
		} else {
			this.renderEmpty(contentEl);
		}
	}

	/**
	 * `createPath` is computed once, up front, via `buildNewNotePath` —
	 * never the raw `this.newPath` text as typed. That guarantees a real
	 * `.md` name and places the note in the vault's configured
	 * `newNoteFolder` (empty = vault root), the same "be explicit about
	 * where" approach as Obsidian's own "Default location for new notes"
	 * setting, rather than creating a file at whatever literal string was
	 * typed into the field.
	 */
	renderEmpty(contentEl) {
		const createPath = buildNewNotePath(this.newPath, this.plugin.data.settings.newNoteFolder);
		this.titleEl.setText('Nothing exists at this location yet');
		contentEl.createEl('p', {
			text: `"${this.oldPath}" is being pointed somewhere that doesn't exist yet. "Create note here" makes a new note at "${createPath}" — the folder set in Settings → Work Dashboard → New note location — and fills it in automatically. To move "${this.oldPath}" itself to a different path instead, drag and drop it in the file explorer; that already works and carries its content with it.`,
		});
		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const createBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Create note here' });
		createBtn.addEventListener('click', () => {
			this.resolved = true;
			this.close();
			this.createBlankAndCommit(createPath);
		});
	}

	renderOccupied(contentEl) {
		this.titleEl.setText('Existing content at this location');
		contentEl.createEl('p', {
			text: `"${this.newPath}" already has its own content. Choosing "Use this note" points this setting at it and leaves it exactly as it is — nothing is deleted or overwritten, and "${this.oldPath}" stays where it is too, just no longer configured here. If "${this.newPath}" turns out to be missing any of its own dashboard blocks, you'll get one more prompt right after this one to add just those.`,
		});
		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const useBtn = actions.createEl('button', {
			cls: 'work-btn work-btn-primary',
			text: 'Use this note',
		});
		useBtn.addEventListener('click', () => {
			this.resolved = true;
			this.close();
			this.useExistingAndCommit();
		});
	}

	/**
	 * Writes the new path into settings and re-applies, before the move
	 * itself runs — not after. `fileManager.renameFile` below also fires
	 * `vault.on('rename')`, and committing the new path first means the
	 * plugin's own rename handler no longer finds `oldPath` in settings by
	 * the time that event arrives, so the two listeners never race to set
	 * the same key twice.
	 */
	async commitPathOnly() {
		const settings = this.plugin.data.settings;
		settings[this.settingsKey] = this.newPath;
		this.plugin.applySettings();
		await this.plugin.flushSave();
		this.settingTab.renderSameNoteWarning();
		if (this.onDone) this.onDone(this.newPath);
	}

	/**
	 * Creates `createPath` (already normalized by `renderEmpty` via
	 * `buildNewNotePath` — never the raw typed text), commits settings to
	 * *that* real path rather than whatever was typed, then runs Phase
	 * 3's populate so the new note is usable immediately rather than
	 * blank. Wrapped in try/catch: `vault.create`/`createFolder` failing
	 * (e.g. something unexpectedly already at that exact path) now
	 * reports a Notice and leaves settings untouched, instead of the
	 * commit silently never running because an unawaited rejection in the
	 * button's fire-and-forget call stopped execution before it — the
	 * second half of the same bug `buildNewNotePath` fixes the first half
	 * of.
	 */
	async createBlankAndCommit(createPath) {
		try {
			const parentPath = createPath.split('/').slice(0, -1).join('/');
			if (parentPath && !this.app.vault.getAbstractFileByPath(parentPath)) {
				await this.app.vault.createFolder(parentPath);
			}
			if (!this.app.vault.getAbstractFileByPath(createPath)) {
				await this.app.vault.create(createPath, '');
			}
		} catch (err) {
			new Notice(`[work-dashboard] could not create "${createPath}": ${err && err.message ? err.message : err}`);
			return;
		}
		this.newPath = createPath;
		await this.commitPathOnly();
		await this.plugin.populateConfiguredNote(createPath);
		// `commitPathOnly` already called `onDone`, which re-renders the
		// status line via the `statusEl` closure `commitPath` built it
		// with — but that ran before `populateConfiguredNote` had a
		// chance to learn whether `createPath` is missing any fences.
		// Calling it again now that it has is the only way to reach that
		// closure from here; a brand-new note always finishes this branch
		// complete, so this is mostly future-proofing, but keeps this
		// call site consistent with `applyPathCommit`'s equivalent second
		// render.
		if (this.onDone) this.onDone(createPath);
		await this.plugin.refreshAllMarkdownViews();
		new Notice(`[work-dashboard] created "${createPath}" and filled it in`);
	}

	/** Occupied branch: repoints settings at the already-existing target note. Phase 3's three branches then apply to it like any newly configured path — a no-op if it is already fully populated. */
	async useExistingAndCommit() {
		await this.commitPathOnly();
		await this.plugin.populateConfiguredNote(this.newPath);
		// Same reasoning as `createBlankAndCommit` above: the first
		// `onDone` call (inside `commitPathOnly`) rendered the status line
		// before `populateConfiguredNote` could know whether
		// `this.newPath` is missing a fence — e.g. the target note
		// already existed but wasn't fully scaffolded, exactly the case
		// this branch exists for. Re-run it now that branch 2/3 has set
		// `fenceCompleteness` for it.
		if (this.onDone) this.onDone(this.newPath);
		await this.plugin.refreshAllMarkdownViews();
	}

	/**
	 * Fires on every exit path — Cancel, the built-in "x" button, Esc, a
	 * backdrop click, or any of the action buttons above, all of which
	 * call `this.close()` and let Obsidian's own Modal lifecycle invoke
	 * this — so `onCleanup` always runs exactly once regardless of how
	 * the modal closed. This is what lets `commitPath` safely clear its
	 * `pendingPathCommit` guard: before this existed, a stray second
	 * commit for the same field (a blur firing moments after a suggester
	 * selection already in flight, for the same unresolved value) could
	 * open a second `PathChangeModal` on top of the first, and clicking a
	 * button only closed the top one — the exact "clicked Cancel, the
	 * popup did not go away" symptom.
	 *
	 * `onCancel` fires only when `this.resolved` is still false — Cancel,
	 * "x", Esc, or clicking away, never one of Move / Create blank note
	 * there / Use this note, each of which sets `resolved` before calling
	 * `close()`. Dismissing the modal this way never wrote the new path
	 * into settings in the first place (only `commitPathOnly`, called from
	 * the three action methods, does that), but the text field itself was
	 * already showing the typed/chosen new value the whole time this
	 * modal was deciding what to do with it — `onCancel` snaps that field
	 * back to the path that is actually still configured, so the field
	 * never visually "stays on" a route that was never actually committed.
	 */
	onClose() {
		this.contentEl.empty();
		if (this.onCleanup) this.onCleanup();
		if (!this.resolved && this.onCancel) this.onCancel();
	}
}

/**
 * Phase 5: confirms a restore before it overwrites anything, naming
 * exactly what gets replaced — every plugin data field in `data.json` and
 * the full text of both currently-configured notes — against the backup's
 * own timestamp and label. `plugin.restoreBackup` itself writes a fresh
 * pre-restore backup first, so declining here costs nothing and accepting
 * is always itself undoable via another restore.
 */
class RestoreBackupModal extends Modal {
	constructor(app, plugin, settingTab, backupEntry) {
		super(app);
		this.plugin = plugin;
		this.settingTab = settingTab;
		this.backupEntry = backupEntry;
	}

	onOpen() {
		this.titleEl.setText('Restore backup');
		const { contentEl } = this;
		const settings = this.plugin.data.settings || {};
		const dashboardPath = settings.dashboardNotePath || '(not set)';
		const archivePath = settings.archiveNotePath || '(not set)';
		contentEl.createEl('p', {
			text: `This replaces all plugin data (tasks, tags, events, completions, settings) and the full text of "${dashboardPath}" and "${archivePath}" with the state saved ${this.backupEntry.timestamp} ("${this.backupEntry.label}"). A fresh backup of the current state is written first, so this is itself undoable.`,
		});
		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const restoreBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Restore' });
		restoreBtn.addEventListener('click', () => {
			this.close();
			this.runRestore();
		});
	}

	async runRestore() {
		try {
			await this.plugin.restoreBackup(this.backupEntry.path);
			new Notice('[work-dashboard] backup restored');
			if (this.settingTab) this.settingTab.display();
		} catch (err) {
			new Notice(`[work-dashboard] restore failed: ${err && err.message ? err.message : err}`);
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Phase 6: date picker for Starting Point, styled like
 * `RollWeekConfirmModal` (Cancel/Confirm bottom-right). Defaults to today.
 * Confirm hands the chosen date to `plugin.beginStartingPoint`, which
 * writes a backup before doing anything else and then branches on
 * whether this is a fresh install or an existing one moving earlier or
 * later — see that method's own doc comment for the three-way split.
 */
class StartingPointModal extends Modal {
	constructor(app, plugin, settingTab) {
		super(app);
		this.plugin = plugin;
		this.settingTab = settingTab;
	}

	onOpen() {
		this.titleEl.setText('Starting Point');
		const { contentEl } = this;
		contentEl.createEl('p', {
			text: 'Sets which week your boards start on, and anchors your archive.',
		});

		const fieldWrap = contentEl.createDiv({ cls: 'work-dashboard-starting-point-field' });
		fieldWrap.createEl('label', { text: 'Date', attr: { for: 'work-dashboard-starting-point-date' } });
		const input = fieldWrap.createEl('input', {
			type: 'date',
			attr: { id: 'work-dashboard-starting-point-date' },
		});
		input.value = todayIsoDateLocal();

		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const confirmBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Confirm' });
		confirmBtn.addEventListener('click', () => {
			if (!input.value) {
				new Notice('[work-dashboard] pick a date first');
				return;
			}
			const chosenDate = parseIsoDate(input.value);
			this.close();
			this.plugin.beginStartingPoint(chosenDate, this.settingTab);
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Starting Point's confirm #1 for a past date on an existing install:
 * states exactly what gets cleared, with counts read from the live data,
 * and that the archive note is not touched by this step (confirm #2,
 * offered separately right after acceptance, is what might touch it).
 */
class StartingPointPastConfirmModal extends Modal {
	constructor(app, plugin, counts, onConfirm) {
		super(app);
		this.plugin = plugin;
		this.counts = counts;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		this.titleEl.setText('Starting Point: move to an earlier week');
		const { contentEl } = this;
		contentEl.createEl('p', {
			text: `This clears ${this.counts.completionsCount} completion event(s) and ${this.counts.eventsCount} calendar event(s) and re-anchors This Week / Next Week. Your archive note is not touched by this step — a separate prompt right after this one offers to remove any archive sections that now sit ahead of the new start.`,
		});
		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const confirmBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Clear and re-anchor' });
		confirmBtn.addEventListener('click', () => {
			this.close();
			this.onConfirm();
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Starting Point's confirm #2, offered only when at least one archive
 * section now sits on or after the new start. Declining ("Leave it")
 * leaves the archive note exactly as it was — this modal only ever
 * fires once, right after confirm #1 accepts, never on its own.
 */
class StartingPointArchiveTrimModal extends Modal {
	constructor(app, plugin, headings, onConfirm) {
		super(app);
		this.plugin = plugin;
		this.headings = headings;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		this.titleEl.setText('Remove archive sections ahead of the new start?');
		const { contentEl } = this;
		const plural = this.headings.length === 1 ? '' : 's';
		contentEl.createEl('p', {
			text: `${this.headings.length} archive week section${plural} now sit on or after your new starting week. Declining leaves the archive note exactly as it is.`,
		});
		const list = contentEl.createEl('ul');
		for (const heading of this.headings) list.createEl('li', { text: heading });
		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Leave it' });
		cancelBtn.addEventListener('click', () => this.close());
		const confirmBtn = actions.createEl('button', {
			cls: 'work-btn work-btn-primary',
			text: 'Remove these sections',
		});
		confirmBtn.addEventListener('click', () => {
			this.close();
			this.onConfirm();
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Starting Point's confirm for a future date: states how many weeks will
 * be fast-forwarded (each rolled into the archive in order, so nothing is
 * lost) and where This Week lands. Zero weeks (the chosen week is already
 * the current one) still confirms, worded as a plain re-anchor with
 * nothing rolled.
 */
class StartingPointFastForwardModal extends Modal {
	constructor(app, plugin, weeksToRoll, chosenDate, onConfirm) {
		super(app);
		this.plugin = plugin;
		this.weeksToRoll = weeksToRoll;
		this.chosenDate = chosenDate;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		this.titleEl.setText('Starting Point: fast-forward');
		const { contentEl } = this;
		const targetLabel = formatIsoDate(this.chosenDate);
		contentEl.createEl('p', {
			text:
				this.weeksToRoll > 0
					? `This fast-forwards ${this.weeksToRoll} week(s), rolling each into the archive in order so no records are lost, and lands This Week on the week of ${targetLabel}.`
					: `This anchors your boards to the week of ${targetLabel}, which is already where This Week is — nothing is rolled.`,
		});
		const actions = contentEl.createDiv({ cls: 'work-tm-modal-actions' });
		const cancelBtn = actions.createEl('button', { cls: 'work-btn', text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());
		const confirmBtn = actions.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Confirm' });
		confirmBtn.addEventListener('click', () => {
			this.close();
			this.onConfirm();
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

class WorkDashboardSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
		// Guards against a second `PathChangeModal` opening for the same
		// settings key while one is still open and undecided — see
		// `commitPath`'s doc comment.
		this.pendingPathCommit = new Set();
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();

		this.renderPathSetting(containerEl, {
			name: 'Dashboard note',
			desc: 'The note that renders your calendar, week boards, and heatmap.',
			settingsKey: 'dashboardNotePath',
		});

		this.renderPathSetting(containerEl, {
			name: 'Archive note',
			desc: 'The note that finished weeks get written into when you Roll Week.',
			settingsKey: 'archiveNotePath',
		});

		this.renderStartingPointSetting(containerEl);

		this.renderWeekLayoutSetting(containerEl);

		this.renderDefaultTaskTypeSetting(containerEl);

		this.renderNewNoteFolderSetting(containerEl);

		this.sameNoteWarningEl = containerEl.createDiv();
		this.renderSameNoteWarning();

		this.renderBackupsSection(containerEl);
	}

	/**
	 * Phase 6: a single button, directly below the two path fields per
	 * the plan. `StartingPointModal` does the actual date picking and
	 * confirmation; this just opens it. `ARCHIVE_NOTE_YEAR`'s old
	 * compile-time-constant role is deliberately absent from the UI —
	 * `settings.archiveBaseYear` is derived from whatever date Starting
	 * Point is confirmed with (see `applySettings`) and never shown as
	 * its own field.
	 */
	renderStartingPointSetting(containerEl) {
		new Setting(containerEl)
			.setName('Starting Point')
			.setDesc('Sets which week your boards start on, and anchors your archive. (v0.3.1)')
			.addButton((btn) => {
				btn.setButtonText('Starting Point');
				btn.onClick(() => new StartingPointModal(this.app, this.plugin, this).open());
			});
	}

	/**
	 * Phase 8: which days the board shows. `WorkDashboardPlugin#changeWeekLayout`
	 * owns the actual switch — adding blank days on a lengthening change,
	 * blocking a shortening change that would drop items until the owner
	 * decides, and just flipping `settings.weekLayout` for a start-day-only
	 * change (`mon-sun` <-> `sun-sat`) — so this dropdown is just a trigger
	 * for that, and reverts its own displayed value if the switch didn't
	 * go through (blocked, then cancelled).
	 */
	renderWeekLayoutSetting(containerEl) {
		const settings = this.plugin.data.settings;
		new Setting(containerEl)
			.setName('Week layout')
			.setDesc('Which days your board shows. Changing this keeps all your existing tasks.')
			.addDropdown((dropdown) => {
				dropdown.addOption('mon-fri', 'Monday to Friday');
				dropdown.addOption('sun-sat', 'Sunday to Saturday');
				dropdown.addOption('mon-sun', 'Monday to Sunday');
				dropdown.setValue(settings.weekLayout || 'mon-fri');
				dropdown.onChange(async (value) => {
					const applied = await this.plugin.changeWeekLayout(value);
					if (!applied) dropdown.setValue(settings.weekLayout || 'mon-fri');
				});
			});
	}

	/** Phase 4: which type Add Task preselects. `AddTaskModal` reads `settings.defaultTaskType` directly each time it opens, so this dropdown is the only place that value is set. */
	renderDefaultTaskTypeSetting(containerEl) {
		const settings = this.plugin.data.settings;
		new Setting(containerEl)
			.setName('Default task type')
			.setDesc('Which type Add Task preselects.')
			.addDropdown((dropdown) => {
				dropdown.addOption('main', 'Main Task (bullet)');
				dropdown.addOption('sub', 'Subtask (checkbox)');
				dropdown.setValue(settings.defaultTaskType || 'main');
				dropdown.onChange((value) => {
					settings.defaultTaskType = value;
					this.plugin.scheduleSave();
				});
			});
	}

	/**
	 * Phase 5: a Back up now button plus a Restore control listing
	 * existing backups newest-first. The restore dropdown's options are
	 * rebuilt by `refreshBackupList` rather than during `display()`
	 * itself, since listing backups needs an async adapter read that
	 * `display()` (not itself async, and also called synchronously from
	 * several other places in this file) cannot wait on.
	 */
	renderBackupsSection(containerEl) {
		containerEl.createEl('h3', { text: 'Backups' });

		new Setting(containerEl)
			.setName('Back up now')
			.setDesc('Saves a snapshot of all plugin data and the full text of both configured notes to backups/, timestamped.')
			.addButton((btn) => {
				btn.setButtonText('Back up now').setCta();
				btn.onClick(async () => {
					btn.setDisabled(true);
					try {
						await this.plugin.writeBackup('manual');
						new Notice('[work-dashboard] backup saved');
						await this.refreshBackupList();
					} catch (err) {
						new Notice(`[work-dashboard] backup failed: ${err && err.message ? err.message : err}`);
					} finally {
						btn.setDisabled(false);
					}
				});
			});

		this.restoreSetting = new Setting(containerEl).setName('Restore from backup').setDesc('Loading…');
		this.restoreDropdown = null;
		this.backupEntries = [];
		this.refreshBackupList();
	}

	/** Re-reads `backups/` and rebuilds the restore dropdown + button, newest backup first. Called once from `renderBackupsSection` and again after every new backup so a just-written one shows up immediately. */
	async refreshBackupList() {
		if (!this.restoreSetting) return;
		const entries = await this.plugin.listBackups();
		this.backupEntries = entries;
		this.restoreSetting.controlEl.empty();
		if (entries.length === 0) {
			this.restoreSetting.setDesc('No backups yet.');
			return;
		}
		this.restoreSetting.setDesc('Pick a backup, newest first, then restore it.');
		this.restoreSetting.addDropdown((dropdown) => {
			entries.forEach((entry, i) => {
				dropdown.addOption(String(i), `${entry.timestamp} — ${entry.label}`);
			});
			this.restoreDropdown = dropdown;
		});
		this.restoreSetting.addButton((btn) => {
			btn.setButtonText('Restore');
			btn.onClick(() => {
				const idx = Number(this.restoreDropdown.getValue());
				const entry = this.backupEntries[idx];
				if (!entry) return;
				new RestoreBackupModal(this.app, this.plugin, this, entry).open();
			});
		});
	}

	/**
	 * Where `PathChangeModal`'s "Create note here" places a new note —
	 * the same idea as Obsidian's own "Default location for new notes"
	 * (Settings → Files & Links), just scoped to this plugin's own
	 * note-creation flow. No modal or file write is tied to changing this
	 * field, so it commits on every keystroke like `renderStatus` does —
	 * there's nothing here for a stray extra write to put at risk. Gets
	 * the same `FolderSuggest` dropdown as the Dashboard/Archive note
	 * fields get `NotePathSuggest`, with the same availability fallback
	 * to a plain text field.
	 */
	renderNewNoteFolderSetting(containerEl) {
		const settings = this.plugin.data.settings;
		new Setting(containerEl)
			.setName('New note location')
			.setDesc(
				'Where "Create note here" puts a new note when a path above doesn\'t exist yet. Leave blank for the vault root.'
			)
			.addText((text) => {
				text.setPlaceholder('folder/subfolder');
				text.setValue(settings.newNoteFolder || '');
				text.onChange((value) => {
					settings.newNoteFolder = value;
					this.plugin.applySettings();
					this.plugin.flushSave();
				});

				if (typeof AbstractInputSuggest === 'function') {
					new FolderSuggest(this.app, text.inputEl, (chosenPath) => {
						text.setValue(chosenPath);
						settings.newNoteFolder = chosenPath;
						this.plugin.applySettings();
						this.plugin.flushSave();
					});
				}
			});
	}

	/**
	 * Supported edge case, not an error: the dashboard and archive note
	 * can be the same note. Roll Week still works — `insertArchiveEntry`
	 * anchors new archive content on the `work-archive` fence's own
	 * position rather than scanning for the first `## ` heading, so it
	 * lands after that fence (below the heatmap, if fences are ordered
	 * calendar/week/next/heatmap/archive) instead of above the dashboard's
	 * own headings. This banner just makes the setup visible, since it is
	 * easy to set up by accident and not obviously still correct.
	 */
	renderSameNoteWarning() {
		if (!this.sameNoteWarningEl) return;
		this.sameNoteWarningEl.empty();
		const settings = this.plugin.data.settings;
		const dashboardPath = settings.dashboardNotePath || '';
		const archivePath = settings.archiveNotePath || '';
		const isSameNote = dashboardPath && archivePath && dashboardPath === archivePath;
		if (!isSameNote) return;
		const banner = this.sameNoteWarningEl.createDiv({ cls: 'work-dashboard-banner work-dashboard-banner-warning' });
		banner.setText(
			'[work-dashboard] Dashboard note and archive note are the same note. Roll Week still works — archived weeks are inserted directly after the work-archive fence in this note.'
		);
	}

	/**
	 * Builds one path field: the text input (with a `NotePathSuggest`
	 * dropdown when available), and a status line directly under it that
	 * re-validates on every keystroke and once immediately on tab open.
	 *
	 * Validation (`renderStatus`) is cheap and pure, so it re-runs on every
	 * keystroke via `text.onChange`. Writing — `applySettings()`, the
	 * save, Phase 3's populate, and Phase 4's move-or-create-or-use-
	 * existing decision — only happens on a single, deliberate "commit"
	 * event: the field losing focus, or a `NotePathSuggest` selection.
	 * Committing on every keystroke (the Phase 2 behavior) would open
	 * Phase 4's `PathChangeModal` on every character typed into a field
	 * that already resolved to a real note, which is unusable; blur is the
	 * natural single commit point a text field already has.
	 */
	renderPathSetting(containerEl, { name, desc, settingsKey }) {
		const settings = this.plugin.data.settings;
		let statusEl;

		const setting = new Setting(containerEl)
			.setName(name)
			.setDesc(desc)
			.addText((text) => {
				text.setPlaceholder('path/to/note.md');
				text.setValue(settings[settingsKey] || '');

				text.onChange((value) => {
					this.renderStatus(statusEl, value);
				});

				text.inputEl.addEventListener('blur', () => {
					this.commitPath(settingsKey, text.getValue(), text, statusEl);
				});

				if (typeof AbstractInputSuggest === 'function') {
					new NotePathSuggest(this.app, text.inputEl, (chosenPath) => {
						text.setValue(chosenPath);
						this.renderStatus(statusEl, chosenPath);
						this.commitPath(settingsKey, chosenPath, text, statusEl);
					});
				}
			});

		statusEl = setting.controlEl.createDiv({ cls: 'work-dashboard-path-status' });
		this.renderStatus(statusEl, settings[settingsKey] || '');
		return setting;
	}

	/**
	 * The single "this path field was committed" event: fired on blur and
	 * once on a suggester selection, never on every keystroke (see
	 * `renderPathSetting`'s doc comment above).
	 *
	 * A no-op commit (value unchanged from what is already saved) does
	 * nothing. A second commit for the same field while an earlier one is
	 * still unresolved — a blur firing moments after a suggester
	 * selection for the same value, before that selection's own async
	 * work has finished — also does nothing, guarded by
	 * `pendingPathCommit`; without this guard, two `PathChangeModal`s
	 * could end up stacked on top of each other, and a button click would
	 * only close the top one, which looks exactly like the modal not
	 * closing at all.
	 *
	 * If nothing exists at the old path, there is nothing to move, so the
	 * new value commits directly regardless of what, if anything, is at
	 * the target. If something exists at the old path *and* the target
	 * already has a note with real content to protect, `PathChangeModal`
	 * decides what happens next. A target that does not exist yet, or
	 * exists but is genuinely empty, never needs that decision: an empty
	 * target has nothing worth asking about — it commits directly and
	 * Phase 3's populate fills it in with no prompt, the same as pointing
	 * at any other empty note.
	 */
	async commitPath(settingsKey, value, text, statusEl) {
		const settings = this.plugin.data.settings;
		const oldValue = settings[settingsKey] || '';
		if (value === oldValue) return;
		if (this.pendingPathCommit.has(settingsKey)) return;

		const oldFile = resolveMarkdownFile(this.app.vault, oldValue);
		if (!oldFile) {
			await this.applyPathCommit(settingsKey, value, statusEl);
			return;
		}

		const targetFile = resolveMarkdownFile(this.app.vault, value);
		if (targetFile) {
			const targetText = await this.app.vault.read(targetFile);
			if (targetText.trim() === '') {
				await this.applyPathCommit(settingsKey, value, statusEl);
				return;
			}
		}

		this.pendingPathCommit.add(settingsKey);
		new PathChangeModal(this.app, this.plugin, this, {
			settingsKey,
			oldPath: oldValue,
			newPath: value,
			onDone: (finalPath) => {
				text.setValue(finalPath);
				this.renderStatus(statusEl, finalPath);
			},
			onCancel: () => {
				// Nothing was ever written into settings, but the field
				// was showing `value` the whole time the modal was open —
				// snap it back to what is still actually configured.
				text.setValue(oldValue);
				this.renderStatus(statusEl, oldValue);
			},
			onCleanup: () => {
				this.pendingPathCommit.delete(settingsKey);
			},
		}).open();
	}

	/**
	 * Writes `value` straight into `settings[settingsKey]`, re-applies,
	 * runs Phase 3's three-branch populate logic, and refreshes every open
	 * view. The direct-commit path used when there is no existing note at
	 * the old path to move.
	 */
	async applyPathCommit(settingsKey, value, statusEl) {
		const settings = this.plugin.data.settings;
		settings[settingsKey] = value;
		this.plugin.applySettings();
		await this.plugin.flushSave();
		if (statusEl) this.renderStatus(statusEl, value);
		this.renderSameNoteWarning();
		await this.plugin.populateConfiguredNote(value);
		// `populateConfiguredNote` is what actually learns whether `value`
		// is missing any of its role's fences (branch 2 sets
		// `fenceCompleteness` before this await resolves) — re-render so
		// the status line downgrades to the yellow "incomplete" warning
		// without waiting for the next keystroke or tab reopen.
		if (statusEl) this.renderStatus(statusEl, value);
		await this.plugin.refreshAllMarkdownViews();
	}

	/**
	 * Renders the inline validation line under a path field from
	 * `validateNotePath`'s status, with one override: a path that
	 * validates `ok` but is the plugin's own currently-configured
	 * dashboard or archive note *and* is missing one of the fences that
	 * role owns — per the Phase 3/4 deviation on fence completeness —
	 * downgrades to an `incomplete` status instead, styled the same
	 * yellow as the "Roll Week is disabled" banner (`renderWeekWidget`)
	 * so the two warnings read as the same kind of problem. Only ever
	 * fires for the path actually saved in settings right now:
	 * `ownedFenceIds(path)` is empty for any path that is merely typed
	 * but not yet committed, so a draft edit never flashes this warning
	 * for a note it doesn't yet apply to.
	 */
	renderStatus(statusEl, path) {
		const result = validateNotePath(this.app.vault, path);
		statusEl.empty();
		statusEl.removeClass(
			'work-dashboard-path-status-empty',
			'work-dashboard-path-status-missing',
			'work-dashboard-path-status-folder',
			'work-dashboard-path-status-ok',
			'work-dashboard-path-status-incomplete'
		);
		let status = result.status;
		if (status === 'ok') {
			const fenceIds = this.plugin.ownedFenceIds(path);
			if (fenceIds.length > 0 && !this.plugin.isRoleComplete(path)) status = 'incomplete';
		}
		const messages = {
			empty: 'No path set yet.',
			missing: 'No note exists at that path.',
			folder: 'That path is a folder, not a note.',
			ok: `✓ ${result.path}`,
			incomplete: `⚠ ${result.path} is missing required blocks — run "Insert dashboard blocks" or fix it manually.`,
		};
		statusEl.addClass(`work-dashboard-path-status-${status}`);
		statusEl.setText(messages[status]);
	}
}

// ---------------------------------------------------------------------------
// plugin
// ---------------------------------------------------------------------------

module.exports = class WorkDashboard extends Plugin {
	async onload() {
		const loaded = await this.loadData();
		this.data = Object.assign(buildDefaultData(), loaded || {});
		// Belt-and-suspenders for a v1 file: Object.assign above already fills
		// any key `loaded` lacks from the default, but a partially-written
		// `heatmap` (e.g. hand edited) is still guarded here explicitly.
		if (!Array.isArray(this.data.completions)) this.data.completions = [];
		if (!Array.isArray(this.data.retiredTags)) this.data.retiredTags = [];
		if (!Array.isArray(this.data.categories)) this.data.categories = [];
		if (!this.data.heatmap) this.data.heatmap = { enabledTagIds: null, colorScheme: 'lime' };
		// `Object.assign(buildDefaultData(), loaded)` above only replaces
		// `settings` wholesale when `loaded` lacks that key entirely — a v3
		// file already has one, just without `newNoteFolder` inside it, so
		// that merge alone does not backfill it. Re-merging the default
		// settings object underneath whatever already loaded does, for this
		// key and every future one added the same way, without a
		// bump-specific migration function each time.
		this.data.settings = Object.assign(buildDefaultData().settings, this.data.settings || {});
		this.data.schemaVersion = SCHEMA_VERSION;
		if (!this.data.lastSaved) this.data.lastSaved = 0;
		this.saveTimer = null;
		this.lastInteractionTime = 0;
		this._lastKnownDataMtime = null;
		// Blocks a second Roll Week (or Undo) from starting while one is
		// still in flight; cleared in a `finally` in both methods. See
		// Phase 1 of docs/plans/community-plugin-and-week-layouts.md.
		this.rollInProgress = false;
		this.archiveCache = null;
		// Phase 3: in-flight guard for `populateEmptyNote`/`appendMissingFences`
		// — refuses a second concurrent populate for a path already being
		// written to, since `commitPath` can fire again (a rapid blur, a
		// suggester click) before an earlier write for the same path settles.
		this.populatingPaths = new Set();
		// Phase 3/4 deviation (see PLAN.md): "does this configured note have
		// every fence its role owns" cache backing `isRoleComplete`, read by
		// `dashboardFileReady`/`archiveFileReady`. Populated at the known
		// moments documented on `refreshFenceCompleteness` — never by
		// watching the note for hand edits afterward.
		this.fenceCompleteness = new Map();
		this.applySettings();
		this.settingTab = new WorkDashboardSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		// A restart has no other way to learn whether an already-configured
		// note still has every fence its role owns; not awaited, so plugin
		// load itself is not held up on a vault read — see
		// `refreshConfiguredFenceCompleteness`'s doc comment for the
		// consequence of that.
		this.refreshConfiguredFenceCompleteness();
		// Phase 4: follows a drag-and-drop rename of either configured note.
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => this.handleVaultRename(file, oldPath)));
		// Phase 5: every live-rendered work-heatmap block registers itself
		// here so a checkbox toggle can reach across and update it; see
		// `renderHeatmapWidget` and `notifyCompletionChange`.
		this.heatmapWidgets = new Set();
		this.heatmapPendingDateKeys = new Set();
		this.heatmapFrameScheduled = false;
		// Every live `work-week`/`work-week-next` board registers itself
		// here so `refreshWorkListViews` can redraw it in place when the
		// Task Menu closes, instead of rebuilding the whole view and
		// losing the reader's scroll position; see `registerWeekWidget`.
		this.weekWidgets = new Set();
		// Same idea for `work-calendar`; see `refreshCalendarViews`.
		this.calendarWidgets = new Set();
		// Which days This Week shows. Kept on this device rather than in
		// `data.json`, so a phone and a desktop can differ.
		const savedView = this.app.loadLocalStorage ? this.app.loadLocalStorage(WEEK_VIEW_STORAGE_KEY) : null;
		this.weekView = WEEK_VIEWS.some((view) => view.id === savedView) ? savedView : 'week';

		// Id hygiene must run before anything calls `nextId` this session
		// (dry-run import aside, which never writes): seed the counter from
		// every id already on disk, then fix any pre-existing duplicate.
		this.seedIdCounter();
		this.dedupeItemIds();

		// Every processor takes `ctx` so its widget can check
		// `ctx.sourcePath` against the note its role is configured to use
		// — see `fenceIsOnRoleNote`.
		this.registerMarkdownCodeBlockProcessor('work-calendar', (source, el, ctx) => {
			this.renderCalendarWidget(el, ctx);
		});

		this.registerMarkdownCodeBlockProcessor('work-week', (source, el, ctx) => {
			this.renderWeekWidget(el, ctx);
		});

		this.registerMarkdownCodeBlockProcessor('work-week-next', (source, el, ctx) => {
			this.renderNextWeekWidget(el, ctx);
		});

		this.registerMarkdownCodeBlockProcessor('work-archive', (source, el, ctx) => {
			this.renderArchiveNavigator(el, ctx);
		});

		this.registerMarkdownCodeBlockProcessor('work-heatmap', (source, el, ctx) => {
			this.renderHeatmapWidget(el, ctx);
		});

		this.addCommand({
			id: 'work-dashboard-dry-run-import',
			name: 'Dry-run import This Week / Next Week (no writes)',
			callback: () => this.dryRunImport(),
		});

		this.addCommand({
			id: 'work-dashboard-roll-week',
			name: 'Roll work week',
			callback: () => this.rollWeek(),
		});

		this.addCommand({
			id: 'work-dashboard-open-task-menu',
			name: 'Open Task Menu',
			callback: () => this.openTaskMenu(),
		});

		this.addCommand({
			id: 'work-dashboard-undo-last-roll',
			name: 'Undo Last Roll',
			callback: () => this.undoLastRoll(),
		});

		this.addCommand({
			id: 'work-dashboard-dump-heatmap-log',
			name: 'Dump heatmap completion log',
			callback: () => this.dumpHeatmapLog(),
		});

		this.addCommand({
			id: 'work-dashboard-insert-blocks',
			name: 'Insert dashboard blocks into the configured notes',
			callback: () => this.insertDashboardBlocksCommand(),
		});

		// Phase 9: commands only. Nothing in the settings tab or any fence
		// triggers either of these, and neither runs automatically on
		// detecting a non-matching archive — see the plan's "commands
		// only" rule.
		this.addCommand({
			id: 'work-dashboard-dry-run-legacy-import',
			name: 'Dry-run legacy archive import',
			callback: () => this.dryRunLegacyImport(),
		});

		this.addCommand({
			id: 'work-dashboard-import-legacy-archive',
			name: 'Import legacy archive (writes)',
			callback: () => this.importLegacyArchive(),
		});

		this._startSyncWatcher();
	}

	async onunload() {
		await this.flushSave();
	}

	/** Debounces data.json writes ~500ms so rapid checkbox toggling coalesces into one write. */
	scheduleSave() {
		this.lastInteractionTime = Date.now();
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			this.data.lastSaved = Date.now();
			this.saveData(this.data);
		}, 500);
	}

	/** Flushes any pending debounced save immediately (modal close, plugin unload). */
	async flushSave() {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		this.data.lastSaved = Date.now();
		await this.saveData(this.data);
	}

	/** Starts a 10-second interval that detects when Obsidian Sync (or any external process) updates data.json on disk and triggers an idle-safe reload. */
	_startSyncWatcher() {
		this.registerInterval(window.setInterval(() => this._checkExternalDataChange(), 10000));
	}

	/** Polls data.json mtime; if changed and the user has been idle for 5+ seconds, hands off to _reloadFromExternalChange. */
	async _checkExternalDataChange() {
		if (Date.now() - this.lastInteractionTime < 5000) return;
		try {
			const path = `${this.app.vault.configDir}/plugins/work-dashboard/data.json`;
			const stat = await this.app.vault.adapter.stat(path);
			if (!stat) return;
			const prevMtime = this._lastKnownDataMtime;
			this._lastKnownDataMtime = stat.mtime;
			// prevMtime === null means first check: always inspect the file so a
			// sync that completed before the first interval is never silently missed.
			if (prevMtime !== null && stat.mtime <= prevMtime) return;
			await this._reloadFromExternalChange(path);
		} catch (e) {
			// File may be mid-write; next interval will retry.
		}
	}

	/**
	 * Reads data.json from disk, runs the same schema migrations as onload,
	 * and replaces in-memory data only when the incoming lastSaved timestamp
	 * is strictly newer than the current one (guards against stale pushes
	 * from devices that haven't been opened recently).
	 */
	async _reloadFromExternalChange(path) {
		try {
			const raw = await this.app.vault.adapter.read(path);
			const incoming = JSON.parse(raw);
			const incomingLastSaved = incoming.lastSaved || 0;
			if (incomingLastSaved <= (this.data.lastSaved || 0)) return;

			// Apply the same migrations as onload.
			const migrated = Object.assign(buildDefaultData(), incoming);
			migrated.settings = Object.assign(buildDefaultData().settings, incoming.settings || {});
			if (!Array.isArray(migrated.completions)) migrated.completions = [];
			if (!Array.isArray(migrated.retiredTags)) migrated.retiredTags = [];
			if (!Array.isArray(migrated.categories)) migrated.categories = [];
			if (!migrated.heatmap) migrated.heatmap = { enabledTagIds: null, colorScheme: 'lime' };
			migrated.schemaVersion = SCHEMA_VERSION;
			migrated.lastSaved = incomingLastSaved;

			this.data = migrated;
			this.applySettings();
			this.seedIdCounter();
			this.dedupeItemIds();
			this.refreshWorkListViews();
			this.notifyCompletionChange(Date.now());
			await this.refreshAllMarkdownViews();
			new Notice('Work Dashboard: synced from another device.');
		} catch (e) {
			// Parse error or partial write — skip; next interval will retry.
		}
	}

	/**
	 * Vault-relative path to this plugin's own `backups/` folder, via
	 * `manifest.dir` (the folder Obsidian loaded this plugin from, set
	 * on every `Plugin` instance) rather than hardcoding
	 * `.obsidian/plugins/work-dashboard` a second time. Falls back to
	 * deriving the same path from `manifest.id` — Obsidian's own
	 * folder-name-equals-plugin-id convention, already load-bearing
	 * elsewhere in this plugin (Phase 0's "a folder named
	 * obsidian-work-dashboard would not load") — on the off chance a
	 * future Obsidian version stops setting `manifest.dir`.
	 */
	backupsDir() {
		const dir = (this.manifest && this.manifest.dir) || `.obsidian/plugins/${this.manifest.id}`;
		return `${dir}/backups`;
	}

	/**
	 * Writes one JSON file to `backups/<ISO-timestamp>-<label>.json`
	 * containing the full `data.json` object (read from the live
	 * in-memory `this.data`, not a possibly-stale disk read) plus the
	 * current full text of both configured notes. Written through
	 * `vault.adapter`, not `vault.create`, so the file never appears as a
	 * vault note — matching the plan's "the plugin repo never contains
	 * vault content" rule and the existing `.gitignore` entry for
	 * `backups/`. Prunes down to the newest 20 afterward. Returns the
	 * written file's path.
	 */
	async writeBackup(label) {
		const dir = this.backupsDir();
		if (!(await this.app.vault.adapter.exists(dir))) {
			await this.app.vault.adapter.mkdir(dir);
		}

		const settings = this.data.settings || {};
		const dashboardFile = resolveMarkdownFile(this.app.vault, settings.dashboardNotePath);
		const archiveFile = resolveMarkdownFile(this.app.vault, settings.archiveNotePath);
		const payload = {
			timestamp: new Date().toISOString(),
			label,
			data: this.data,
			notes: {
				dashboardNotePath: settings.dashboardNotePath || '',
				dashboardText: dashboardFile ? await this.app.vault.read(dashboardFile) : null,
				archiveNotePath: settings.archiveNotePath || '',
				archiveText: archiveFile ? await this.app.vault.read(archiveFile) : null,
			},
		};

		const stampForFilename = payload.timestamp.replace(/[:.]/g, '-');
		const path = `${dir}/${stampForFilename}-${label}.json`;
		await this.app.vault.adapter.write(path, JSON.stringify(payload, null, 2));
		await this.pruneBackups();
		return path;
	}

	/**
	 * Lists every backup in `backups/`, newest first. Reads each file's
	 * own `timestamp`/`label` out of its JSON payload rather than
	 * re-deriving them from the filename a second way (the filename's
	 * ISO timestamp and label both can contain `-`, so splitting the
	 * filename back apart is genuinely ambiguous; the payload itself is
	 * not). A file that fails to parse is skipped with a console warning
	 * instead of breaking the whole list — a backup folder is not
	 * expected to ever hold anything the plugin itself did not write,
	 * but a corrupt or hand-edited file should not take the others down
	 * with it.
	 */
	async listBackups() {
		const dir = this.backupsDir();
		if (!(await this.app.vault.adapter.exists(dir))) return [];
		const listing = await this.app.vault.adapter.list(dir);
		const entries = [];
		for (const path of listing.files) {
			if (!path.endsWith('.json')) continue;
			try {
				const raw = await this.app.vault.adapter.read(path);
				const payload = JSON.parse(raw);
				entries.push({ path, timestamp: payload.timestamp, label: payload.label });
			} catch (err) {
				console.warn(`[work-dashboard] skipping unreadable backup "${path}": ${err && err.message ? err.message : err}`);
			}
		}
		entries.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
		return entries;
	}

	/** Keeps the newest 20 backups (per `listBackups`' own newest-first order) and deletes the rest, so the folder cannot grow without bound. */
	async pruneBackups() {
		const entries = await this.listBackups();
		for (const stale of entries.slice(20)) {
			await this.app.vault.adapter.remove(stale.path);
		}
	}

	/**
	 * Writes a fresh pre-restore backup first (so a restore is always
	 * itself undoable), then replaces `data.json` and both notes' text
	 * with the backup's own. Writes the backed-up note text directly and
	 * does **not** run Phase 3's populate afterward — the restored text
	 * already carries whatever fences it had when it was backed up, and
	 * re-running populate against it could append a second copy of them.
	 *
	 * Replacing a note's full text can flip fence completeness in either
	 * direction (restoring a backup taken before a fence existed, or
	 * restoring a good note over a currently-broken one), and the
	 * `fenceCompleteness` cache is otherwise only ever written at
	 * populate and path-commit moments — neither of which this method
	 * goes through — so a live re-read via `refreshFenceCompleteness` for
	 * both of the *restored* settings' configured paths is unavoidable
	 * here, unlike populate, which always knows the answer without one.
	 */
	async restoreBackup(path) {
		await this.writeBackup('pre-restore');

		const raw = await this.app.vault.adapter.read(path);
		const payload = JSON.parse(raw);

		this.data = payload.data;
		// Same belt-and-suspenders as `onload`: a backup taken under an
		// older schema version still needs every settings key and every
		// array/object field the current version expects.
		this.data.settings = Object.assign(buildDefaultData().settings, this.data.settings || {});
		this.data.schemaVersion = SCHEMA_VERSION;
		if (!Array.isArray(this.data.completions)) this.data.completions = [];
		if (!Array.isArray(this.data.retiredTags)) this.data.retiredTags = [];
		if (!Array.isArray(this.data.categories)) this.data.categories = [];
		if (!this.data.heatmap) this.data.heatmap = { enabledTagIds: null, colorScheme: 'lime' };

		const notes = payload.notes || {};
		if (notes.dashboardNotePath && notes.dashboardText != null) {
			const file = resolveMarkdownFile(this.app.vault, notes.dashboardNotePath);
			if (file) await this.app.vault.process(file, () => notes.dashboardText);
		}
		if (notes.archiveNotePath && notes.archiveText != null) {
			const file = resolveMarkdownFile(this.app.vault, notes.archiveNotePath);
			if (file) await this.app.vault.process(file, () => notes.archiveText);
		}

		this.applySettings();
		this.seedIdCounter();
		this.dedupeItemIds();
		this.refreshWorkListViews();
		this.notifyCompletionChange(Date.now());
		await this.flushSave();

		const restoredSettings = this.data.settings || {};
		for (const restoredPath of [restoredSettings.dashboardNotePath, restoredSettings.archiveNotePath]) {
			if (restoredPath) await this.refreshFenceCompleteness(restoredPath);
		}
		await this.refreshAllMarkdownViews();
	}

	/**
	 * Raises the module-level `idCounter` to the highest numeric suffix found
	 * across both weeks, `tags`, `retiredTags`, `categories`, and `events`, so `nextId`
	 * never reissues an id already used in an earlier session — `idCounter`
	 * itself resets to 0 on every plugin load.
	 */
	seedIdCounter() {
		let max = idCounter;
		const consider = (id) => {
			const m = typeof id === 'string' && id.match(/^[a-z](\d+)$/);
			if (m) max = Math.max(max, Number(m[1]));
		};
		for (const weekKey of ['thisWeek', 'nextWeek']) {
			const week = this.data[weekKey];
			if (!week) continue;
			for (const dayKey of dayOrder()) {
				for (const item of (week.days || {})[dayKey] || []) consider(item.id);
			}
		}
		for (const tag of this.data.tags || []) consider(tag.id);
		for (const tag of this.data.retiredTags || []) consider(tag.id);
		for (const category of this.data.categories || []) consider(category.id);
		for (const dateKey of Object.keys(this.data.events || {})) {
			for (const ev of this.data.events[dateKey] || []) consider(ev.id);
		}
		idCounter = max;
	}

	/**
	 * One-time pass, guarded by `data.idsDeduped`, that reassigns a fresh id
	 * to every item whose id repeats one already seen earlier in document
	 * order. Must run after `seedIdCounter` so the replacement ids it mints
	 * cannot themselves collide with an id already in use. Existing
	 * duplicates matter now because the completion log's `removeCompletion`
	 * finds "the newest event matching itemId" — a duplicate id would let
	 * unchecking one task erase a different task's completion event.
	 */
	dedupeItemIds() {
		if (this.data.idsDeduped) return;
		const seen = new Set();
		let reassigned = 0;
		for (const weekKey of ['thisWeek', 'nextWeek']) {
			const week = this.data[weekKey];
			if (!week) continue;
			for (const dayKey of dayOrder()) {
				for (const item of (week.days || {})[dayKey] || []) {
					if (seen.has(item.id)) {
						const oldId = item.id;
						item.id = nextId('i');
						console.warn(`[work-dashboard] de-duplicated item id "${oldId}" -> "${item.id}" (${weekKey}.${dayKey})`);
						reassigned += 1;
					}
					seen.add(item.id);
				}
			}
		}
		this.data.idsDeduped = true;
		this.scheduleSave();
		if (reassigned > 0) {
			new Notice(`[work-dashboard] fixed ${reassigned} duplicate item id(s), see console`);
		}
	}

	/** Appends a completion event for `item` if it carries a tag; untagged items record nothing, matching the owner's "only tagged tasks count" rule. */
	recordCompletion(item) {
		if (!item.tagId) return;
		this.data.completions.push({ ts: Date.now(), tagId: item.tagId, itemId: item.id });
		this.scheduleSave();
	}

	/** Removes the newest completion event matching `item.id` and returns its original `ts` (or `null` if none existed), so the caller can notify the heatmap of the day that lost a completion. */
	removeCompletion(item) {
		const list = this.data.completions;
		for (let i = list.length - 1; i >= 0; i--) {
			if (list[i].itemId === item.id) {
				const [removed] = list.splice(i, 1);
				this.scheduleSave();
				return removed.ts;
			}
		}
		return null;
	}

	/** Finds a live task by id in either week: `{ items, index }`, its day's array and its place in it, or `null` once it is gone. */
	findTask(itemId) {
		for (const weekKey of ['thisWeek', 'nextWeek']) {
			for (const items of Object.values(this.data[weekKey].days)) {
				const index = items.findIndex((item) => item.id === itemId);
				if (index !== -1) return { items, index };
			}
		}
		return null;
	}

	/** Adds a task at the end of a Main Task's chunk: a Subtask becomes its last one, a Main Task follows the whole group. Returns the new task, or `null` with a Notice if the Main Task is gone. */
	insertTaskAfter(mainItemId, draft) {
		const found = this.findTask(mainItemId);
		if (!found) {
			new Notice('[work-dashboard] that Main Task no longer exists, so the new task was not added');
			return null;
		}
		const { items, index } = found;
		const { indent } = items[index];
		const item = taskFromDraft(draft, draft.type === 'sub' ? indent + 1 : indent);
		items.splice(chunkRange(items, index), 0, item);
		this.scheduleSave();
		return item;
	}

	/**
	 * Splices the chunk starting at `start` out of `items` and clears its
	 * completion events (Phase 3's rule: a deleted task should not keep
	 * lighting a heatmap day it no longer exists to justify), notifying
	 * the heatmap once. Shared by the Task Menu's delete button, its undo
	 * stack's redo closure, and Task Details, so every path clears
	 * completions identically. Returns
	 * the removed `chunk` and a `removedCompletions` list (`{ itemId,
	 * tagId, ts }` per cleared event) so a caller building an undo entry
	 * can replay them later.
	 */
	deleteTaskChunk(items, start) {
		const end = chunkRange(items, start);
		const chunk = items.splice(start, end - start);
		const removedCompletions = [];
		let removedTs = null;
		for (const sub of chunk) {
			const ts = this.removeCompletion(sub);
			if (ts != null) {
				removedTs = ts;
				removedCompletions.push({ itemId: sub.id, tagId: sub.tagId, ts });
			}
		}
		this.scheduleSave();
		// `notifyCompletionChange` coalesces onto a single animation frame
		// regardless, so one call after the loop matches that existing
		// batching idiom.
		if (removedTs != null) this.notifyCompletionChange(removedTs);
		return { chunk, removedCompletions };
	}

	/**
	 * Keeps an already-done item's completion event tracking its current
	 * tag while the task is still live: changing the tag rewrites the
	 * event's `tagId`, clearing the tag removes the event, and tagging a
	 * task that was already checked (but had no tag, so nothing was
	 * recorded) creates one now. No-op for an item that isn't done — there
	 * is no event to keep in sync yet, and checking it later goes through
	 * `recordCompletion` instead.
	 */
	syncCompletionTag(item, newTagId) {
		if (!item.done) return;
		const list = this.data.completions;
		let idx = -1;
		for (let i = list.length - 1; i >= 0; i--) {
			if (list[i].itemId === item.id) {
				idx = i;
				break;
			}
		}
		const ts = idx !== -1 ? list[idx].ts : Date.now();
		if (newTagId) {
			if (idx !== -1) list[idx].tagId = newTagId;
			else list.push({ ts, tagId: newTagId, itemId: item.id });
		} else if (idx !== -1) {
			list.splice(idx, 1);
		}
		this.scheduleSave();
		this.notifyCompletionChange(ts);
	}

	/**
	 * Resolves `ts` (an affected completion's own timestamp — "now" on check,
	 * the removed event's original `ts` on uncheck) to an EST date key and
	 * queues it for every registered heatmap widget. Dispatches are
	 * coalesced onto a single `requestAnimationFrame`, so checking several
	 * boxes in quick succession produces at most one update pass per frame
	 * instead of one per click.
	 */
	notifyCompletionChange(ts) {
		if (!this.heatmapWidgets || !this.heatmapWidgets.size) return;
		this.heatmapPendingDateKeys.add(estDateKey(ts));
		if (this.heatmapFrameScheduled) return;
		this.heatmapFrameScheduled = true;
		requestAnimationFrame(() => {
			this.heatmapFrameScheduled = false;
			const changed = this.heatmapPendingDateKeys;
			this.heatmapPendingDateKeys = new Set();
			for (const widget of this.heatmapWidgets) {
				widget.refresh(changed);
			}
		});
	}

	/** Looks up a tag by id in `tags`, then `retiredTags` (deleted but still referenced by historical completion events), falling back to a neutral gray placeholder so a dangling `tagId` never breaks a render. Returns `null` for a falsy `tagId`. */
	resolveTag(tagId) {
		if (!tagId) return null;
		const tag =
			(this.data.tags || []).find((t) => t.id === tagId) ||
			(this.data.retiredTags || []).find((t) => t.id === tagId);
		if (tag) return { name: tag.name, color: tag.color };
		return { name: 'Unknown tag', color: 'var(--background-modifier-border)' };
	}

	/** Builds the `tagSet` argument `bucketByDay`/`bucketByHour`/`dayTotalsFor` expect from the heatmap's saved filter: `null` for "all tags" (the default), or a `Set` of exactly the enabled ids. */
	heatmapTagSet() {
		const ids = this.data.heatmap && this.data.heatmap.enabledTagIds;
		return Array.isArray(ids) ? new Set(ids) : null;
	}

	/** Palette command: logs the completion log's size, date range, per-tag totals, and any surviving duplicate item ids to the console. Writes nothing to data.json. */
	dumpHeatmapLog() {
		const completions = this.data.completions || [];
		console.log(`[work-dashboard] heatmap completion log: ${completions.length} event(s)`);
		if (completions.length) {
			const sorted = [...completions].sort((a, b) => a.ts - b.ts);
			console.log(
				`[work-dashboard]   range: ${new Date(sorted[0].ts).toISOString()} .. ${new Date(
					sorted[sorted.length - 1].ts
				).toISOString()}`
			);
		}
		const totals = new Map();
		for (const ev of completions) totals.set(ev.tagId, (totals.get(ev.tagId) || 0) + 1);
		for (const [tagId, count] of totals) {
			const tag = this.resolveTag(tagId);
			console.log(`[work-dashboard]   ${tag ? tag.name : tagId}: ${count}`);
		}

		const seen = new Set();
		const dupes = new Set();
		for (const weekKey of ['thisWeek', 'nextWeek']) {
			const week = this.data[weekKey];
			if (!week) continue;
			for (const dayKey of dayOrder()) {
				for (const item of (week.days || {})[dayKey] || []) {
					if (seen.has(item.id)) dupes.add(item.id);
					seen.add(item.id);
				}
			}
		}
		console.log(`[work-dashboard]   duplicate item ids still present: ${dupes.size ? [...dupes].join(', ') : 'none'}`);
		new Notice(`[work-dashboard] heatmap log dumped to console: ${completions.length} event(s), ${dupes.size} duplicate id(s)`);
	}

	/**
	 * Phase 5: the single path every "+ Create Tag" flow (Add Task, the
	 * Task Menu row) goes through. Normalizes the proposed name, then
	 * looks it up case-insensitively across both `tags` and
	 * `retiredTags`:
	 *  - an active match is rejected with an error Notice and `null` —
	 *    tag identity is case-insensitive, so "LeetCode" cannot coexist
	 *    alongside "leetcode";
	 *  - a retired match is restored under its *original* id, so every
	 *    historical completion event that still points at that id
	 *    reconnects to a visible tag again, reported with a restore
	 *    Notice;
	 *  - no match creates a brand-new tag with a fresh id.
	 * Returns the resulting tag object, or `null` if rejected.
	 */
	createOrRestoreTag(rawName, color) {
		const name = normalizeTagName((rawName || '').trim());
		if (!name) {
			new Notice('[work-dashboard] tag name cannot be empty');
			return null;
		}
		const existing = findTagByName(this.data, name);
		if (existing && existing.source === 'active') {
			new Notice(`[work-dashboard] tag "${existing.tag.name}" already exists`);
			return null;
		}
		if (existing && existing.source === 'retired') {
			const tag = { id: existing.tag.id, name, color };
			this.data.retiredTags = (this.data.retiredTags || []).filter((t) => t.id !== existing.tag.id);
			this.data.tags.push(tag);
			this.scheduleSave();
			new Notice(`[work-dashboard] restored tag "${name}"`);
			return tag;
		}
		const tag = { id: nextId('t'), name, color };
		this.data.tags.push(tag);
		this.scheduleSave();
		return tag;
	}

	/** Removes a tag, snapshots it onto `retiredTags` first so historical completion events keep resolving to a name and color, and clears its id off every task in both in-flight weeks that referenced it. */
	deleteTag(tagId) {
		const tag = (this.data.tags || []).find((t) => t.id === tagId);
		if (tag) this.data.retiredTags.push({ id: tag.id, name: tag.name, color: tag.color });
		this.data.tags = (this.data.tags || []).filter((t) => t.id !== tagId);
		for (const weekKey of ['thisWeek', 'nextWeek']) {
			const week = this.data[weekKey];
			if (!week) continue;
			for (const dayKey of dayOrder()) {
				for (const item of (week.days || {})[dayKey] || []) {
					if (item.tagId === tagId) item.tagId = null;
				}
			}
		}
		this.scheduleSave();
	}

	/** Looks up a calendar category, falling back to the Default Category for an event with none (or with an id that no longer exists). Always returns the same object for the same category, so callers can compare results. */
	resolveCategory(categoryId) {
		return this.data.categories.find((category) => category.id === categoryId) || DEFAULT_CATEGORY;
	}

	/** Creates a calendar category, with its name capitalized the way a tag's is. Returns `null`, with a Notice, for an empty name or one already in use; "Default Category" counts as in use. */
	createCategory(rawName, color) {
		const name = normalizeTagName((rawName || '').trim());
		if (!name) {
			new Notice('[work-dashboard] category name cannot be empty');
			return null;
		}
		const lower = name.toLowerCase();
		const existing = [DEFAULT_CATEGORY, ...this.data.categories].find((c) => c.name.toLowerCase() === lower);
		if (existing) {
			new Notice(`[work-dashboard] category "${existing.name}" already exists`);
			return null;
		}
		const category = { id: nextId('c'), name, color };
		this.data.categories.push(category);
		this.scheduleSave();
		return category;
	}

	/** Deletes a calendar category and returns its events to the Default Category. Nothing is retired the way `deleteTag` retires a tag: no history refers to a category. */
	deleteCategory(categoryId) {
		this.data.categories = this.data.categories.filter((category) => category.id !== categoryId);
		for (const events of Object.values(this.data.events || {})) {
			for (const ev of events) {
				if (ev.categoryId === categoryId) delete ev.categoryId;
			}
		}
		this.scheduleSave();
	}

	/**
	 * Session C, Phase 8: snapshots `week` onto a new entry in
	 * `data.templates`. `createdAt` is an epoch-ms timestamp, matching
	 * the convention `recordCompletion`'s own `ts` already uses for
	 * every other logged-event timestamp in this file, not a
	 * date-only string — Phase 9's "date created" sort needs same-day
	 * entries to still order deterministically. `lastChosenAt` starts
	 * `null`; Phase 10's Select as Default is the only thing that ever
	 * writes it.
	 */
	saveWeekAsTemplate(name, week) {
		const template = {
			id: nextId('tpl'),
			name,
			createdAt: Date.now(),
			lastChosenAt: null,
			note: week.note || '',
			days: buildTemplateDaysFromWeek(week),
		};
		this.data.templates.push(template);
		this.scheduleSave();
		return template;
	}

	/** Renames a template in place. Its `id` is what every other reference uses (`settings.defaultTemplateId`, a Template Menu selection), so a rename never has to be propagated anywhere. Name validation belongs to `TemplateNameModal`, which is the only caller. */
	renameTemplate(templateId, name) {
		const template = (this.data.templates || []).find((t) => t.id === templateId);
		if (!template) return;
		template.name = name;
		this.scheduleSave();
	}

	/** Removes a template outright, clearing `settings.defaultTemplateId` if it was the one pointed at — Phase 10 made that key reachable, and a default naming a template that no longer exists would silently send Roll Week back to a blank week with no indication why. */
	deleteTemplate(templateId) {
		this.data.templates = (this.data.templates || []).filter((t) => t.id !== templateId);
		if (this.data.settings.defaultTemplateId === templateId) {
			this.data.settings.defaultTemplateId = null;
		}
		this.scheduleSave();
	}

	/** The template `settings.defaultTemplateId` names, or `null` — including when the key is set but no template matches, which `deleteTemplate` above prevents but a hand-edited `data.json` could still produce. */
	defaultTemplate() {
		const id = this.data.settings.defaultTemplateId;
		if (!id) return null;
		return (this.data.templates || []).find((t) => t.id === id) || null;
	}

	/** Session C, Phase 10: makes `templateId` the default Roll Week builds its new Next Week from, and stamps `lastChosenAt` (epoch ms, the same convention `createdAt` and `recordCompletion`'s own `ts` use) so Phase 9's "recently chosen" sort has something to order on. */
	chooseTemplate(templateId) {
		const template = (this.data.templates || []).find((t) => t.id === templateId);
		if (!template) return null;
		template.lastChosenAt = Date.now();
		this.data.settings.defaultTemplateId = template.id;
		this.scheduleSave();
		return template;
	}

	/** Clears the default, sending Roll Week back to `blankWeekSkeleton`. `lastChosenAt` is deliberately left behind: it records that a template *was* chosen once, which is what the "recently chosen" sort reads, not a mirror of which one is current. */
	clearDefaultTemplate() {
		this.data.settings.defaultTemplateId = null;
		this.scheduleSave();
	}

	/**
	 * Session C, Phase 10: overwrites part or all of a week with
	 * `template`. `mode` is one of:
	 *
	 * - `'excludingToday'` — tomorrow onward.
	 * - `'includingToday'` — today onward.
	 * - `'entireWeek'` — every day of this week, **including days
	 *   already past**. Added after Phase 10 shipped, on request; it is
	 *   the only mode that can overwrite a day that has already
	 *   happened, which is why it is always the explicitly-labeled
	 *   choice rather than any default. It still only ever touches the
	 *   one week it was called for.
	 *
	 * The first two are purely date-based, from `todayIsoDateLocal`, so
	 * a completion event logged earlier in the week survives them.
	 *
	 * Completion events belonging to items that *are* replaced get
	 * cleared, which is Phase 3's rule applied unchanged — a task that no
	 * longer exists should not light a heatmap day — and the returned
	 * snapshot carries enough to put them back, exactly as
	 * the Task Menu's own `deleteTaskChunk` undo entry does for a deleted
	 * row. Pass that snapshot to `restoreWeekSnapshot` to undo the whole
	 * apply in one step.
	 */
	applyTemplateToWeek(template, weekKey, mode) {
		const week = this.data[weekKey];
		const monday = parseIsoDate(week.monday);
		const todayKey = todayIsoDateLocal();
		const snapshot = {
			weekKey,
			previousNote: week.note || '',
			replacedDays: {},
			removedCompletions: [],
		};
		let removedTs = null;

		for (const dayKey of dayOrder()) {
			// Both keys are zero-padded "YYYY-MM-DD" (see `formatIsoDate`
			// and `todayIsoDateLocal`), so a plain string comparison is a
			// chronological one -- no Date math, and the same string
			// equality `renderDayCard` already uses for the today-ring,
			// just widened to an ordering. `'entireWeek'` skips the
			// comparison entirely rather than faking a boundary date.
			const dateKey = formatIsoDate(addDays(monday, dayOffset(dayKey)));
			let replace;
			if (mode === 'entireWeek') replace = true;
			else if (mode === 'includingToday') replace = dateKey >= todayKey;
			else replace = dateKey > todayKey;
			if (!replace) continue;

			const previous = (week.days || {})[dayKey] || [];
			snapshot.replacedDays[dayKey] = previous;
			for (const item of previous) {
				const ts = this.removeCompletion(item);
				if (ts != null) {
					removedTs = ts;
					snapshot.removedCompletions.push({ itemId: item.id, tagId: item.tagId, ts });
				}
			}
			week.days[dayKey] = instantiateTemplateItems((template.days || {})[dayKey] || []);
		}

		// The week note is part of what a template captured
		// (`saveWeekAsTemplate` stores it), so an apply carries it over
		// and the snapshot above restores the old one on undo. The
		// date rule governs days, not this field.
		week.note = template.note || '';
		this.scheduleSave();
		if (removedTs != null) this.notifyCompletionChange(removedTs);
		return snapshot;
	}

	/** Reverses one `applyTemplateToWeek` call: the replaced days get their original item objects back (same ids), the week note is restored, and every completion event that apply cleared is pushed back onto the log. */
	restoreWeekSnapshot(snapshot) {
		const week = this.data[snapshot.weekKey];
		if (!week) return;
		for (const dayKey of Object.keys(snapshot.replacedDays)) {
			week.days[dayKey] = snapshot.replacedDays[dayKey];
		}
		week.note = snapshot.previousNote;
		for (const rc of snapshot.removedCompletions) {
			this.data.completions.push({ ts: rc.ts, tagId: rc.tagId, itemId: rc.itemId });
		}
		this.scheduleSave();
		if (snapshot.removedCompletions.length) {
			this.notifyCompletionChange(snapshot.removedCompletions[snapshot.removedCompletions.length - 1].ts);
		}
	}

	/**
	 * Renders the Phase 2 empty state in place of a fence's real widget,
	 * when the note that fence's role depends on is unset, invalid, or —
	 * per the Phase 3/4 deviation below — missing one or more of its own
	 * required blocks (`dashboardFileReady`/`archiveFileReady` cover all
	 * three the same way; `roleNotReadyMessage` tells them apart for the
	 * reader). Gated fences are `work-calendar`, `work-week`,
	 * `work-week-next` and `work-heatmap` on the dashboard note, and
	 * `work-archive` on the archive note.
	 *
	 * Phase 2 deliberately gave all five one identical message, so the
	 * first-run experience read the same everywhere. That is now traded
	 * for naming the configured path: the three causes are fixed in
	 * different places, and a path that quietly stopped matching — a note
	 * moved outside Obsidian, which fires no `vault.on('rename')` for
	 * `handleVaultRename` to follow — is undiagnosable from a message
	 * that never says which path it means.
	 */
	renderSettingsPrompt(el, roleLabel, configuredPath) {
		const container = el.createDiv({ cls: 'work-dashboard work-dashboard-placeholder' });
		container.setText(this.roleNotReadyMessage(roleLabel, configuredPath));
		return container;
	}

	/** Why `dashboardFileReady()`/`archiveFileReady()` returned false, as a sentence naming `configuredPath`. The three branches mirror what those checks actually test: a path never set, a path that no longer resolves to a markdown file, and a note that resolves but is missing blocks its role owns. */
	roleNotReadyMessage(roleLabel, configuredPath) {
		if (!configuredPath) {
			return `[work-dashboard] No ${roleLabel} note is set — open Settings → Work Dashboard to choose one.`;
		}
		if (!resolveMarkdownFile(this.app.vault, configuredPath)) {
			return `[work-dashboard] The configured ${roleLabel} note no longer exists: ${configuredPath} — open Settings → Work Dashboard to repoint it.`;
		}
		return `[work-dashboard] The configured ${roleLabel} note is missing one or more of its blocks: ${configuredPath} — open Settings → Work Dashboard to finish inserting them.`;
	}

	/**
	 * The location gate: a fence only drives its widget from inside the
	 * note its own role is configured to use.
	 *
	 * The code block processors register by *language*, so a `work-week`
	 * fence renders in any note in the vault. Before this gate, every
	 * check asked only whether the configured note was healthy, never
	 * whether the fence being rendered was in it — so a copy of the fence
	 * in some other note drew a fully live board, Task Menu and Roll Week
	 * included, writing to the same data while the configured note sat
	 * elsewhere unseen. Edits made through such a copy also never
	 * appeared to take effect, since `refreshWorkListViews` only refreshes
	 * leaves whose path matches the configured note.
	 *
	 * A context with no readable `sourcePath` counts as a match rather
	 * than a mismatch — the same optimistic default `isRoleComplete`
	 * takes for a path it has not checked. This gate exists to catch a
	 * fence that is provably somewhere else, not to refuse one whose
	 * location cannot be determined.
	 */
	fenceIsOnRoleNote(ctx, configuredPath) {
		const sourcePath = ctx && typeof ctx.sourcePath === 'string' ? ctx.sourcePath : '';
		if (!sourcePath) return true;
		return sourcePath === configuredPath;
	}

	/** The location gate's empty state: this fence is in some other note, so it stays inert and names the note that owns it. Never reached with an unset or unresolvable `configuredPath` — the role-readiness gate runs first and owns both of those cases. */
	renderWrongNotePrompt(el, roleLabel, configuredPath) {
		const container = el.createDiv({ cls: 'work-dashboard work-dashboard-placeholder' });
		container.setText(
			`[work-dashboard] This block is inactive here — it only works inside the configured ${roleLabel} note, which is: ${configuredPath}`
		);
		return container;
	}

	/**
	 * Phase 6: the dashboard-role fences' last gate, checked only once
	 * `dashboardFileReady()` and the location gate have both passed —
	 * the path is valid and complete and this fence is in it, but
	 * `settings.startDate` has never been set, so there is no anchored
	 * This Week/Next Week yet to show as final rather than provisional.
	 * Distinct from the two prompts above so no two ever show at once for
	 * the same fence: a path problem always reads as the path message, a
	 * fence in the wrong note always reads as the location message, and
	 * only a fence that is otherwise fully ready ever reads as this one.
	 */
	renderStartingPointPrompt(el) {
		const container = el.createDiv({ cls: 'work-dashboard work-dashboard-placeholder' });
		container.setText('[work-dashboard] Open Settings → Work Dashboard and press Starting Point to anchor your boards.');
		return container;
	}

	/** Renders the This Week widget: toolbar (Roll Week, Undo Last Roll, Task Menu, and the view dropdown at the far right), label, and board. */
	renderWeekWidget(el, ctx) {
		if (!this.dashboardFileReady()) {
			this.renderSettingsPrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.fenceIsOnRoleNote(ctx, WORK_LIST_PATH)) {
			this.renderWrongNotePrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.data.settings.startDate) {
			this.renderStartingPointPrompt(el);
			return;
		}
		const container = el.createDiv({ cls: 'work-dashboard work-week-widget' });
		this.registerWeekWidget(container, ctx, (pass) => this.renderThisWeekBody(container, pass));
	}

	/** This Week's contents, rebuilt from scratch into an emptied `container` on every render. Split out of `renderWeekWidget` so `refreshWorkListViews` can redraw it in place; the fence's own gates stay in the entry point, matching how `renderHeatmapWidget` keeps its gates outside `widget.rerender`. `renderCtx` is this redraw's own component, not the block's — see `registerWeekWidget`. */
	renderThisWeekBody(container, renderCtx) {
		const toolbar = container.createDiv({ cls: 'work-week-toolbar' });

		const rollBtn = toolbar.createEl('button', { cls: 'work-btn work-btn-primary', text: 'Roll Week' });
		const archiveReady = this.archiveFileReady();
		if (!archiveReady) {
			rollBtn.disabled = true;
			rollBtn.addClass('is-disabled');
		}
		rollBtn.addEventListener('click', () => this.rollWeek());

		const undoBtn = toolbar.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Undo Last Roll' });
		if (!this.data.undo) {
			undoBtn.disabled = true;
			undoBtn.addClass('is-disabled');
		}
		undoBtn.addEventListener('click', () => this.undoLastRoll());

		const taskMenuBtn = toolbar.createEl('button', { cls: 'work-btn', text: 'Task Menu' });
		taskMenuBtn.addEventListener('click', () => this.openTaskMenu());

		const viewSelect = toolbar.createEl('select', {
			cls: 'dropdown work-week-view-select',
			attr: { 'aria-label': 'Days shown' },
		});
		for (const view of WEEK_VIEWS) viewSelect.createEl('option', { value: view.id, text: view.label });
		viewSelect.value = this.weekView;
		viewSelect.addEventListener('change', () => this.setWeekView(viewSelect.value));

		if (!archiveReady) {
			const banner = container.createDiv({ cls: 'work-dashboard-banner work-dashboard-banner-warning' });
			banner.setText('[work-dashboard] Roll Week is disabled: set a valid archive note path in Settings → Work Dashboard.');
		}

		const label = container.createDiv({ cls: 'work-week-label' });
		label.setText(weekRangeLabel(this.data.thisWeek));

		const days = visibleDayKeys(this.data.thisWeek, this.weekView, todayIsoDateLocal());
		if (this.weekView !== 'week' && days.length === dayOrder().length) {
			container.createDiv({
				cls: 'work-week-view-note',
				text: "Today isn't on this board, so the full week is shown.",
			});
		}
		renderWeekBoard(container, this.data.thisWeek, this, renderCtx, days);
	}

	/** Changes which days This Week shows and remembers it on this device. */
	setWeekView(view) {
		this.weekView = view;
		if (this.app.saveLocalStorage) this.app.saveLocalStorage(WEEK_VIEW_STORAGE_KEY, view);
		this.refreshWorkListViews();
	}

	/** Renders the Next Week widget: board only, no toolbar. */
	renderNextWeekWidget(el, ctx) {
		if (!this.dashboardFileReady()) {
			this.renderSettingsPrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.fenceIsOnRoleNote(ctx, WORK_LIST_PATH)) {
			this.renderWrongNotePrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.data.settings.startDate) {
			this.renderStartingPointPrompt(el);
			return;
		}
		const container = el.createDiv({ cls: 'work-dashboard work-week-widget work-week-widget-next' });
		this.registerWeekWidget(container, ctx, (pass) => renderWeekBoard(container, this.data.nextWeek, this, pass));
	}

	/**
	 * Registers one live week board so `refreshWorkListViews` can redraw
	 * it in place, and draws it once. Same shape as `renderHeatmapWidget`'s
	 * own registration: the widget joins a plugin-level set, and a
	 * `MarkdownRenderChild` tied to `ctx` removes it again when Obsidian
	 * tears the block down, so a closed or re-rendered note leaves nothing
	 * behind. `renderBody` is responsible only for contents — this empties
	 * `container` before each call.
	 *
	 * Each redraw gets its own child component, which is what `renderBody`
	 * receives in place of `ctx`. `renderItemText` registers a
	 * `MarkdownRenderChild` per markdown-rendered task, and those are only
	 * released when whatever they were added to unloads: added straight to
	 * `ctx`, a board redrawn on every Task Menu close would accumulate one
	 * set per redraw, each holding an element `container.empty()` already
	 * detached, until the block itself was torn down. Removing the previous
	 * pass unloads that pass's children with it. Nothing on the board path
	 * reads any other part of `ctx` — `addChild` is the whole contract —
	 * and `ctx.sourcePath` is consumed earlier, by the fence's own gate.
	 */
	registerWeekWidget(container, ctx, renderBody) {
		const child = new MarkdownRenderChild(container);
		let pass = null;
		const widget = {
			container,
			rerender: () => {
				if (pass) child.removeChild(pass);
				container.empty();
				this.hideTooltip();
				pass = new MarkdownRenderChild(container);
				child.addChild(pass);
				renderBody(pass);
			},
		};
		this.weekWidgets.add(widget);
		child.onunload = () => {
			this.weekWidgets.delete(widget);
			this.hideTooltip();
		};
		ctx.addChild(child);
		widget.rerender();
	}

	openTaskMenu() {
		new TaskMenuModal(this.app, this).open();
	}

	/** Entry point for the work-calendar fence: owns a view-only { year, month } closure and re-renders just this widget's container on navigation, event save, or delete. */
	renderCalendarWidget(el, ctx) {
		if (!this.dashboardFileReady()) {
			this.renderSettingsPrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.fenceIsOnRoleNote(ctx, WORK_LIST_PATH)) {
			this.renderWrongNotePrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.data.settings.startDate) {
			this.renderStartingPointPrompt(el);
			return;
		}
		const container = el.createDiv({ cls: 'work-dashboard work-calendar-widget' });
		const today = new Date();
		const state = { year: today.getFullYear(), month: today.getMonth() };
		const rerender = () => this.renderCalendarGrid(container, state, rerender);
		// Leaves the registry when Obsidian tears the block down, the same
		// way `registerWeekWidget` does.
		const child = new MarkdownRenderChild(container);
		this.calendarWidgets.add(rerender);
		child.onunload = () => {
			this.calendarWidgets.delete(rerender);
			this.hideTooltip();
		};
		ctx.addChild(child);
		rerender();
	}

	/** Redraws every live calendar in place, on the month it is already showing. */
	refreshCalendarViews() {
		for (const rerender of this.calendarWidgets) rerender();
	}

	/** Names the color of every category used by an event in the displayed month, Default Category first. Renders nothing for a month with no events. */
	renderCalendarLegend(container, state) {
		const monthPrefix = `${state.year}-${pad2(state.month + 1)}-`;
		const used = new Set();
		for (const [dateKey, events] of Object.entries(this.data.events || {})) {
			if (!dateKey.startsWith(monthPrefix)) continue;
			for (const ev of events) used.add(this.resolveCategory(ev.categoryId));
		}
		if (!used.size) return;

		const legend = container.createDiv({ cls: 'work-calendar-legend' });
		const ordered = [this.resolveCategory(null), ...this.data.categories].filter((category) => used.has(category));
		for (const category of ordered) {
			const entry = legend.createDiv({ cls: 'work-calendar-legend-entry' });
			applyLabelBackground(entry.createDiv({ cls: 'work-tm-tag-swatch' }), category.color);
			entry.createSpan({ text: category.name });
		}
	}

	/** Rebuilds the header (Current Month / ‹ / title / ›), category legend, weekday row, and the fixed 42-cell grid for `state.year`/`state.month`. */
	renderCalendarGrid(container, state, rerender) {
		container.empty();
		this.hideTooltip(); // the chip it belongs to is gone

		const header = container.createDiv({ cls: 'work-calendar-header' });
		const currentBtn = header.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Current Month' });
		currentBtn.addEventListener('click', () => {
			const now = new Date();
			state.year = now.getFullYear();
			state.month = now.getMonth();
			rerender();
		});

		const nav = header.createDiv({ cls: 'work-calendar-nav' });
		const prevBtn = nav.createEl('button', { cls: 'work-btn work-btn-ghost', text: '‹' });
		nav.createDiv({ cls: 'work-calendar-title', text: `${MONTH_NAMES[state.month]} ${state.year}` });
		const nextBtn = nav.createEl('button', { cls: 'work-btn work-btn-ghost', text: '›' });
		prevBtn.addEventListener('click', () => {
			state.month -= 1;
			if (state.month < 0) {
				state.month = 11;
				state.year -= 1;
			}
			rerender();
		});
		nextBtn.addEventListener('click', () => {
			state.month += 1;
			if (state.month > 11) {
				state.month = 0;
				state.year += 1;
			}
			rerender();
		});

		this.renderCalendarLegend(container, state);

		const weekdayRow = container.createDiv({ cls: 'work-calendar-weekdays' });
		for (const label of WEEKDAY_SHORT_LABELS) {
			weekdayRow.createDiv({ cls: 'work-calendar-weekday', text: label });
		}

		const grid = container.createDiv({ cls: 'work-calendar-grid' });
		const todayKey = todayIsoDateLocal();
		for (const date of getMonthMatrix(state.year, state.month)) {
			this.renderCalendarCell(grid, date, state, rerender, todayKey);
		}
	}

	/** Renders one grid cell: the date number, up to MAX_VISIBLE_CHIPS event chips (clamped two lines each) plus a "+N more" overflow chip, and a click-empty-space handler that opens a blank EventModal. */
	renderCalendarCell(grid, date, state, rerender, todayKey) {
		const dateKey = isoDateLocal(date);
		const cell = grid.createDiv({ cls: 'work-calendar-cell' });
		if (date.getMonth() !== state.month) cell.addClass('is-other-month');
		if (dateKey === todayKey) cell.addClass('is-today');

		cell.createDiv({ cls: 'work-calendar-date', text: String(date.getDate()) });

		const chipsWrap = cell.createDiv({ cls: 'work-calendar-chips' });
		const events = (this.data.events || {})[dateKey] || [];
		const visible = events.slice(0, MAX_VISIBLE_CHIPS);
		for (const ev of visible) {
			const chip = chipsWrap.createDiv({ cls: 'work-calendar-chip' });
			chip.createSpan({ cls: 'work-calendar-chip-title', text: ev.title });
			const category = this.resolveCategory(ev.categoryId);
			if (category.color) chip.style.backgroundColor = category.color;
			this.bindEventDescription(chip, ev);
			chip.addEventListener('click', (e) => {
				e.stopPropagation();
				this.openEventModal(dateKey, ev, rerender);
			});
		}
		if (events.length > visible.length) {
			const more = chipsWrap.createDiv({
				cls: 'work-calendar-chip work-calendar-chip-more',
				text: `+${events.length - visible.length} more`,
			});
			more.addEventListener('click', (e) => {
				e.stopPropagation();
				new DayEventsModal(this.app, this, dateKey, rerender).open();
			});
		}

		cell.addEventListener('click', () => this.openEventModal(dateKey, null, rerender));
	}

	/**
	 * Shows the plugin's own tooltip while the pointer is over `el`; `fill`
	 * builds its contents each time. Use this, not a `title` attribute, for
	 * anything shown on hover (ADR-0011). If `fill` renders markdown, it
	 * returns that promise, so the tooltip is placed again at its final size.
	 */
	bindTooltip(el, fill) {
		el.addEventListener('mouseenter', () => {
			this.hideTooltip();
			const tooltipEl = el.ownerDocument.body.createDiv({ cls: 'work-heatmap-tooltip work-text-tooltip' });
			const component = new MarkdownRenderChild(tooltipEl);
			component.load();
			this.activeTooltip = { tooltipEl, component };
			const rendered = fill(tooltipEl, component);
			this.positionHeatmapTooltip(tooltipEl, el);
			if (rendered) {
				rendered.then(() => {
					if (tooltipEl.isConnected) this.positionHeatmapTooltip(tooltipEl, el);
				});
			}
		});
		el.addEventListener('mouseleave', () => this.hideTooltip());
	}

	/** Also called by every redraw and teardown of a widget that binds tooltips: an element removed under the pointer never fires `mouseleave`. */
	hideTooltip() {
		if (!this.activeTooltip) return;
		this.activeTooltip.component.unload();
		this.activeTooltip.tooltipEl.remove();
		this.activeTooltip = null;
	}

	/** Marks an event that has a description with 📝, and shows its title, category, and description on hovering anywhere over `el`. Nothing for an event without one: the calendar already shows the rest. */
	bindEventDescription(el, event) {
		const description = (event.description || '').trim();
		if (!description) return;
		createFirstLineSlot(el).createSpan({ cls: 'work-item-desc-glyph', text: '📝' });
		this.bindTooltip(el, (tooltipEl) => {
			tooltipEl.createDiv({ cls: 'work-heatmap-tooltip-date', text: event.title });

			const category = this.resolveCategory(event.categoryId);
			const categoryRow = tooltipEl.createDiv({ cls: 'work-calendar-legend-entry' });
			applyLabelBackground(categoryRow.createDiv({ cls: 'work-tm-tag-swatch' }), category.color);
			categoryRow.createSpan({ text: category.name });
			tooltipEl.createDiv({ cls: 'work-text-tooltip-body', text: description });
		});
		// The click opens a modal, which the tooltip would sit on top of.
		el.addEventListener('click', () => this.hideTooltip());
	}

	openEventModal(dateKey, existingEvent, onSaved) {
		new EventModal(this.app, this, dateKey, existingEvent, onSaved).open();
	}

	addEvent(dateKey, title, description, categoryId) {
		if (!this.data.events[dateKey]) this.data.events[dateKey] = [];
		const event = { id: nextId('e'), title, description };
		if (categoryId) event.categoryId = categoryId;
		this.data.events[dateKey].push(event);
		this.scheduleSave();
		return event;
	}

	updateEvent(dateKey, eventId, title, description, categoryId) {
		const list = (this.data.events || {})[dateKey] || [];
		const ev = list.find((e) => e.id === eventId);
		if (!ev) return;
		ev.title = title;
		ev.description = description;
		if (categoryId) ev.categoryId = categoryId;
		else delete ev.categoryId;
		this.scheduleSave();
	}

	deleteEvent(dateKey, eventId) {
		const list = (this.data.events || {})[dateKey];
		if (!list) return;
		const idx = list.findIndex((e) => e.id === eventId);
		if (idx === -1) return;
		list.splice(idx, 1);
		if (list.length === 0) delete this.data.events[dateKey];
		this.scheduleSave();
	}

	/**
	 * Redraws every live week board, so edits made in the Task Menu modal
	 * (which mutates `this.data` directly, bypassing what those boards
	 * already drew) are visible as soon as the modal closes, in both
	 * Reading and Live Preview mode.
	 *
	 * This redraws the board elements themselves, through the registry
	 * `registerWeekWidget` maintains, rather than recreating the view
	 * around them. It used to round-trip each matching leaf through
	 * `setViewState({type: 'empty'})` and back, which rebuilds the whole
	 * markdown view: that discarded the reader's scroll position every
	 * time the Task Menu closed, dropping them back at the top of the
	 * note. Only `work-week`/`work-week-next` content depends on what the
	 * Task Menu changed, so only that is rebuilt; everything else in the
	 * view, scroll position included, is left untouched.
	 *
	 * Boards in a note other than the configured dashboard note cannot
	 * appear here at all — `fenceIsOnRoleNote` refuses to render one, so
	 * it never registers.
	 */
	refreshWorkListViews() {
		for (const widget of this.weekWidgets) widget.rerender();
	}

	/**
	 * Rebuilds the open views that currently display something this
	 * plugin rendered, by round-tripping each through
	 * `setViewState({type: 'empty'})` and back.
	 *
	 * Unlike `refreshWorkListViews`, this cannot redraw widgets in place.
	 * What has to change here is which *branch* each fence takes —
	 * `dashboardFileReady()`, `fenceIsOnRoleNote()`, the Starting Point
	 * gate — and those are evaluated only when Obsidian re-invokes the
	 * code block processor, which a settings write does not trigger on
	 * its own. A fence currently showing a placeholder has no widget
	 * registered to redraw at all, so re-running the processor is the
	 * only thing that can turn it back into a live board. Called after
	 * every settings path commit, so an open note updates to or from the
	 * empty state live, with no app reload (see Phase 2's "render without
	 * a reload" verification).
	 *
	 * Two things keep that from costing more than it needs to:
	 *
	 * It is scoped by what is *rendered*, not by path. Every renderer
	 * here — live widget and placeholder alike — emits a `.work-dashboard`
	 * element, so that class is an exact, synchronous test for "this view
	 * is showing something whose branch could change". Path alone is the
	 * wrong test: the placeholder text names the configured note, so a
	 * path edit restates every fence in the vault, not just the two notes
	 * being pointed at. A note with no `work-*` fence is now skipped
	 * rather than torn down and rebuilt for nothing. A fence Obsidian has
	 * not rendered yet (scrolled out of view in a long note) has no
	 * element and is skipped correctly — it reads the current gates
	 * whenever it does render.
	 *
	 * Scroll and cursor are carried across the round trip through
	 * `setViewState`'s own `eState` argument, so a settings commit no
	 * longer dumps the reader at the top of the note.
	 */
	async refreshAllMarkdownViews() {
		const leaves = this.app.workspace
			.getLeavesOfType('markdown')
			.filter((leaf) => leaf.view && leaf.view.contentEl && leaf.view.contentEl.querySelector('.work-dashboard'));
		for (const leaf of leaves) {
			const state = leaf.getViewState();
			const eState = typeof leaf.view.getEphemeralState === 'function' ? leaf.view.getEphemeralState() : null;
			await leaf.setViewState({ type: 'empty' });
			await leaf.setViewState(state, eState || undefined);
		}
	}

	rollWeek() {
		new RollWeekConfirmModal(this.app, this).open();
	}

	/**
	 * Pushes `data.settings`' three path/year fields onto the module-level
	 * `WORK_LIST_PATH` / `ARCHIVE_PATH` / `ARCHIVE_NOTE_YEAR` variables every
	 * existing function already reads, and drops `archiveCache` so a
	 * changed path or year can never serve a stale parse. Called once from
	 * `onload` after the data merge, and again after every settings write
	 * (path edits, Starting Point, restore) so a change takes effect with
	 * no reload.
	 */
	applySettings() {
		const settings = this.data.settings || {};
		WORK_LIST_PATH = settings.dashboardNotePath || '';
		ARCHIVE_PATH = settings.archiveNotePath || '';
		ARCHIVE_NOTE_YEAR = settings.archiveBaseYear || new Date().getFullYear();
		WEEK_LAYOUT = settings.weekLayout || 'mon-fri';
		this.archiveCache = null;
	}

	/**
	 * Phase 8: the settings dropdown's entry point for a week-layout
	 * change. Diffs the old and new day sets (via the layout-parameterized
	 * `dayOrderForLayout`, not the global `WEEK_LAYOUT`, so this never
	 * mutates state before a decision is made) into days the new layout
	 * drops and days it adds, then applies exactly the semantics the plan
	 * calls for:
	 *
	 * - Lengthening (new days, no dropped days): the dropped-day branch
	 *   below never fires, so this falls straight through to
	 *   `finishWeekLayoutChange`, which adds a blank skeleton for each new
	 *   day.
	 * - Shortening with no items on the days about to disappear: same
	 *   fall-through — nothing to move, so nothing blocks.
	 * - Shortening with items on a day about to disappear: blocked.
	 *   `ShortenWeekConfirmModal` offers "Move those items to Friday",
	 *   "Discard and switch anyway", or Cancel; nothing is dropped
	 *   *silently* — Discard still deletes on request, same as the
	 *   explicit "Create note here" / "Use this note" choices elsewhere
	 *   in this plugin are deliberate actions, not defaults.
	 * - Start-day-only change (`mon-sun` <-> `sun-sat`, same seven days,
	 *   different order): both diffs are empty, so this falls straight
	 *   through with no item changes at all, same as Phase 7's day-offset
	 *   math says it should — only `dayOffset('sun')` moves.
	 *
	 * Returns a Promise<boolean>: `true` once the switch has actually been
	 * applied, `false` if the owner cancelled a blocked switch (in which
	 * case the dropdown reverts its own displayed value).
	 */
	async changeWeekLayout(newLayout) {
		const settings = this.data.settings;
		const oldLayout = settings.weekLayout || 'mon-fri';
		if (oldLayout === newLayout) return true;

		const oldDays = dayOrderForLayout(oldLayout);
		const newDays = dayOrderForLayout(newLayout);
		const droppedDays = oldDays.filter((d) => !newDays.includes(d));
		const addedDays = newDays.filter((d) => !oldDays.includes(d));

		const atRiskDays = [];
		for (const dayKey of droppedDays) {
			let count = 0;
			for (const weekKey of ['thisWeek', 'nextWeek']) {
				const week = this.data[weekKey];
				count += ((week && week.days && week.days[dayKey]) || []).length;
			}
			if (count > 0) atRiskDays.push({ dayKey, count });
		}

		if (atRiskDays.length > 0) {
			return new Promise((resolve) => {
				new ShortenWeekConfirmModal(this.app, atRiskDays, {
					onMove: async () => {
						for (const { dayKey } of atRiskDays) {
							for (const weekKey of ['thisWeek', 'nextWeek']) {
								const week = this.data[weekKey];
								if (!week || !week.days) continue;
								const items = week.days[dayKey] || [];
								if (items.length) week.days.fri = [...(week.days.fri || []), ...items];
							}
						}
						for (const dayKey of droppedDays) {
							for (const weekKey of ['thisWeek', 'nextWeek']) {
								const week = this.data[weekKey];
								if (week && week.days) delete week.days[dayKey];
							}
						}
						await this.finishWeekLayoutChange(newLayout, addedDays);
						new Notice(
							`[work-dashboard] moved ${atRiskDays.map((d) => DAY_INFO[d.dayKey].name).join(' and ')} items to Friday and switched the week layout`
						);
						resolve(true);
					},
					// Added after live verification, on explicit request: the
					// one path that deletes rather than moves. Items are not
					// recoverable through the plugin after this — completion
					// events already stay in the log either way (see
					// `deleteTag` for the same pattern), but the items
					// themselves are gone, which is why this is a distinct,
					// explicitly-labeled button rather than Move's default.
					onDiscard: async () => {
						for (const dayKey of droppedDays) {
							for (const weekKey of ['thisWeek', 'nextWeek']) {
								const week = this.data[weekKey];
								if (week && week.days) delete week.days[dayKey];
							}
						}
						await this.finishWeekLayoutChange(newLayout, addedDays);
						new Notice(
							`[work-dashboard] discarded ${atRiskDays.map((d) => DAY_INFO[d.dayKey].name).join(' and ')} items and switched the week layout`
						);
						resolve(true);
					},
					onCancel: () => resolve(false),
				}).open();
			});
		}

		// Nothing at risk: drop any now-unused (and already-empty) day keys
		// so a future lengthening starts from a clean blank skeleton rather
		// than reusing whatever an earlier switch left behind.
		for (const dayKey of droppedDays) {
			for (const weekKey of ['thisWeek', 'nextWeek']) {
				const week = this.data[weekKey];
				if (week && week.days) delete week.days[dayKey];
			}
		}
		await this.finishWeekLayoutChange(newLayout, addedDays);

		if (addedDays.length > 0) {
			new Notice(`[work-dashboard] added ${addedDays.map((d) => DAY_INFO[d].name).join(' and ')} to your board`);
		} else if (droppedDays.length > 0) {
			new Notice(`[work-dashboard] removed ${droppedDays.map((d) => DAY_INFO[d].name).join(' and ')} from your board`);
		} else {
			// Start-day-only change: the plan calls this out by name so it
			// isn't a surprise ("it only changes dayOffset('sun'), so
			// Sunday's card changes date by seven days").
			new Notice("[work-dashboard] week layout updated — Sunday's card now falls on a different date");
		}
		return true;
	}

	/** Shared tail of `changeWeekLayout`'s three non-blocked paths: adds a blank skeleton for each newly-visible day (only where one doesn't already exist, so re-lengthening after a shorten-and-move never clobbers anything), commits the new layout, and refreshes views with no reload. */
	async finishWeekLayoutChange(newLayout, addedDays) {
		for (const dayKey of addedDays) {
			for (const weekKey of ['thisWeek', 'nextWeek']) {
				const week = this.data[weekKey];
				if (week && week.days && !week.days[dayKey]) week.days[dayKey] = blankDayItems(dayKey);
			}
		}
		this.data.settings.weekLayout = newLayout;
		this.applySettings();
		await this.flushSave();
		await this.refreshAllMarkdownViews();
	}

	/**
	 * True only when ARCHIVE_PATH resolves to an actual markdown file
	 * *and* that note has every fence the archive role owns. Roll Week
	 * and Undo both bail without this. The fence check closes a real gap
	 * (see the Phase 3/4 deviation below): a note missing its
	 * `work-archive` fence — e.g. because `InsertBlocksModal` was
	 * cancelled — used to still read as "ready" here, since this only
	 * ever checked whether the path resolved to *a* file, never whether
	 * that file actually had the fence Roll Week needs.
	 */
	archiveFileReady() {
		return resolveMarkdownFile(this.app.vault, ARCHIVE_PATH) !== null && this.isRoleComplete(ARCHIVE_PATH);
	}

	/** True only when WORK_LIST_PATH resolves to an actual markdown file *and* that note has every fence the dashboard role owns. Same fence-completeness gap and fix as `archiveFileReady` above. */
	dashboardFileReady() {
		return resolveMarkdownFile(this.app.vault, WORK_LIST_PATH) !== null && this.isRoleComplete(WORK_LIST_PATH);
	}

	/**
	 * Whether `path` has every fence its currently-configured role(s)
	 * own, read from the in-memory `fenceCompleteness` cache —
	 * deliberately not a live, synchronous check, since Obsidian has no
	 * synchronous file read. An unset or not-yet-checked path reads as
	 * complete rather than incomplete: the cache is only ever populated
	 * at moments that already know the real answer (see
	 * `refreshFenceCompleteness`'s doc comment), so "not yet checked" is
	 * never itself evidence of a problem, and defaulting to incomplete
	 * would wrongly gate a path the cache just hasn't looked at yet.
	 */
	isRoleComplete(path) {
		if (!path) return false;
		if (!this.fenceCompleteness.has(path)) return true;
		return this.fenceCompleteness.get(path);
	}

	/**
	 * Re-reads `path` and records in `fenceCompleteness` whether it has
	 * every fence its currently-configured role(s) own. By design, this
	 * is called only at moments that already know the answer without a
	 * read — `populateEmptyNote` and `appendMissingFences` both set the
	 * cache directly to `true` themselves, since each writes exactly the
	 * fences that were missing — so the one caller of this method is
	 * `refreshConfiguredFenceCompleteness` at `onload`, the single moment
	 * a restart has no other way to learn the answer. Deliberately not
	 * re-run on every render, nor on `vault.on('modify')`: a fence
	 * deleted by hand after the fact is not caught until the next
	 * `onload` or settings path commit, a scope decision made explicitly
	 * rather than defaulted into, per the Phase 3/4 deviation below.
	 *
	 * Returns whether this re-read actually changed the answer every gate
	 * reads — `isRoleComplete(path)`, not the raw cache entry, since an
	 * unchecked path and a path checked and found complete both read as
	 * `true` there and are therefore indistinguishable to a caller. Lets
	 * `refreshConfiguredFenceCompleteness` skip a view refresh nothing
	 * would observe.
	 */
	async refreshFenceCompleteness(path) {
		const before = this.isRoleComplete(path);
		const file = resolveMarkdownFile(this.app.vault, path);
		const fenceIds = this.ownedFenceIds(path);
		if (!file || fenceIds.length === 0) {
			this.fenceCompleteness.delete(path);
			return this.isRoleComplete(path) !== before;
		}
		const text = await this.app.vault.read(file);
		this.fenceCompleteness.set(path, missingFences(text, fenceIds).length === 0);
		return this.isRoleComplete(path) !== before;
	}

	/**
	 * Runs `refreshFenceCompleteness` for both currently-configured paths
	 * (deduped when they are the same note). Called once from `onload`,
	 * fired without being awaited there so plugin load itself is not held
	 * up on a vault read — the brief window before this resolves still
	 * defaults to "complete" (see `isRoleComplete`), so the only
	 * user-visible effect of that window is a short-lived false "ready"
	 * for a path that turns out to be incomplete.
	 *
	 * Views are refreshed only when a re-read actually contradicted that
	 * optimistic default. On the normal startup — both notes complete, so
	 * the default was already right — nothing is refreshed at all, which
	 * still matters even though `refreshAllMarkdownViews` now both skips
	 * views showing nothing this plugin rendered and preserves scroll and
	 * cursor: for the views it does keep, it re-runs every code block
	 * processor in them. That is the correct price for a path that really
	 * did turn out incomplete, and pure cost otherwise.
	 */
	async refreshConfiguredFenceCompleteness() {
		const settings = this.data.settings || {};
		const paths = [...new Set([settings.dashboardNotePath, settings.archiveNotePath].filter(Boolean))];
		let changed = false;
		for (const path of paths) {
			if (await this.refreshFenceCompleteness(path)) changed = true;
		}
		if (changed) await this.refreshAllMarkdownViews();
	}

	/** True when `path` is configured as both the dashboard and the archive note. */
	isSharedNotePath(path) {
		const settings = this.data.settings || {};
		return !!path && path === settings.dashboardNotePath && path === settings.archiveNotePath;
	}

	/** The fence ids `path` owns, derived from which configured role(s) it currently plays. Empty when `path` is not configured as either. */
	ownedFenceIds(path) {
		const settings = this.data.settings || {};
		const ids = [];
		if (path && path === settings.dashboardNotePath) ids.push('work-calendar', 'work-week', 'work-week-next', 'work-heatmap');
		if (path && path === settings.archiveNotePath) ids.push('work-archive');
		return ids;
	}

	/**
	 * Phase 3's three-branch entry point for one configured note path.
	 * Called from a settings path commit, the Phase 4 Create-blank and
	 * use-existing branches, and the command below — never from
	 * `onload` or `vault.on('rename')` (a renamed note already carries
	 * its content, and a restarted plugin must not refill a note the
	 * owner deliberately emptied).
	 *
	 * Also the single place `fenceCompleteness` is set for branches 2 and
	 * 3 (branch 1 sets its own, directly, in `populateEmptyNote`): branch
	 * 3 (nothing missing) records `true`. Branch 2 records `false`
	 * *before* `InsertBlocksModal` even opens, and refreshes every view
	 * immediately — not only after Cancel. This is what actually fixes
	 * the gap in the Phase 3/4 deviation below: a note genuinely missing
	 * one of its own fences right now is not "ready" while that is still
	 * true, whether or not the owner has decided yet whether to fix it.
	 */
	async populateConfiguredNote(path) {
		const file = resolveMarkdownFile(this.app.vault, path);
		if (!file) return; // never creates a note
		const fenceIds = this.ownedFenceIds(path);
		if (fenceIds.length === 0) return;

		const currentText = await this.app.vault.read(file);
		if (currentText.trim() === '') {
			await this.populateEmptyNote(file, fenceIds);
			return;
		}

		const missing = missingFences(currentText, fenceIds);
		if (missing.length === 0) {
			this.fenceCompleteness.set(path, true); // branch 3: already fully populated, do nothing
			return;
		}
		this.fenceCompleteness.set(path, false);
		await this.refreshAllMarkdownViews();
		new InsertBlocksModal(this.app, this, file, missing, this.isSharedNotePath(path)).open();
	}

	/**
	 * Branch 1: writes the full scaffold into `file`, but only if it is
	 * still genuinely empty when `vault.process` hands it the text —
	 * re-checked here rather than trusting the emptiness this method was
	 * called with, for the same reason Phase 1 moved `insertArchiveEntry`
	 * inside `vault.process`: `commitPath` can fire again (a rapid blur,
	 * a suggester click) before an earlier write for the same path
	 * settles. `populatingPaths` additionally refuses a second concurrent
	 * populate for the same path outright.
	 */
	async populateEmptyNote(file, fenceIds) {
		if (this.populatingPaths.has(file.path)) return;
		this.populatingPaths.add(file.path);
		try {
			const scaffold = buildNoteScaffold(fenceIds, this.isSharedNotePath(file.path));
			let wrote = false;
			await this.app.vault.process(file, (currentText) => {
				if (currentText.trim() !== '') return currentText;
				wrote = true;
				return scaffold;
			});
			if (wrote) {
				// Writes exactly the fences `fenceIds` asked for, so the
				// note is now complete — no need to re-read to confirm it.
				this.fenceCompleteness.set(file.path, true);
				await this.refreshAllMarkdownViews();
			}
		} finally {
			this.populatingPaths.delete(file.path);
		}
	}

	/**
	 * Branch 2's write, run only from `InsertBlocksModal`'s Append button.
	 * Re-checks which of `fenceIds` are still missing against the text
	 * `vault.process` hands in, and appends only those — so a second
	 * click (or a commit racing a suggester click) can never append a
	 * duplicate fence. Existing content is never touched.
	 *
	 * Where the new section lands depends on whether the note already
	 * has a `work-archive` fence. The archive fence must always end up
	 * *last* among a shared note's fences (`insertArchiveEntry` anchors
	 * on it, per the Phase 1/2 deviation above) — correct automatically
	 * when the archive fence is itself one of the fences being added
	 * (nothing exists after it yet, so appending at the end is appending
	 * after everything), but wrong when the archive fence was set up
	 * *first* and dashboard fences are being added second: appending
	 * those at the end of the note would land them after the archive
	 * fence, not before it. In that case the new section is inserted
	 * right before the existing archive *section* (its heading and
	 * fence together, via `archiveSectionStart`) instead of at the
	 * note's end.
	 */
	async appendMissingFences(file, fenceIds, isShared) {
		if (this.populatingPaths.has(file.path)) return;
		this.populatingPaths.add(file.path);
		try {
			let appendedAny = false;
			await this.app.vault.process(file, (currentText) => {
				const stillMissing = missingFences(currentText, fenceIds);
				if (stillMissing.length === 0) return currentText;
				appendedAny = true;
				const block = buildNoteScaffold(stillMissing, isShared);
				const archiveAlreadyPresent = !stillMissing.includes('work-archive') && hasFence(currentText, 'work-archive');

				if (archiveAlreadyPresent) {
					const insertAt = archiveSectionStart(currentText);
					const before = currentText.slice(0, insertAt);
					const after = currentText.slice(insertAt);
					const leadSep =
						before.length === 0 ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
					return before + leadSep + block + '\n\n' + after;
				}

				const sep = currentText.endsWith('\n\n') ? '' : currentText.endsWith('\n') ? '\n' : '\n\n';
				return currentText + sep + block;
			});
			if (appendedAny) {
				// Appends exactly the fences that were still missing, so
				// the note now has everything `fenceIds` asked for.
				this.fenceCompleteness.set(file.path, true);
				await this.refreshAllMarkdownViews();
			}
		} finally {
			this.populatingPaths.delete(file.path);
		}
	}

	/** Command entry point for Phase 3's logic, run on demand for both configured paths (deduped when they are the same note) so the scaffold can be recovered after hand-editing without touching settings. */
	async insertDashboardBlocksCommand() {
		const settings = this.data.settings || {};
		const paths = [...new Set([settings.dashboardNotePath, settings.archiveNotePath].filter(Boolean))];
		if (paths.length === 0) {
			new Notice('[work-dashboard] set a dashboard or archive note path first, in Settings → Work Dashboard');
			return;
		}
		for (const path of paths) {
			await this.populateConfiguredNote(path);
		}
	}

	/**
	 * Phase 4: follows a drag-and-drop rename of either configured note.
	 * Only an exact old-path match on a configured key triggers an
	 * update, so renaming an unrelated note is a no-op. Never calls
	 * Phase 3's populate — the renamed note already carries its content.
	 */
	async handleVaultRename(file, oldPath) {
		if (!(file instanceof TFile)) return;
		const settings = this.data.settings || {};
		const movedLabels = [];
		if (settings.dashboardNotePath === oldPath) {
			settings.dashboardNotePath = file.path;
			movedLabels.push('Dashboard note');
		}
		if (settings.archiveNotePath === oldPath) {
			settings.archiveNotePath = file.path;
			movedLabels.push('Archive note');
		}
		if (movedLabels.length === 0) return;

		// The note's own content, fences included, moved with it — carry
		// its fence-completeness forward under the new path rather than
		// letting it default back to "complete, not yet checked".
		if (this.fenceCompleteness.has(oldPath)) {
			this.fenceCompleteness.set(file.path, this.fenceCompleteness.get(oldPath));
			this.fenceCompleteness.delete(oldPath);
		}

		this.applySettings();
		await this.flushSave();
		if (this.settingTab) {
			this.settingTab.display();
		}
		await this.refreshAllMarkdownViews();
		new Notice(`[work-dashboard] ${movedLabels.join(' and ')} moved to "${file.path}"`);
	}

	/**
	 * Archives This Week into the archive note, promotes Next Week to This Week, and
	 * seeds a fresh blank Next Week. Snapshots the archive note text plus
	 * both weeks' data first, so Undo last roll can restore both in one step.
	 *
	 * `rollInProgress` blocks a second concurrent call, and the archive
	 * insertion is computed inside the `vault.process` callback, from the
	 * text `process` itself hands in, rather than from `archiveTextBefore`
	 * captured earlier. Computing it before the callback and writing it
	 * with a plain `vault.modify`/captured string let two overlapping rolls
	 * each discard the other's insertion while both still advanced
	 * `thisWeek`/`nextWeek` — the root cause of the Week 49/50 data loss
	 * this phase rebuilds the fix for.
	 */
	/**
	 * The single-week archive+promote step both the public Roll Week
	 * command and Phase 6's Starting Point fast-forward run — pulled out
	 * of `performRollWeek` so fast-forwarding N weeks is N calls to the
	 * same already-verified-safe step instead of a second, separately
	 * maintained copy of it (see the Phase 1 doc comment above on why the
	 * insertion must be computed inside `vault.process`, from the text
	 * `process` itself hands in).
	 *
	 * Callers are responsible for `archiveFileReady()` and
	 * `rollInProgress` — this does not check or set either, so a
	 * fast-forward loop can hold `rollInProgress` for its whole sequence
	 * rather than having it flicker open between individual weeks. Throws
	 * if the archive path does not resolve, which only happens if a
	 * caller skipped its own `archiveFileReady()` check.
	 */
	async rollWeekStep() {
		const file = resolveMarkdownFile(this.app.vault, ARCHIVE_PATH);
		if (!file) throw new Error(`archive file not found: ${ARCHIVE_PATH}`);

		const archiveTextBefore = await this.app.vault.read(file);
		const snapshot = {
			archiveText: archiveTextBefore,
			thisWeek: JSON.parse(JSON.stringify(this.data.thisWeek)),
			nextWeek: JSON.parse(JSON.stringify(this.data.nextWeek)),
		};

		let rollover = false;
		await this.app.vault.process(file, (currentText) => {
			const inserted = insertArchiveEntry(currentText, this.data.thisWeek, this.data.tags);
			rollover = inserted.rollover;
			return inserted.text;
		});

		this.data.undo = snapshot;
		this.data.thisWeek = this.data.nextWeek;
		const newNextMonday = addDays(parseIsoDate(this.data.thisWeek.monday), 7);
		// Phase 10: the new Next Week comes from
		// `settings.defaultTemplateId` when one is set, and from the
		// blank skeleton when it is not. `weekFromTemplate` returns the
		// same shape `blankWeekSkeleton` does, so nothing downstream --
		// the archive serializer, the board, `rollWeekStep`'s own undo
		// snapshot -- can tell which branch produced the week.
		const defaultTemplate = this.defaultTemplate();
		this.data.nextWeek = defaultTemplate
			? weekFromTemplate(defaultTemplate, newNextMonday)
			: blankWeekSkeleton(newNextMonday, '');

		return rollover;
	}

	async performRollWeek() {
		if (this.rollInProgress) {
			new Notice('[work-dashboard] a roll is already in progress');
			return;
		}
		if (!this.archiveFileReady()) {
			new Notice(`[work-dashboard] archive file not found: ${ARCHIVE_PATH}`);
			return;
		}

		this.rollInProgress = true;
		try {
			const rollover = await this.rollWeekStep();

			await this.flushSave();
			await this.refreshWorkListViews();

			new Notice(
				rollover
					? '[work-dashboard] rolled week; archived week fell past the archive note\'s year, filed under a new year heading'
					: '[work-dashboard] rolled week into archive'
			);
		} finally {
			this.rollInProgress = false;
		}
	}

	/** Restores both the archive note text and both in-flight weeks from the pre-roll snapshot, then clears it. */
	async undoLastRoll() {
		if (this.rollInProgress) {
			new Notice('[work-dashboard] a roll is already in progress');
			return;
		}

		const snapshot = this.data.undo;
		if (!snapshot) {
			new Notice('[work-dashboard] nothing to undo');
			return;
		}

		this.rollInProgress = true;
		try {
			const file = resolveMarkdownFile(this.app.vault, ARCHIVE_PATH);
			if (file) {
				await this.app.vault.process(file, () => snapshot.archiveText);
			}

			this.data.thisWeek = snapshot.thisWeek;
			this.data.nextWeek = snapshot.nextWeek;
			this.data.undo = null;

			await this.flushSave();
			await this.refreshWorkListViews();

			new Notice('[work-dashboard] last roll undone');
		} finally {
			this.rollInProgress = false;
		}
	}

	/** Entry point for the work-archive fence: owns a view-only { selectedMonth, selectedWeekHeading } closure and re-renders just this widget's container on navigation. */
	renderArchiveNavigator(el, ctx) {
		if (!this.archiveFileReady()) {
			this.renderSettingsPrompt(el, 'archive', ARCHIVE_PATH);
			return;
		}
		if (!this.fenceIsOnRoleNote(ctx, ARCHIVE_PATH)) {
			this.renderWrongNotePrompt(el, 'archive', ARCHIVE_PATH);
			return;
		}
		const container = el.createDiv({ cls: 'work-dashboard work-archive-widget' });
		const state = { selectedMonth: null, selectedWeekHeading: null };
		const rerender = () => this.renderArchiveNavigatorBody(container, state, rerender);
		rerender();
	}

	/** Parses the archive note into { months } once per mtime, so repeated re-renders between edits never re-scan the file (see PLAN.md Phase 10 performance notes). */
	async getArchiveStructure() {
		const file = resolveMarkdownFile(this.app.vault, ARCHIVE_PATH);
		if (!file) return null;
		const mtime = file.stat.mtime;
		if (this.archiveCache && this.archiveCache.mtime === mtime) {
			return this.archiveCache.structure;
		}
		const text = await this.app.vault.cachedRead(file);
		const structure = parseArchiveStructure(text, ARCHIVE_NOTE_YEAR);
		this.archiveCache = { mtime, structure };
		return structure;
	}

	/** True if the archive note resolves and has at least one `### Week` section under any month. False (not an error) when the archive note is unset, invalid, or genuinely has no archived weeks yet — any of those read as "nothing to protect" for `isFreshInstall`. */
	async hasExistingArchiveWeeks() {
		const structure = await this.getArchiveStructure();
		if (!structure) return false;
		return structure.months.some((month) => month.weeks.length > 0);
	}

	/** Starting Point's "no existing data" check: no `startDate` set yet, no completion events, no calendar events, and no archived weeks. All four together, not any one alone — a fresh install with a calendar event already added (but no Starting Point run yet) still counts as having data worth protecting. */
	async isFreshInstall() {
		const noStartDate = !this.data.settings.startDate;
		const noCompletions = !(this.data.completions && this.data.completions.length);
		const noEvents = !(this.data.events && Object.keys(this.data.events).length);
		const noArchiveWeeks = !(await this.hasExistingArchiveWeeks());
		return noStartDate && noCompletions && noEvents && noArchiveWeeks;
	}

	/**
	 * Starting Point's entry point, called from `StartingPointModal`'s
	 * Confirm button. Always writes a backup first, per the plan, before
	 * branching into exactly one of the three cases the plan defines:
	 *
	 * - No existing data → anchors directly, no further confirm (the
	 *   `StartingPointModal` Confirm the owner already clicked to get
	 *   here is the only confirmation this branch needs).
	 * - An existing install, chosen week earlier than the current This
	 *   Week → `runStartingPointPast` (its own two-confirm sequence).
	 * - An existing install, chosen week on or after the current This
	 *   Week → `runStartingPointFuture` (its own single confirm).
	 */
	async beginStartingPoint(chosenDate, settingTab) {
		await this.writeBackup('starting-point');

		const fresh = await this.isFreshInstall();
		const chosenMonday = mondayOfDate(chosenDate);
		const chosenYear = chosenDate.getUTCFullYear();

		if (fresh) {
			this.data.settings.startDate = formatIsoDate(chosenDate);
			this.data.settings.archiveBaseYear = chosenYear;
			this.data.thisWeek = blankWeekSkeleton(chosenMonday, '');
			this.data.nextWeek = blankWeekSkeleton(addDays(chosenMonday, 7), '');
			this.applySettings();
			await this.flushSave();
			await this.refreshAllMarkdownViews();
			if (settingTab) settingTab.display();
			new Notice(`[work-dashboard] starting point set to ${weekRangeLabel(this.data.thisWeek)}`);
			return;
		}

		const currentMonday = parseIsoDate(this.data.thisWeek.monday);
		if (chosenMonday < currentMonday) {
			await this.runStartingPointPast(chosenDate, chosenMonday, chosenYear, settingTab);
		} else {
			await this.runStartingPointFuture(chosenDate, chosenMonday, chosenYear, settingTab);
		}
	}

	/**
	 * Existing install, chosen week earlier than the current This Week.
	 * Confirm #1 (`StartingPointPastConfirmModal`) states the live counts
	 * and clears `completions`/`events`/`undo`, then re-anchors This
	 * Week / Next Week to the chosen date — the archive note is not
	 * touched by this step. Confirm #2 (`offerArchiveTrim`), offered
	 * separately right after, is the only place this flow can touch the
	 * archive note, and only when something actually qualifies.
	 */
	async runStartingPointPast(chosenDate, chosenMonday, chosenYear, settingTab) {
		const completionsCount = (this.data.completions || []).length;
		const eventsCount = Object.values(this.data.events || {}).reduce(
			(sum, list) => sum + (list ? list.length : 0),
			0
		);

		new StartingPointPastConfirmModal(this.app, this, { completionsCount, eventsCount }, async () => {
			this.data.completions = [];
			this.data.events = {};
			this.data.undo = null;
			this.data.settings.startDate = formatIsoDate(chosenDate);
			this.data.settings.archiveBaseYear = chosenYear;
			this.data.thisWeek = blankWeekSkeleton(chosenMonday, '');
			this.data.nextWeek = blankWeekSkeleton(addDays(chosenMonday, 7), '');
			this.applySettings();
			await this.flushSave();
			await this.refreshAllMarkdownViews();
			if (settingTab) settingTab.display();
			new Notice(
				`[work-dashboard] cleared ${completionsCount} completion event(s) and ${eventsCount} calendar event(s); starting point set to ${weekRangeLabel(
					this.data.thisWeek
				)}`
			);

			await this.offerArchiveTrim(chosenMonday);
		}).open();
	}

	/**
	 * Confirm #2 of the past-date flow: lists every archived week whose
	 * own Monday now sits on or after the new start, via
	 * `removeArchiveWeekSectionsOnOrAfter` (so the listing and the
	 * removal can never disagree about which sections qualify), and
	 * opens `StartingPointArchiveTrimModal` only when at least one does.
	 * No note read at all, let alone a write, happens when nothing
	 * qualifies.
	 */
	async offerArchiveTrim(chosenMonday) {
		const file = resolveMarkdownFile(this.app.vault, ARCHIVE_PATH);
		if (!file) return;
		const text = await this.app.vault.read(file);
		const preview = removeArchiveWeekSectionsOnOrAfter(text, ARCHIVE_NOTE_YEAR, chosenMonday);
		if (preview.removedHeadings.length === 0) return;

		new StartingPointArchiveTrimModal(this.app, this, preview.removedHeadings, async () => {
			await this.app.vault.process(file, (currentText) =>
				removeArchiveWeekSectionsOnOrAfter(currentText, ARCHIVE_NOTE_YEAR, chosenMonday).text
			);
			await this.refreshFenceCompleteness(ARCHIVE_PATH);
			await this.refreshAllMarkdownViews();
			new Notice(`[work-dashboard] removed ${preview.removedHeadings.length} archive section(s)`);
		}).open();
	}

	/**
	 * Existing install, chosen week on or after the current This Week.
	 * Rolls forward one week at a time via `rollWeekStep` — reused
	 * rather than re-implemented, so a fast-forward can never disagree
	 * with a normal Roll Week about how a week is archived — holding
	 * `rollInProgress` for the whole sequence rather than once per step.
	 * Zero weeks (the chosen week already *is* the current one) still
	 * confirms and still sets `startDate`/`archiveBaseYear`, just with
	 * nothing rolled.
	 */
	async runStartingPointFuture(chosenDate, chosenMonday, chosenYear, settingTab) {
		const currentMonday = parseIsoDate(this.data.thisWeek.monday);
		const weeksToRoll = Math.max(0, Math.round((chosenMonday - currentMonday) / (7 * 86400000)));

		if (weeksToRoll > 0 && !this.archiveFileReady()) {
			new Notice(`[work-dashboard] can't fast-forward: archive file not found: ${ARCHIVE_PATH}`);
			return;
		}

		new StartingPointFastForwardModal(this.app, this, weeksToRoll, chosenDate, async () => {
			if (this.rollInProgress) {
				new Notice('[work-dashboard] a roll is already in progress');
				return;
			}
			this.rollInProgress = true;
			try {
				for (let i = 0; i < weeksToRoll; i++) {
					await this.rollWeekStep();
				}
				this.data.settings.startDate = formatIsoDate(chosenDate);
				this.data.settings.archiveBaseYear = chosenYear;
				this.applySettings();
				await this.flushSave();
				await this.refreshWorkListViews();
				if (weeksToRoll > 0) await this.refreshFenceCompleteness(ARCHIVE_PATH);
				await this.refreshAllMarkdownViews();
				if (settingTab) settingTab.display();
				new Notice(
					`[work-dashboard] fast-forwarded ${weeksToRoll} week(s); starting point set to ${weekRangeLabel(
						this.data.thisWeek
					)}`
				);
			} finally {
				this.rollInProgress = false;
			}
		}).open();
	}

	/** Rebuilds the navigator: Latest / ‹ / title / ›, the 12 month chips, and the selected month's week rows with progress bars. */
	async renderArchiveNavigatorBody(container, state, rerender) {
		container.empty();
		const structure = await this.getArchiveStructure();
		if (!structure || !structure.months.length) {
			container.createDiv({ cls: 'work-dashboard-placeholder', text: '[work-dashboard] no archived weeks yet' });
			return;
		}

		const monthsWithData = structure.months; // newest first, document order
		const dataOrderedNames = monthsWithData.map((m) => m.name);
		if (!state.selectedMonth || !dataOrderedNames.includes(state.selectedMonth)) {
			state.selectedMonth = monthsWithData[0].name; // newest month with data, selected on load
		}

		const header = container.createDiv({ cls: 'work-archive-header' });

		const leftGroup = header.createDiv({ cls: 'work-archive-header-group' });
		const latestBtn = leftGroup.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Latest' });
		latestBtn.addEventListener('click', () => {
			// Latest only changes which month's weeks the navigator lists;
			// it never scrolls the note. Only clicking a specific week row
			// does that (see the week row handler below).
			state.selectedMonth = monthsWithData[0].name;
			rerender();
		});
		const closeDropdownBtn = leftGroup.createEl('button', {
			cls: 'work-btn work-btn-ghost',
			text: 'Close Dropdown',
			attr: { title: 'Fold every Week heading, leaving months, the note title, and this navigator open' },
		});
		closeDropdownBtn.addEventListener('click', () => this.closeAllArchiveDropdowns());

		const nav = header.createDiv({ cls: 'work-archive-nav' });
		const prevBtn = nav.createEl('button', { cls: 'work-btn work-btn-ghost', text: '‹' });
		nav.createDiv({ cls: 'work-archive-title', text: state.selectedMonth });
		const nextBtn = nav.createEl('button', { cls: 'work-btn work-btn-ghost', text: '›' });

		// Prev/Next step through calendar order (Jan..Dec) restricted to
		// months that actually have data, so they move chronologically
		// instead of jumping around the note's newest-first storage order.
		// Like Latest, they only change the navigator's own list and never
		// scroll the note.
		const chronological = MONTH_NAMES.filter((name) => dataOrderedNames.includes(name));
		const moveMonth = (delta) => {
			const idx = chronological.indexOf(state.selectedMonth);
			if (idx === -1) return;
			const nextIdx = Math.max(0, Math.min(chronological.length - 1, idx + delta));
			state.selectedMonth = chronological[nextIdx];
			rerender();
		};
		prevBtn.addEventListener('click', () => moveMonth(-1));
		nextBtn.addEventListener('click', () => moveMonth(1));

		const chipsRow = container.createDiv({ cls: 'work-archive-month-chips' });
		for (const name of MONTH_NAMES) {
			const hasData = dataOrderedNames.includes(name);
			const chip = chipsRow.createDiv({ cls: 'work-archive-month-chip', text: name.slice(0, 3) });
			if (!hasData) {
				chip.addClass('is-empty');
				continue;
			}
			if (name === state.selectedMonth) chip.addClass('is-selected');
			// Month chips, like Latest and the arrows, only switch which
			// month's weeks are listed below; they do not scroll the note.
			chip.addEventListener('click', () => {
				state.selectedMonth = name;
				rerender();
			});
		}

		const monthEntry = monthsWithData.find((m) => m.name === state.selectedMonth);
		const weekList = container.createDiv({ cls: 'work-archive-week-list' });
		for (const week of monthEntry ? monthEntry.weeks : []) {
			const row = weekList.createDiv({ cls: 'work-archive-week-row' });
			if (week.heading === state.selectedWeekHeading) row.addClass('is-active');

			const doneText = week.total > 0 ? ` - ${week.done}/${week.total} done` : '';
			row.createDiv({ cls: 'work-archive-week-label', text: `${week.heading}${doneText}` });

			const progress = row.createDiv({ cls: 'work-archive-week-progress' });
			const bar = progress.createDiv({ cls: 'work-archive-week-progress-bar' });
			bar.style.width = `${week.total > 0 ? Math.round((week.done / week.total) * 100) : 0}%`;

			row.addEventListener('click', () => {
				state.selectedWeekHeading = week.heading;
				this.jumpToArchiveHeading(week.heading);
				rerender();
			});
		}
	}

	/**
	 * Scrolls the archive note to a heading by its exact text, the same way clicking
	 * an internal `[[#Heading]]` link does. If the archive note is already open in a
	 * leaf, that leaf is revealed and scrolled in place rather than left to
	 * `openLinkText`'s own "current leaf" resolution: a click originating
	 * inside a rendered code-block widget (the archive navigator row, or a
	 * heatmap day cell) never focuses a leaf the way a real editor click
	 * or an `<a>` link click does, so `workspace.activeLeaf` has nothing
	 * usable for `openLinkText(..., false)` to reuse and it opens a new
	 * tab every time instead — confirmed live, not a theoretical risk. A
	 * new leaf is still opened, via the original `openLinkText` path, only
	 * when the archive note is not open anywhere yet. Only the week row click (and
	 * the heatmap's day click) uses this; Latest, the arrows, and the
	 * month chips just change which month's weeks the navigator lists.
	 */
	jumpToArchiveHeading(headingText) {
		const existingLeaf = this.app.workspace
			.getLeavesOfType('markdown')
			.find((l) => l.view && l.view.file && l.view.file.path === ARCHIVE_PATH);
		if (existingLeaf) {
			this.app.workspace.revealLeaf(existingLeaf);
			existingLeaf.openFile(existingLeaf.view.file, { eState: { subpath: '#' + headingText } });
			return;
		}
		this.app.workspace.openLinkText('#' + headingText, ARCHIVE_PATH, false);
	}

	/**
	 * Folds every `### Week ...` heading for the navigator's "Close
	 * Dropdown" button, leaving `## <Month>` and `# Todo Archive History`
	 * (and any `# <year>` rollover) expanded so months stay navigable and
	 * this navigator stays visible. Walks every markdown leaf showing the
	 * archive note — not
	 * just `find()`'s first match — because a duplicate tab of the same
	 * file is a real layout and folding the hidden one looks like the
	 * button did nothing.
	 *
	 * A click inside the `work-archive` fence never focuses the editor
	 * (same widget-click constraint `jumpToArchiveHeading` documents), so
	 * the previous `unfoldAll` + `toggleFold` on `### ` lines only ran
	 * against an unfocused cursor, often the fence itself. Reading view
	 * also has no editor folds: it needs `applyFoldInfo` on the preview.
	 */
	closeAllArchiveDropdowns() {
		const leaves = this.app.workspace
			.getLeavesOfType('markdown')
			.filter((l) => l.view && l.view.file && l.view.file.path === ARCHIVE_PATH);
		if (!leaves.length) {
			new Notice('[work-dashboard] could not fold headings: the archive note is not open');
			return;
		}
		let folded = false;
		for (const leaf of leaves) {
			if (this.foldArchiveHeadingsInView(leaf.view)) folded = true;
		}
		if (!folded) {
			new Notice('[work-dashboard] could not fold headings: the archive note is not in a foldable view');
		}
	}

	/**
	 * Folds level-3 (`### Week ...`) headings in one archive markdown
	 * view, leaving `## <Month>` expanded. Reading view uses preview
	 * `applyFoldInfo` with `archiveHeadingFoldInfo`. Editing
	 * (Live Preview and Source) focuses the leaf — a fence-widget click
	 * never does — then `toggleFold`s each foldable heading from the
	 * bottom of the note so a parent is not collapsed before its children.
	 * `foldAll` is not used: it would also collapse `# Todo Archive History`
	 * and hide this navigator. Chevron clicks cover Live Preview's heading
	 * UI when `Editor.exec` folds a different set than the chevrons.
	 */
	foldArchiveHeadingsInView(view) {
		if (!view) return false;

		if (typeof view.getMode === 'function' && view.getMode() === 'preview') {
			const text = typeof view.getViewData === 'function' ? view.getViewData() : '';
			const preview = view.previewMode;
			if (preview && typeof preview.applyFoldInfo === 'function' && text) {
				preview.applyFoldInfo(archiveHeadingFoldInfo(text));
				return true;
			}
			return clickOpenHeadingFolds(view.contentEl) > 0;
		}

		const editor = view.editor;
		if (editor && typeof editor.exec === 'function') {
			if (view.leaf && this.app && this.app.workspace) {
				this.app.workspace.revealLeaf(view.leaf);
				if (typeof this.app.workspace.setActiveLeaf === 'function') {
					this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
				}
			}
			if (typeof editor.focus === 'function') editor.focus();
			editor.exec('unfoldAll');
			const info = archiveHeadingFoldInfo(editor.getValue() || '');
			for (let i = info.folds.length - 1; i >= 0; i--) {
				editor.setCursor({ line: info.folds[i].from, ch: 0 });
				editor.exec('toggleFold');
			}
			clickOpenHeadingFolds(view.contentEl);
			return true;
		}

		return clickOpenHeadingFolds(view.contentEl) > 0;
	}

	/**
	 * Reads the dashboard note's live This Week / Next Week blocks, imports each, then
	 * re-serializes and diffs against the original text. Writes nothing.
	 * Logs a per-week summary to the console and surfaces a pass/fail Notice.
	 */
	async dryRunImport() {
		const file = resolveMarkdownFile(this.app.vault, WORK_LIST_PATH);
		if (!file) {
			new Notice(`[work-dashboard] file not found: ${WORK_LIST_PATH}`);
			return;
		}
		const text = await this.app.vault.read(file);
		const lines = text.split('\n');

		const headingIndex = (name) => lines.findIndex((l) => l.trim() === name);
		const thisWeekHeading = headingIndex('## This Week - Work List');
		const nextWeekHeading = lines.findIndex((l) => l.trim() === '### NEXT Week Todo:');
		const backlogHeading = headingIndex('## Backlog x Free Time Logistics');

		if (thisWeekHeading === -1 || nextWeekHeading === -1 || backlogHeading === -1) {
			new Notice('[work-dashboard] dry-run: could not locate This Week / Next Week / Backlog headings');
			return;
		}

		// Blocks run from just after the heading up to (not including) the
		// trailing blank line before the next heading.
		const thisWeekLines = lines.slice(thisWeekHeading + 1, nextWeekHeading - 1);
		const nextWeekLines = lines.slice(nextWeekHeading + 1, backlogHeading - 1);

		const anchor = new Date();
		const results = [];
		for (const [label, blockLines] of [
			['thisWeek', thisWeekLines],
			['nextWeek', nextWeekLines],
		]) {
			try {
				const original = blockLines.join('\n');
				const parsed = importWeekBlock(blockLines, [], anchor);
				const reserialized = serializeWeek(parsed, []);
				const match = reserialized === original;
				results.push({ label, monday: parsed.monday, note: parsed.note, match });
				// eslint-disable-next-line no-console
				console.log(`[work-dashboard] dry-run ${label}:`, { monday: parsed.monday, note: parsed.note, match });
				if (!match) {
					// eslint-disable-next-line no-console
					console.log(`[work-dashboard] dry-run ${label} original:\n${original}`);
					// eslint-disable-next-line no-console
					console.log(`[work-dashboard] dry-run ${label} reserialized:\n${reserialized}`);
				}
			} catch (err) {
				results.push({ label, error: err.message });
				// eslint-disable-next-line no-console
				console.error(`[work-dashboard] dry-run ${label} failed:`, err);
			}
		}

		const allOk = results.every((r) => r.match === true);
		new Notice(
			allOk
				? '[work-dashboard] dry-run import: byte-identical round trip for This Week and Next Week'
				: '[work-dashboard] dry-run import: MISMATCH, see console for details'
		);
	}

	/** Shared anchor date for `resolveMonday` inside both legacy-import commands: the middle of `ARCHIVE_NOTE_YEAR` (falling back to the current year if unset), since a historical archive note has no other obvious anchor to disambiguate a header's year-less Monday against. */
	legacyImportAnchorDate() {
		return new Date(Date.UTC(ARCHIVE_NOTE_YEAR || new Date().getFullYear(), 6, 1));
	}

	/**
	 * Phase 9, command 1: scans the configured archive note and reports —
	 * to the console in full, and as a one-line summary Notice — which
	 * legacy week bullets `analyzeLegacyArchive` can convert cleanly,
	 * which it can only partially make sense of (left untouched either
	 * way), and how many lines sit outside any week block entirely (free
	 * prose, images, links). Writes nothing, per the plan's "commands
	 * only" rule — there is no write path in this method at all.
	 */
	async dryRunLegacyImport() {
		if (!this.archiveFileReady()) {
			new Notice('[work-dashboard] no archive note is configured — set one in Settings → Work Dashboard');
			return;
		}
		const file = resolveMarkdownFile(this.app.vault, ARCHIVE_PATH);
		const text = await this.app.vault.read(file);
		const report = analyzeLegacyArchive(text, this.data.tags, this.legacyImportAnchorDate());

		console.log(
			`[work-dashboard] legacy import dry run: ${report.convertible.length} convertible, ${report.partial.length} partial (left untouched), ${report.outsideBlockLineCount}/${report.totalLines} line(s) outside any week block`
		);
		for (const block of report.convertible) {
			console.log(
				`[work-dashboard]   convertible lines ${block.startLine + 1}-${block.endLine}: -> ${archiveWeekHeading(block.week)}, days found: ${Object.keys(block.week.days).join(', ') || '(none)'}`
			);
		}
		for (const block of report.partial) {
			console.log(`[work-dashboard]   partial lines ${block.startLine + 1}-${block.endLine} (left untouched): ${block.reason} — "${block.preview}"`);
		}

		new Notice(
			`[work-dashboard] dry run: ${report.convertible.length} week(s) convertible, ${report.partial.length} partial (left untouched), ${report.outsideBlockLineCount} line(s) outside any week block. Writes nothing — see console for the full report.`
		);
	}

	/**
	 * Phase 9, command 2: writes a backup first, then converts only the
	 * blocks `analyzeLegacyArchive` reported as fully convertible,
	 * leaving every partial block and every line outside a block exactly
	 * where it was. The scan and the write happen inside the same
	 * `vault.process` callback, against the text `process` hands it —
	 * the same discipline Phase 1 established for Roll Week — so this
	 * can never act on a stale read of the note.
	 */
	async importLegacyArchive() {
		if (!this.archiveFileReady()) {
			new Notice('[work-dashboard] no archive note is configured — set one in Settings → Work Dashboard');
			return;
		}
		const file = resolveMarkdownFile(this.app.vault, ARCHIVE_PATH);
		await this.writeBackup('legacy-import');

		const anchorDate = this.legacyImportAnchorDate();
		let convertedCount = 0;
		let partialCount = 0;
		await this.app.vault.process(file, (currentText) => {
			const report = analyzeLegacyArchive(currentText, this.data.tags, anchorDate);
			convertedCount = report.convertible.length;
			partialCount = report.partial.length;
			if (convertedCount === 0) return currentText;
			return applyLegacyArchiveImport(currentText, report);
		});

		await this.refreshFenceCompleteness(ARCHIVE_PATH);
		await this.refreshAllMarkdownViews();
		new Notice(
			`[work-dashboard] legacy import: converted ${convertedCount} week(s); ${partialCount} partial block(s) left untouched. A backup was written first.`
		);
	}

	/**
	 * Entry point for the work-heatmap fence. Owns the view-only
	 * `{ view, cursor, mode }` closure (none of it persisted — see the
	 * heatmap section header comment) plus the render cache a grid needs
	 * regardless of live updates: `cellRefs` (this render's visible
	 * date-key -> cell element map), `dayMap` (this render's cached
	 * `bucketByDay` result), and `maxInView` (the color ramp's current
	 * denominator). The whole `widget` object is registered in
	 * `this.heatmapWidgets` so `notifyCompletionChange` can reach it, and
	 * unregistered via a `MarkdownRenderChild` tied to `ctx` so a closed
	 * pane or a Live Preview block recycle never leaves a dangling entry
	 * pointing at a detached container.
	 */
	renderHeatmapWidget(el, ctx) {
		if (!this.dashboardFileReady()) {
			this.renderSettingsPrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.fenceIsOnRoleNote(ctx, WORK_LIST_PATH)) {
			this.renderWrongNotePrompt(el, 'dashboard', WORK_LIST_PATH);
			return;
		}
		if (!this.data.settings.startDate) {
			this.renderStartingPointPrompt(el);
			return;
		}
		const container = el.createDiv({ cls: 'work-dashboard work-heatmap-widget' });
		// Phase 8: one reusable tooltip element per widget, a sibling of
		// `container` rather than a child of it, since `renderHeatmapBody`
		// calls `container.empty()` on every render/navigation and the
		// tooltip must survive that.
		// Appended to the document body, not to `el`, because Obsidian's
		// Live Preview and Reading view wrap note content in scrollable
		// ancestors that carry a CSS `transform` (used for virtualization),
		// which makes `position: fixed` track that ancestor's scroll
		// instead of the real viewport — the farther the note is scrolled,
		// the bigger the drift between the tooltip and the hovered cell.
		// `ownerDocument` (not the bare global `document`) so this still
		// works correctly if the block is open in a popout window.
		const tooltipEl = el.ownerDocument.body.createDiv({ cls: 'work-heatmap-tooltip' });
		tooltipEl.style.display = 'none';
		const widget = {
			state: { view: 'year', cursor: new Date(), mode: 'grid' },
			container,
			tooltipEl,
			cellRefs: new Map(),
			dayMap: null,
			maxInView: 0,
			// Phase 9/10 extension point: `renderHeatmapBody` resets this to
			// a fresh array on every full render, and each sub-renderer
			// (grid, stats, graph) pushes its own refresh function onto it.
			// `widget.refresh` itself never changes — it just fans a
			// dispatch out to whatever is currently registered — so this
			// is the one place later phases hook in without reopening
			// Phase 5's dispatcher.
			refreshers: [],
		};
		widget.rerender = () => this.renderHeatmapBody(widget);
		widget.refresh = (changedDateKeys) => {
			for (const fn of widget.refreshers) fn(changedDateKeys);
		};

		this.heatmapWidgets.add(widget);
		const child = new MarkdownRenderChild(container);
		child.onunload = () => {
			this.heatmapWidgets.delete(widget);
			tooltipEl.remove();
		};
		ctx.addChild(child);

		widget.rerender();
	}

	/**
	 * Rebuilds one heatmap widget from scratch: header (Current Heatmap /
	 * ‹ / title / › / View Option / Tag Menu / Switch Graph), a fresh
	 * `bucketByDay` pass scoped to the active tag filter, and the grid for
	 * the active view. Called on every navigation and on the Phase 5
	 * rebuild path (a toggle that sets a new in-view maximum); a plain
	 * single-cell restyle never calls this.
	 */
	renderHeatmapBody(widget) {
		const { container, state } = widget;
		container.empty();
		widget.cellRefs = new Map();
		this.hideHeatmapTooltip(widget); // the old cells are about to be destroyed

		const scheme = (this.data.heatmap && this.data.heatmap.colorScheme) || 'lime';
		container.toggleClass('work-heatmap-scheme-ice', scheme === 'ice');
		container.toggleClass('work-heatmap-scheme-lime', scheme !== 'ice');

		const header = container.createDiv({ cls: 'work-heatmap-header' });

		const currentBtn = header.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Current Heatmap' });
		currentBtn.addEventListener('click', () => {
			state.cursor = new Date();
			widget.rerender();
		});

		const nav = header.createDiv({ cls: 'work-heatmap-nav' });
		const prevBtn = nav.createEl('button', { cls: 'work-btn work-btn-ghost', text: '‹' });
		const titleEl = nav.createDiv({
			cls: 'work-heatmap-title',
			text: heatmapTitleFor(state.view, state.cursor),
			attr: { title: 'Click to jump to a specific period' },
		});
		titleEl.addEventListener('click', () => {
			new HeatmapPeriodPickerModal(this.app, this, state.view, state.cursor, (date) => {
				state.cursor = date;
				widget.rerender();
			}).open();
		});
		const nextBtn = nav.createEl('button', { cls: 'work-btn work-btn-ghost', text: '›' });
		prevBtn.addEventListener('click', () => {
			state.cursor = stepHeatmapCursor(state.view, state.cursor, -1);
			widget.rerender();
		});
		nextBtn.addEventListener('click', () => {
			state.cursor = stepHeatmapCursor(state.view, state.cursor, 1);
			widget.rerender();
		});

		const viewSelect = nav.createEl('select', { cls: 'work-tm-select work-heatmap-view-select' });
		for (const view of ['week', 'month', 'year']) {
			viewSelect.createEl('option', { value: view, text: view[0].toUpperCase() + view.slice(1) });
		}
		viewSelect.value = state.view;
		viewSelect.addEventListener('change', () => {
			const newView = viewSelect.value;
			const fromLevel = HEATMAP_VIEW_LEVEL[state.view];
			const toLevel = HEATMAP_VIEW_LEVEL[newView];
			if (toLevel < fromLevel) {
				state.cursor = narrowHeatmapCursor(state.view, state.cursor);
			}
			// Widening (toLevel > fromLevel) moves to the period containing
			// the cursor by definition, so the cursor itself is left alone.
			state.view = newView;
			widget.rerender();
		});

		const headerRight = header.createDiv({ cls: 'work-heatmap-header-right' });
		const tagMenuBtn = headerRight.createEl('button', { cls: 'work-btn work-btn-ghost', text: 'Tag Menu' });
		tagMenuBtn.addEventListener('click', () => {
			new HeatmapTagMenuModal(this.app, this, () => widget.rerender()).open();
		});
		const switchGraphBtn = headerRight.createEl('button', { cls: 'work-btn work-btn-ghost', text: '' });
		switchGraphBtn.setText(state.mode === 'grid' ? 'Switch to Graph' : 'Switch to Grid');
		switchGraphBtn.addEventListener('click', () => {
			state.mode = state.mode === 'grid' ? 'graph' : 'grid';
			widget.rerender();
		});

		const tagSet = this.heatmapTagSet();
		widget.dayMap = bucketByDay(this.data.completions, tagSet, null);
		const range = heatmapViewRange(state.view, state.cursor);
		widget.maxInView = maxCountInRange(widget.dayMap, range.start, range.end);

		// Reset the Phase 5 extension point: each sub-renderer below pushes
		// its own refresh function on top of this fresh array. The grid's
		// is registered unconditionally (it self-guards on `state.mode`
		// inside `refreshHeatmapWidget`, same convention the Phase 10 graph
		// refresher follows for its own mode check).
		widget.refreshers = [(changedDateKeys) => this.refreshHeatmapWidget(widget, changedDateKeys)];

		const body = container.createDiv({ cls: 'work-heatmap-body' });
		if (state.mode === 'graph') {
			this.renderHeatmapGraph(widget, body);
		} else if (state.view === 'year') {
			this.renderHeatmapYearGrid(widget, body);
			this.attachHeatmapInteractions(widget, body);
		} else if (state.view === 'month') {
			this.renderHeatmapMonthGrid(widget, body);
			this.attachHeatmapInteractions(widget, body);
		} else {
			this.renderHeatmapWeekGrid(widget, body);
			this.attachHeatmapInteractions(widget, body);
		}

		this.renderHeatmapStats(widget, container);
	}

	/**
	 * Renders the year view: 53 Sunday-start columns x 7 rows, month labels
	 * across the top (one per column where the grid crosses into a new
	 * month), Sun/Tue/Thu row labels on the left, cells colored from
	 * `widget.dayMap` via `heatmapLevel`. Every in-range cell is recorded
	 * in `widget.cellRefs` keyed by its local date so Phase 5 can restyle
	 * it directly without walking the DOM.
	 */
	renderHeatmapYearGrid(widget, container) {
		const year = widget.state.cursor.getFullYear();
		const matrix = getYearMatrix(year);
		const todayKey = isoDateLocal(new Date());

		const wrap = container.createDiv({ cls: 'work-heatmap-year-wrap' });

		const monthsRow = wrap.createDiv({ cls: 'work-heatmap-year-months' });
		monthsRow.createDiv({ cls: 'work-heatmap-year-corner' });
		let lastMonth = -1;
		for (const week of matrix) {
			const label = monthsRow.createDiv({ cls: 'work-heatmap-year-month-label' });
			const first = week.find((cell) => cell.inRange);
			if (first && first.date.getMonth() !== lastMonth) {
				label.setText(MONTH_NAMES[first.date.getMonth()].slice(0, 3));
				lastMonth = first.date.getMonth();
			}
		}

		const body = wrap.createDiv({ cls: 'work-heatmap-year-body' });
		const weekdayCol = body.createDiv({ cls: 'work-heatmap-year-weekday-labels' });
		for (let row = 0; row < 7; row++) {
			const lbl = weekdayCol.createDiv({ cls: 'work-heatmap-year-weekday-label' });
			if (row === 0 || row === 2 || row === 4) lbl.setText(WEEKDAY_SHORT_LABELS[row]);
		}

		const grid = body.createDiv({ cls: 'work-heatmap-year-grid' });
		for (const week of matrix) {
			for (const { date, inRange } of week) {
				const cell = grid.createDiv({ cls: 'work-heatmap-cell work-heatmap-year-cell' });
				if (!inRange) {
					cell.addClass('is-out-of-range');
					continue;
				}
				const dateKey = isoDateLocal(date);
				const level = heatmapLevel(dayTotalFromMap(widget.dayMap, dateKey), widget.maxInView);
				cell.addClass(`hm-level-${level}`);
				if (dateKey === todayKey) cell.addClass('is-today');
				cell.dataset.heatmapDate = dateKey;
				widget.cellRefs.set(dateKey, cell);
			}
		}
	}

	/**
	 * Renders the month view: a fixed 42-cell Sunday-start grid from the
	 * shared `getMonthMatrix` (the same one the calendar widget uses), with
	 * a date number per cell, colored the same way as the year grid. Days
	 * outside the active month are dimmed (`is-other-month`, matching the
	 * calendar widget's own convention) but still counted and colorable,
	 * since they are real days that may carry real completions.
	 */
	renderHeatmapMonthGrid(widget, container) {
		const { cursor } = widget.state;
		const matrix = getMonthMatrix(cursor.getFullYear(), cursor.getMonth());
		const todayKey = isoDateLocal(new Date());

		const weekdayRow = container.createDiv({ cls: 'work-heatmap-month-weekdays' });
		for (const label of WEEKDAY_SHORT_LABELS) {
			weekdayRow.createDiv({ cls: 'work-heatmap-month-weekday', text: label });
		}

		const grid = container.createDiv({ cls: 'work-heatmap-month-grid' });
		for (const date of matrix) {
			const cell = grid.createDiv({ cls: 'work-heatmap-cell work-heatmap-month-cell' });
			if (date.getMonth() !== cursor.getMonth()) cell.addClass('is-other-month');
			cell.createDiv({ cls: 'work-heatmap-month-cell-date', text: String(date.getDate()) });

			const dateKey = isoDateLocal(date);
			const level = heatmapLevel(dayTotalFromMap(widget.dayMap, dateKey), widget.maxInView);
			cell.addClass(`hm-level-${level}`);
			if (dateKey === todayKey) cell.addClass('is-today');
			cell.dataset.heatmapDate = dateKey;
			widget.cellRefs.set(dateKey, cell);
		}
	}

	/** Renders the week view: 7 large Sunday-start cells in one row, each showing its weekday name and "MM.DD" date, colored the same way as the other two grids. */
	renderHeatmapWeekGrid(widget, container) {
		const start = startOfWeekLocal(widget.state.cursor);
		const todayKey = isoDateLocal(new Date());

		const grid = container.createDiv({ cls: 'work-heatmap-week-grid' });
		for (let i = 0; i < 7; i++) {
			const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
			const dateKey = isoDateLocal(date);

			const cell = grid.createDiv({ cls: 'work-heatmap-cell work-heatmap-week-cell' });
			cell.createDiv({ cls: 'work-heatmap-week-cell-weekday', text: WEEKDAY_SHORT_LABELS[i] });
			cell.createDiv({ cls: 'work-heatmap-week-cell-date', text: formatMonthDayLocal(date) });

			const level = heatmapLevel(dayTotalFromMap(widget.dayMap, dateKey), widget.maxInView);
			cell.addClass(`hm-level-${level}`);
			if (dateKey === todayKey) cell.addClass('is-today');
			cell.dataset.heatmapDate = dateKey;
			widget.cellRefs.set(dateKey, cell);
		}
	}

	/**
	 * Phase 10 Switch Graph body: a hand-rolled inline SVG line chart, one
	 * polyline per enabled tag, X always hour-of-day 0-23 EST, Y average
	 * completions per day over the active view's range. Drawn for every
	 * currently-enabled tag unconditionally (a tag with nothing in range
	 * still gets a flat baseline polyline) rather than only tags with data,
	 * which is what makes `refreshHeatmapGraph` a pure in-place points
	 * rewrite: the set of lines never changes on a toggle, only their
	 * values, so there is never a line to add or remove outside of a full
	 * `widget.rerender()` (view/cursor/tag-filter change).
	 */
	renderHeatmapGraph(widget, container) {
		const { view, cursor } = widget.state;
		const range = heatmapViewRange(view, cursor);
		const epochRange = heatmapGraphEpochRange(range);
		const dayCount = heatmapGraphDayCount(range);
		const tagSet = this.heatmapTagSet();
		const enabledTags = [...(this.data.tags || []), ...(this.data.retiredTags || [])].filter((tag) =>
			heatmapTagEnabled(this.data.heatmap, tag.id)
		);

		const hourMap = bucketByHour(this.data.completions, tagSet, epochRange);
		const series = enabledTags.map((tag) => {
			const perHour = hourMap.get(tag.id) || new Map();
			const values = [];
			for (let h = 0; h < 24; h++) values.push((perHour.get(h) || 0) / dayCount);
			return { tag, values };
		});

		widget.graphEpochRange = epochRange;
		widget.graphDayCount = dayCount;
		widget.graphSeries = series;
		widget.graphPolylines = new Map();

		const hasData = series.some((s) => s.values.some((v) => v > 0));
		if (!hasData) {
			container.createDiv({ cls: 'work-heatmap-graph-empty', text: 'No tagged completions in this view.' });
			widget.refreshers.push((changedDateKeys) => this.refreshHeatmapGraph(widget, changedDateKeys));
			return;
		}

		const rawMax = Math.max(0, ...series.flatMap((s) => s.values));
		widget.graphYMax = heatmapGraphYMax(rawMax);

		const wrap = container.createDiv({ cls: 'work-heatmap-graph-wrap' });
		const svg = wrap.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', `0 0 ${HEATMAP_GRAPH_VB_W} ${HEATMAP_GRAPH_VB_H}`);
		svg.setAttribute('class', 'work-heatmap-graph-svg');
		wrap.appendChild(svg);

		const svgEl = (tag, attrs) => {
			const node = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag);
			for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
			return node;
		};

		const plotBottom = HEATMAP_GRAPH_PAD.top + heatmapGraphPlotHeight();
		// axes
		svg.appendChild(
			svgEl('line', {
				x1: HEATMAP_GRAPH_PAD.left,
				y1: HEATMAP_GRAPH_PAD.top,
				x2: HEATMAP_GRAPH_PAD.left,
				y2: plotBottom,
				class: 'work-heatmap-graph-axis',
			})
		);
		svg.appendChild(
			svgEl('line', {
				x1: HEATMAP_GRAPH_PAD.left,
				y1: plotBottom,
				x2: HEATMAP_GRAPH_PAD.left + heatmapGraphPlotWidth(),
				y2: plotBottom,
				class: 'work-heatmap-graph-axis',
			})
		);
		// x ticks: 00/06/12/18/23
		for (const hour of HEATMAP_GRAPH_TICK_HOURS) {
			const x = heatmapGraphX(hour);
			svg.appendChild(svgEl('line', { x1: x, y1: plotBottom, x2: x, y2: plotBottom + 4, class: 'work-heatmap-graph-axis' }));
			const label = svgEl('text', { x, y: plotBottom + 16, class: 'work-heatmap-graph-tick-label', 'text-anchor': 'middle' });
			label.textContent = pad2(hour);
			svg.appendChild(label);
		}
		// y ticks: 0 and the rounded upper bound
		for (const value of [0, widget.graphYMax]) {
			const y = heatmapGraphY(value, widget.graphYMax);
			svg.appendChild(
				svgEl('line', {
					x1: HEATMAP_GRAPH_PAD.left,
					y1: y,
					x2: HEATMAP_GRAPH_PAD.left + heatmapGraphPlotWidth(),
					y2: y,
					class: 'work-heatmap-graph-gridline',
				})
			);
			const label = svgEl('text', {
				x: HEATMAP_GRAPH_PAD.left - 6,
				y: y + 3,
				class: 'work-heatmap-graph-tick-label',
				'text-anchor': 'end',
			});
			label.textContent = value.toFixed(1);
			svg.appendChild(label);
		}

		// axis titles
		const xTitle = svgEl('text', {
			x: HEATMAP_GRAPH_PAD.left + heatmapGraphPlotWidth() / 2,
			y: HEATMAP_GRAPH_VB_H - 4,
			class: 'work-heatmap-graph-axis-title',
			'text-anchor': 'middle',
		});
		xTitle.textContent = 'Hour of Day (EST)';
		svg.appendChild(xTitle);

		const yTitleCenter = HEATMAP_GRAPH_PAD.top + heatmapGraphPlotHeight() / 2;
		const yTitle = svgEl('text', {
			x: 12,
			y: yTitleCenter,
			class: 'work-heatmap-graph-axis-title',
			'text-anchor': 'middle',
			transform: `rotate(-90 12 ${yTitleCenter})`,
		});
		yTitle.textContent = 'Avg. Completions per Day';
		svg.appendChild(yTitle);

		for (const s of series) {
			const line = svgEl('polyline', {
				points: heatmapGraphPointsAttr(s.values, widget.graphYMax),
				class: 'work-heatmap-graph-line',
			});
			line.style.stroke = s.tag.color;
			svg.appendChild(line);
			widget.graphPolylines.set(s.tag.id, line);
		}

		// Hover guide line and per-series dots, hidden until the first
		// mousemove: one reusable element each, moved and shown/hidden on
		// hover rather than created per hour, matching the grid's "no
		// per-cell DOM churn" convention.
		const guideLine = svgEl('line', {
			x1: HEATMAP_GRAPH_PAD.left,
			y1: HEATMAP_GRAPH_PAD.top,
			x2: HEATMAP_GRAPH_PAD.left,
			y2: plotBottom,
			class: 'work-heatmap-graph-guideline',
		});
		guideLine.style.display = 'none';
		svg.appendChild(guideLine);
		widget.graphGuideLine = guideLine;

		widget.graphDots = new Map();
		for (const s of series) {
			const dot = svgEl('circle', { r: 3, class: 'work-heatmap-graph-dot' });
			dot.style.fill = s.tag.color;
			dot.style.display = 'none';
			svg.appendChild(dot);
			widget.graphDots.set(s.tag.id, dot);
		}
		widget.graphSvg = svg;
		this.attachHeatmapGraphHover(widget, svg);

		const legend = wrap.createDiv({ cls: 'work-heatmap-graph-legend' });
		for (const s of series) {
			const entry = legend.createDiv({ cls: 'work-heatmap-graph-legend-entry' });
			const swatch = entry.createDiv({ cls: 'work-tm-tag-swatch' });
			swatch.style.backgroundColor = s.tag.color;
			entry.createSpan({ text: s.tag.name });
		}

		widget.refreshers.push((changedDateKeys) => this.refreshHeatmapGraph(widget, changedDateKeys));
	}

	/**
	 * Wires hover on the graph's own `svg` (not a delegated ancestor,
	 * since the grid's delegation pattern was about avoiding per-cell
	 * listeners — there is exactly one `svg` per graph render, so binding
	 * directly to it is already the minimal-listener form). `mousemove`
	 * resolves the cursor's x position to the nearest whole hour (0-23)
	 * and calls `showHeatmapGraphHover`; `mouseleave` (not `mouseout`,
	 * since it does not bubble and fires exactly once when the pointer
	 * truly leaves the chart, including through a child shape) hides it.
	 */
	attachHeatmapGraphHover(widget, svg) {
		const plotLeft = HEATMAP_GRAPH_PAD.left;
		const plotWidth = heatmapGraphPlotWidth();
		svg.addEventListener('mousemove', (e) => {
			const rect = svg.getBoundingClientRect();
			if (!rect.width) return;
			// `svg` scales uniformly via `viewBox` + CSS `width: 100%; height:
			// auto`, so one scale factor converts a client-pixel x into the
			// viewBox's own coordinate space.
			const scaleX = HEATMAP_GRAPH_VB_W / rect.width;
			const xInViewBox = (e.clientX - rect.left) * scaleX;
			const frac = (xInViewBox - plotLeft) / plotWidth;
			if (frac < -0.05 || frac > 1.05) {
				this.hideHeatmapGraphHover(widget);
				return;
			}
			const hour = Math.max(0, Math.min(23, Math.round(frac * 23)));
			this.showHeatmapGraphHover(widget, hour, e.clientX, e.clientY);
		});
		svg.addEventListener('mouseleave', () => this.hideHeatmapGraphHover(widget));
	}

	/**
	 * Moves the guide line and every series' dot to `hour`, fills the
	 * widget's one reusable tooltip (shared with the grid's Phase 8
	 * tooltip — the two modes are never both visible at once) with that
	 * hour's per-tag averages plus a total, and positions it near the
	 * cursor. This is the "gain insight from hovering" entry point: every
	 * enabled tag's row is shown, even a flat 0.00, so the tooltip's shape
	 * stays stable as the cursor sweeps across hours.
	 */
	showHeatmapGraphHover(widget, hour, clientX, clientY) {
		const x = heatmapGraphX(hour);
		widget.graphGuideLine.setAttribute('x1', x);
		widget.graphGuideLine.setAttribute('x2', x);
		widget.graphGuideLine.style.display = 'block';

		let total = 0;
		for (const s of widget.graphSeries) {
			const dot = widget.graphDots.get(s.tag.id);
			const value = s.values[hour];
			total += value;
			if (!dot) continue;
			dot.setAttribute('cx', x);
			dot.setAttribute('cy', heatmapGraphY(value, widget.graphYMax));
			dot.style.display = 'block';
		}

		const tooltip = widget.tooltipEl;
		tooltip.empty();
		tooltip.createDiv({ cls: 'work-heatmap-tooltip-date', text: `${formatHeatmapHourLabel(hour)} EST` });

		const totalRow = tooltip.createDiv({ cls: 'work-heatmap-tooltip-row work-heatmap-tooltip-total' });
		totalRow.createSpan({ text: 'Total' });
		totalRow.createSpan({ text: total.toFixed(2) });

		for (const s of widget.graphSeries) {
			const row = tooltip.createDiv({ cls: 'work-heatmap-tooltip-row' });
			const swatch = row.createDiv({ cls: 'work-tm-tag-swatch' });
			swatch.style.backgroundColor = s.tag.color;
			row.createSpan({ cls: 'work-heatmap-tooltip-tag-name', text: s.tag.name });
			row.createSpan({ text: s.values[hour].toFixed(2) });
		}

		this.positionHeatmapTooltipAtPoint(tooltip, clientX, clientY);
	}

	/** Hides the guide line, every series' dot, and the shared tooltip — the graph-mode counterpart to `hideHeatmapTooltip`. */
	hideHeatmapGraphHover(widget) {
		if (widget.graphGuideLine) widget.graphGuideLine.style.display = 'none';
		if (widget.graphDots) for (const dot of widget.graphDots.values()) dot.style.display = 'none';
		this.hideHeatmapTooltip(widget);
	}

	/**
	 * Point-anchored counterpart to `positionHeatmapTooltip` (which anchors
	 * to a grid cell's rect): places the tooltip just to the right of
	 * `(clientX, clientY)`, flipping to the left and clamping within the
	 * viewport near any edge, the same edge-aware approach Phase 8 already
	 * established for the grid's cell-anchored tooltip.
	 */
	positionHeatmapTooltipAtPoint(tooltip, clientX, clientY) {
		const margin = 10;
		const offset = 14;
		tooltip.style.visibility = 'hidden';
		tooltip.style.display = 'block';
		tooltip.style.left = '0px';
		tooltip.style.top = '0px';

		const tipRect = tooltip.getBoundingClientRect();
		const viewportW = tooltip.ownerDocument.defaultView.innerWidth;
		const viewportH = tooltip.ownerDocument.defaultView.innerHeight;

		let left = clientX + offset;
		if (left + tipRect.width > viewportW - margin) {
			left = clientX - offset - tipRect.width;
		}
		left = Math.max(margin, Math.min(left, viewportW - tipRect.width - margin));

		let top = clientY - tipRect.height / 2;
		top = Math.max(margin, Math.min(top, viewportH - tipRect.height - margin));

		tooltip.style.left = `${left}px`;
		tooltip.style.top = `${top}px`;
		tooltip.style.visibility = 'visible';
	}

	/**
	 * Phase 5 live-update entry point for the graph: self-guards on mode
	 * and on whether any changed date key actually falls inside the
	 * graph's current epoch range, then recomputes every series from the
	 * master log (cheap — bounded by the same `bucketByHour` pass the
	 * initial render already pays for) and rewrites each polyline's
	 * `points` attribute in place. The Y bound is only rescaled, via a
	 * full `widget.rerender()`, when the new data would exceed it — the
	 * same "rare new-record falls back to a full rebuild" pattern
	 * `refreshHeatmapWidget` already uses for the grid.
	 */
	refreshHeatmapGraph(widget, changedDateKeys) {
		if (widget.state.mode !== 'graph' || !widget.graphEpochRange) return;
		const inView = [...changedDateKeys].some((dateKey) => {
			const ts = parseLocalDateKey(dateKey).getTime();
			return ts >= widget.graphEpochRange.start && ts <= widget.graphEpochRange.end;
		});
		if (!inView) return;

		const tagSet = this.heatmapTagSet();
		const hourMap = bucketByHour(this.data.completions, tagSet, widget.graphEpochRange);
		let newRawMax = 0;
		for (const s of widget.graphSeries) {
			const perHour = hourMap.get(s.tag.id) || new Map();
			s.values = [];
			for (let h = 0; h < 24; h++) {
				const v = (perHour.get(h) || 0) / widget.graphDayCount;
				s.values.push(v);
				if (v > newRawMax) newRawMax = v;
			}
		}

		const hadData = widget.graphPolylines && widget.graphPolylines.size > 0;
		const hasData = widget.graphSeries.some((s) => s.values.some((v) => v > 0));
		if (hasData !== hadData || heatmapGraphYMax(newRawMax) > widget.graphYMax) {
			widget.rerender();
			return;
		}

		for (const s of widget.graphSeries) {
			const line = widget.graphPolylines.get(s.tag.id);
			if (line) line.setAttribute('points', heatmapGraphPointsAttr(s.values, widget.graphYMax));
		}
	}

	/**
	 * Stats line under the grid/graph: daily average, days active, longest
	 * streak, current streak, for the active view and tag filter. Numbers
	 * come straight from `computeHeatmapStats` against `widget.dayMap`
	 * (already bucketed for this render, unranged) — no separate pass over
	 * `data.completions`. Registers its own refresh with the Phase 5
	 * dispatcher: a toggle recomputes all four numbers from the widget's
	 * already-updated `dayMap`, which is cheap enough (at most one
	 * view's-worth of day lookups) to do unconditionally rather than try
	 * to diff which number actually changed.
	 */
	renderHeatmapStats(widget, container) {
		const stats = container.createDiv({ cls: 'work-heatmap-stats' });
		const fields = [
			{ key: 'dailyAverage', label: 'Daily Average' },
			{ key: 'daysActive', label: 'Days Active' },
			{ key: 'longestStreak', label: 'Longest Streak' },
			{ key: 'currentStreak', label: 'Current Streak' },
		];
		const valueEls = {};
		for (const { key, label } of fields) {
			const item = stats.createDiv({ cls: 'work-heatmap-stat' });
			valueEls[key] = item.createDiv({ cls: 'work-heatmap-stat-value' });
			item.createDiv({ cls: 'work-heatmap-stat-label', text: label });
		}

		const apply = () => {
			const s = computeHeatmapStats(widget.dayMap, widget.state.view, widget.state.cursor);
			valueEls.dailyAverage.setText(s.dailyAverage.toFixed(1));
			valueEls.daysActive.setText(String(s.daysActive));
			valueEls.longestStreak.setText(`${s.longestStreak}d`);
			valueEls.currentStreak.setText(`${s.currentStreak}d`);
		};
		apply();
		widget.refreshers.push(() => apply());
	}

	/**
	 * Phase 5 live-update entry point, called by `notifyCompletionChange`
	 * with the set of EST date keys a just-processed toggle affected.
	 * Dates outside the widget's current view are ignored outright. For
	 * dates in view, each one's entry in the widget's own cached `dayMap`
	 * is recomputed directly from the master log (`dayTotalsFor`, not a
	 * full `bucketByDay` re-bucket) and, if no changed day exceeds the
	 * view's current maximum, the affected cells are restyled in place.
	 * A new maximum shifts every other cell's level too, so that rare case
	 * falls back to a full `rerender()` instead of trying to patch around
	 * it — bounded by the same work the initial render already does.
	 *
	 * Extension point: Phase 9's stats line and Phase 10's graph register
	 * their own refresh in their own phase; this method only ever touches
	 * the grid cells, so neither later phase has to reopen it.
	 */
	refreshHeatmapWidget(widget, changedDateKeys) {
		if (!widget.dayMap || widget.state.mode !== 'grid') return;

		const range = heatmapViewRange(widget.state.view, widget.state.cursor);
		const tagSet = this.heatmapTagSet();

		const inViewKeys = [];
		for (const dateKey of changedDateKeys) {
			const date = parseLocalDateKey(dateKey);
			if (date < range.start || date > range.end) continue;
			widget.dayMap.set(dateKey, dayTotalsFor(this.data.completions, tagSet, dateKey));
			inViewKeys.push(dateKey);
		}
		if (!inViewKeys.length) return;

		let newMax = widget.maxInView;
		for (const dateKey of inViewKeys) {
			const total = dayTotalFromMap(widget.dayMap, dateKey);
			if (total > newMax) newMax = total;
		}

		if (newMax > widget.maxInView) {
			widget.rerender();
			return;
		}

		for (const dateKey of inViewKeys) {
			const cell = widget.cellRefs.get(dateKey);
			if (!cell) continue;
			for (let level = 0; level <= 5; level++) cell.removeClass(`hm-level-${level}`);
			cell.addClass(`hm-level-${heatmapLevel(dayTotalFromMap(widget.dayMap, dateKey), widget.maxInView)}`);
		}
	}

	/**
	 * Phase 8: wires hover-tooltip and click-through for one render of a
	 * heatmap grid, delegated on `body` rather than bound per cell, so a
	 * rebuild never has to attach or detach dozens/hundreds of listeners.
	 * `mouseover`/`mouseout` (not `mouseenter`/`mouseleave`) are used
	 * specifically because they bubble, which delegation requires.
	 */
	attachHeatmapInteractions(widget, body) {
		body.addEventListener('mouseover', (e) => {
			const cell = e.target.closest('.work-heatmap-cell');
			if (!cell || !cell.dataset.heatmapDate) {
				this.hideHeatmapTooltip(widget);
				return;
			}
			this.showHeatmapTooltip(widget, cell, cell.dataset.heatmapDate);
		});
		body.addEventListener('mouseout', (e) => {
			const related = e.relatedTarget;
			if (related && body.contains(related)) return;
			this.hideHeatmapTooltip(widget);
		});
		body.addEventListener('click', (e) => {
			const cell = e.target.closest('.work-heatmap-cell');
			if (!cell || !cell.dataset.heatmapDate) return;
			this.handleHeatmapDayClick(cell.dataset.heatmapDate);
		});
	}

	/** Fills the widget's one reusable tooltip element with a Total Tasks row plus one row per contributing tag (swatch, name, count) and positions it to the right of `cell`, flipping to the left and clamping within the viewport near any edge. Untagged work never appears, since `widget.dayMap` only ever holds tagged completions. */
	showHeatmapTooltip(widget, cell, dateKey) {
		const tooltip = widget.tooltipEl;
		tooltip.empty();

		const perTag = widget.dayMap.get(dateKey) || new Map();
		let total = 0;
		for (const count of perTag.values()) total += count;

		tooltip.createDiv({ cls: 'work-heatmap-tooltip-date', text: formatDisplayDate(dateKey) });

		const totalRow = tooltip.createDiv({ cls: 'work-heatmap-tooltip-row work-heatmap-tooltip-total' });
		totalRow.createSpan({ text: 'Total Tasks' });
		totalRow.createSpan({ text: String(total) });

		for (const [tagId, count] of perTag.entries()) {
			const tag = this.resolveTag(tagId);
			const row = tooltip.createDiv({ cls: 'work-heatmap-tooltip-row' });
			const swatch = row.createDiv({ cls: 'work-tm-tag-swatch' });
			swatch.style.backgroundColor = tag ? tag.color : 'var(--background-modifier-border)';
			row.createSpan({ cls: 'work-heatmap-tooltip-tag-name', text: tag ? tag.name : 'Unknown tag' });
			row.createSpan({ text: String(count) });
		}

		this.positionHeatmapTooltip(tooltip, cell);
	}

	/**
	 * Places `tooltip` to the right of `cell`, vertically centered on it —
	 * scaling to however tall the tag list made it, since it is measured
	 * after being filled, not assumed to be a fixed size. Flips to the
	 * cell's left side if the right side would run past the viewport edge,
	 * and clamps top/left so a day near the end of a month or week row
	 * never gets cropped at the top, bottom, left, or right of the screen.
	 */
	positionHeatmapTooltip(tooltip, cell) {
		const margin = 10;
		// Measured off-screen first: visibility (not display) hidden keeps
		// it laid out so `getBoundingClientRect` reports its real size,
		// including however many tag rows this day added.
		tooltip.style.visibility = 'hidden';
		tooltip.style.display = 'block';
		tooltip.style.left = '0px';
		tooltip.style.top = '0px';

		const cellRect = cell.getBoundingClientRect();
		const tipRect = tooltip.getBoundingClientRect();
		const viewportW = tooltip.ownerDocument.defaultView.innerWidth;
		const viewportH = tooltip.ownerDocument.defaultView.innerHeight;

		let left = cellRect.right + margin;
		if (left + tipRect.width > viewportW - margin) {
			// Flip to the cell's left side instead of running off the right edge.
			left = cellRect.left - margin - tipRect.width;
		}
		left = Math.max(margin, Math.min(left, viewportW - tipRect.width - margin));

		let top = cellRect.top + cellRect.height / 2 - tipRect.height / 2;
		top = Math.max(margin, Math.min(top, viewportH - tipRect.height - margin));

		tooltip.style.left = `${left}px`;
		tooltip.style.top = `${top}px`;
		tooltip.style.visibility = 'visible';
	}

	hideHeatmapTooltip(widget) {
		if (widget.tooltipEl) widget.tooltipEl.style.display = 'none';
	}

	/** Whether `dateKey` falls in This Week or Next Week — i.e. it has no archive heading yet, so a click should show a Notice instead of navigating. */
	heatmapIsLiveWeekDate(dateKey) {
		return (
			liveWeekDateKeys(this.data.thisWeek).includes(dateKey) ||
			liveWeekDateKeys(this.data.nextWeek).includes(dateKey)
		);
	}

	/**
	 * Click-through for a heatmap day cell: resolves `dateKey` to its
	 * containing `### Week N - MM.DD - MM.DD` archive heading and jumps
	 * there, the same `openLinkText` path the archive navigator uses. A day
	 * still in This Week or Next Week has no heading yet, so it shows a
	 * Notice instead of navigating.
	 */
	async handleHeatmapDayClick(dateKey) {
		if (this.heatmapIsLiveWeekDate(dateKey)) {
			new Notice('[work-dashboard] this week is not archived yet');
			return;
		}
		if (!this.archiveFileReady()) {
			new Notice('[work-dashboard] no archive note is configured — set one in Settings → Work Dashboard');
			return;
		}
		const structure = await this.getArchiveStructure();
		const heading = findArchiveWeekHeading(structure, dateKey);
		if (!heading) {
			new Notice('[work-dashboard] no archived week found for this day');
			return;
		}
		this.jumpToArchiveHeading(heading);
	}
};
