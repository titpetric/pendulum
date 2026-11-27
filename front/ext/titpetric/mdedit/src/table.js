// The table grid: a markdown table edited as cells, written straight back
// into the textarea.
//
// The markdown stays the source of truth. Every keystroke in a cell rewrites
// the table in the document underneath, so closing the grid needs no save
// and leaving the page mid-edit loses nothing. With JavaScript off, or with
// the grid never opened, the same table is pipes and dashes the writer types
// by hand.
//
// A cell holds markdown, so the grid carries the inline tools over it: bold,
// italic, strikethrough, link and code run against whichever cell has the
// caret. The cell itself is a CellView: the editor's own view drawing the
// markdown, with the caret in the drawing and Source's moves over it.

import { CellView } from "./cell.js";
import { TOOLBAR_INLINE, defaultTools } from "./tools.js";
import { roving, tool } from "./util.js";

const ALIGNMENTS = ["left", "center", "right"];

// The alignment row: the one row of a markdown table that is scaffolding.
//
// A dash is what makes it one. Without that, a row of empty cells - what a
// writer gets the moment they add a row and have yet to fill it in - reads
// as scaffolding and the next parse drops the row.
const RULE = /^\s*\|[\s:|-]*-[\s:|-]*\|?\s*$/;

// A row is pipe-separated, so a cell that holds a pipe of its own writes it
// \| , the way markdown escapes it. A row is split on the pipes that are not
// escaped, and a cell reads as the character it stands for.
const PIPE = /(?<!\\)\|/;
const LAST = /(?<!\\)\|\s*$/;

// A line break inside a cell is <br>, read back as the newline it holds.
const BREAK_AT = /^<br[ \t]*\/?>/i;

// codeSpanEnd answers where the code span at `at` ends, or null for none.
function codeSpanEnd(text, at) {
	let ticks = 1;
	while (text[at + ticks] === "`") {
		ticks += 1;
	}

	const close = text.indexOf("`".repeat(ticks), at + ticks);
	return close < 0 ? null : close + ticks;
}

// encodeBreaks writes a cell's newlines as the <br> markdown carries.
export function encodeBreaks(text) {
	return String(text).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>");
}

// decodeBreaks reads each <br> as a newline, but not inside a code span.
export function decodeBreaks(text) {
	let out = "";
	let at = 0;

	while (at < text.length) {
		if (text[at] === "`") {
			const end = codeSpanEnd(text, at);
			if (end !== null) {
				out += text.slice(at, end);
				at = end;
				continue;
			}
		}

		const br = text.slice(at).match(BREAK_AT);
		if (br) {
			out += "\n";
			at += br[0].length;
			continue;
		}

		out += text[at];
		at += 1;
	}

	return out;
}

// cells splits one markdown row into its cells, outer pipes dropped.
function cells(row) {
	const trimmed = row.trim().replace(/^\|/, "").replace(LAST, "");
	return trimmed.split(PIPE).map((cell) => decodeBreaks(cell.trim().replace(/\\\|/g, "|")));
}

// parse reads a block of pipe lines into rows and column alignments.
export function parse(markdown) {
	const lines = markdown.split("\n").filter((line) => line.trim() !== "");
	const rows = [];
	let alignments = [];

	// The alignment row is the second line of the table and no other: one
	// further down is a row of dashes the writer typed, and it stays.
	let ruled = false;

	for (const line of lines) {
		if (!ruled && RULE.test(line) && rows.length === 1) {
			ruled = true;
			alignments = cells(line).map((cell) => {
				const left = cell.startsWith(":");
				const right = cell.endsWith(":");
				if (left && right) {
					return "center";
				}
				return right ? "right" : "left";
			});
			continue;
		}

		rows.push(cells(line));
	}

	const width = Math.max(1, ...rows.map((row) => row.length), alignments.length);
	for (const row of rows) {
		while (row.length < width) {
			row.push("");
		}
	}
	while (alignments.length < width) {
		alignments.push("left");
	}

	if (rows.length === 0) {
		rows.push(Array(width).fill(""));
	}

	return { rows, alignments };
}

// format writes rows and alignments back as markdown, with the columns
// padded to one width so the source reads as a table too.
export function format({ rows, alignments }) {
	// Every row to the one width, every pipe in a cell escaped: what goes
	// back into the document has to read as the table it came from.
	const written = (rows.length ? rows : [[]]).map((row) =>
		alignments.map((_, column) => encodeBreaks(row[column] ?? "").replace(/\|/g, "\\|")),
	);
	const widths = alignments.map((_, column) =>
		Math.max(3, ...written.map((row) => row[column].length)),
	);

	const pad = (text, column) => text + " ".repeat(Math.max(0, widths[column] - text.length));

	const rule = alignments.map((alignment, column) => {
		const dashes = "-".repeat(Math.max(3, widths[column]));
		if (alignment === "center") {
			return `:${dashes.slice(2)}:`;
		}
		if (alignment === "right") {
			return `${dashes.slice(1)}:`;
		}
		return dashes;
	});

	const line = (values) => `| ${values.map((value, column) => pad(value, column)).join(" | ")} |`;

	const out = [line(written[0])];
	out.push(`| ${rule.join(" | ")} |`);
	for (const row of written.slice(1)) {
		out.push(line(row));
	}

	return out.join("\n");
}

// find answers the range of the table the caret sits in, or null when it
// sits anywhere else.
export function find(value, caret) {
	const lines = value.split("\n");

	let offset = 0;
	let index = 0;
	for (; index < lines.length; index += 1) {
		const next = offset + lines[index].length + 1;
		if (caret < next) {
			break;
		}
		offset = next;
	}

	const row = (at) => at >= 0 && at < lines.length && /^\s*\|/.test(lines[at]);
	if (!row(index)) {
		return null;
	}

	let first = index;
	while (row(first - 1)) {
		first -= 1;
	}
	let last = index;
	while (row(last + 1)) {
		last += 1;
	}

	const start = lines.slice(0, first).reduce((total, line) => total + line.length + 1, 0);
	const end = lines.slice(0, last + 1).reduce((total, line) => total + line.length + 1, 0) - 1;

	return { start, end, markdown: value.slice(start, end) };
}

// grid reads a block of pipe lines as the cells it holds, each with where its
// own text begins in the block. The outer pipes, the ones between the cells
// and the padding around them are the source's and belong to no cell.
//
// The rows are numbered the way parse() numbers them, blank lines and the one
// alignment row taking no number of their own: a drawn table carries those
// numbers on its cells, and a caller looking a cell up by them has to agree.
function grid(markdown) {
	const found = [];
	let offset = 0;
	let row = 0;
	let ruled = false;

	for (const line of markdown.split("\n")) {
		const start = offset;
		offset += line.length + 1;

		if (line.trim() === "") {
			continue;
		}
		if (!ruled && RULE.test(line) && row === 1) {
			ruled = true;
			continue;
		}

		let body = line.trim();
		let base = start + (line.length - line.trimStart().length);
		if (body.startsWith("|")) {
			body = body.slice(1);
			base += 1;
		}
		body = body.replace(LAST, "");

		let walked = 0;
		body.split(PIPE).forEach((part, column) => {
			const pad = part.length - part.trimStart().length;
			found.push({ row, column, start: base + walked + pad, markdown: part.trim() });
			// One character for the pipe the split took out from between them.
			walked += part.length + 1;
		});

		row += 1;
	}

	return found;
}

// A position counts drawn characters: \| as one pipe and <br> as one newline.
const drawn = (text) => decodeBreaks(text).replace(/\\\|/g, "|");

// breakAt answers the <br> tag a position in one cell falls in, or null.
function breakAt(text, offset) {
	for (let at = 0; at < text.length; ) {
		if (text[at] === "`") {
			const end = codeSpanEnd(text, at);
			if (end !== null) {
				at = end;
				continue;
			}
		}

		const br = text.slice(at).match(BREAK_AT);
		if (br) {
			const end = at + br[0].length;
			if (offset > at && offset <= end) {
				return { start: at, end };
			}
			at = end;
			continue;
		}

		at += 1;
	}

	return null;
}

// at answers which cell of a block one offset into it falls in, and where in
// that cell's own text it stands, or null for an offset that stands in no
// cell: on a pipe, in the padding, in the alignment row, in a blank line, or
// past the end of the block.
//
// The offset after a cell's last character is that cell's end, since that is
// where a caret at the end of what the cell holds stands.
export function at(markdown, offset) {
	for (const cell of grid(markdown)) {
		if (offset < cell.start || offset > cell.start + cell.markdown.length) {
			continue;
		}

		const inside = offset - cell.start;
		const tag = breakAt(cell.markdown, inside);
		if (tag) {
			return {
				row: cell.row,
				column: cell.column,
				at: Math.min(drawn(cell.markdown.slice(0, tag.start)).length + 1, drawn(cell.markdown).length),
			};
		}

		const before = drawn(cell.markdown.slice(0, inside)).length;

		return { row: cell.row, column: cell.column, at: Math.min(before, drawn(cell.markdown).length) };
	}

	return null;
}

// offsetAt is the way back: where in the block one position inside a named
// cell stands. It answers null for a cell the block has no text for - a
// column a short row was padded out to - the way at() answers null for an
// offset in no cell at all.
export function offsetAt(markdown, row, column, at) {
	const cell = grid(markdown).find((found) => found.row === row && found.column === column);
	if (!cell) {
		return null;
	}

	let index = 0;
	let counted = 0;
	while (counted < at && index < cell.markdown.length) {
		if (cell.markdown[index] === "`") {
			const end = codeSpanEnd(cell.markdown, index);
			if (end !== null) {
				const step = Math.min(end - index, at - counted);
				index += step;
				counted += step;
				continue;
			}
		}

		const br = cell.markdown.slice(index).match(BREAK_AT);
		if (br) {
			index += br[0].length;
			counted += 1;
			continue;
		}

		index += cell.markdown.startsWith("\\|", index) ? 2 : 1;
		counted += 1;
	}

	return cell.start + index;
}

export class TableGrid {
	constructor(editor) {
		this.editor = editor;
		this.prefix = editor.prefix;
		this.tools = defaultTools();
		this.element = null;
		this.range = null;
		this.focused = null;
		this.stage = null;
	}

	get open() {
		return Boolean(this.element);
	}

	// toggle opens the grid over the table the caret sits in, and closes it
	// again. It answers whether it found a table to edit.
	toggle() {
		if (this.open) {
			this.close();
			return true;
		}

		const found = find(this.editor.value, this.editor.selection.start);
		if (!found) {
			return false;
		}

		return this.openAt(found);
	}

	// openAt opens the grid over one known range: what the rendered view
	// holds when a table is clicked there, where no caret says which table
	// the writer means.
	openAt({ start, end }) {
		if (this.open) {
			this.close();
		}

		this.range = { start, end };
		this.table = parse(this.editor.value.slice(start, end));
		// A new table, and nobody in it yet: the cell the last session ended
		// on belongs to a table this one knows nothing about.
		this.focused = null;
		this.build();

		return true;
	}

	close() {
		if (!this.open) {
			return;
		}

		this.element.remove();
		this.element = null;
		this.stage.hidden = false;
		this.editor.refresh();

		// The caret lands at the top of the table the grid held.
		this.editor.source.select(this.range.start);
		this.editor.focus();
		this.editor.emit("table", { open: false });
	}

	// ── The panel ─────────────────────────────────────────────────────────

	build() {
		const name = (part) => `${this.prefix}__${part}`;

		this.element = document.createElement("div");
		this.element.className = name("grid");
		this.element.setAttribute("role", "group");
		this.element.setAttribute("aria-label", this.editor.texts.tableGrid);

		this.element.appendChild(this.buildBar());
		this.body = document.createElement("div");
		this.body.className = name("grid-body");
		this.element.appendChild(this.body);

		// The grid stands where the editing surface stands.
		this.stage = this.editor.stage;
		this.stage.hidden = true;
		this.stage.parentNode.insertBefore(this.element, this.stage.nextSibling);

		this.listen();
		this.paint();

		this.editor.emit("table", { open: true });
	}

	// listen binds the grid once, so a repaint replaces the cells and not
	// the handlers over them.
	listen() {
		this.element.addEventListener("keydown", (event) => this.key(event));
		this.element.addEventListener("beforeinput", (event) => this.before(event));
		this.element.addEventListener("input", (event) => this.cellInput(event));
		this.element.addEventListener("paste", (event) => this.paste(event));
		this.element.addEventListener("focusin", (event) => this.focusIn(event));
	}

	key(event) {
		if (event.isComposing) {
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			this.close();
			return;
		}

		const cell = this.cellAt(event.target);
		if (!cell) {
			return;
		}

		if (event.key === "Tab") {
			event.preventDefault();
			this.step(cell, event.shiftKey ? -1 : 1);
			return;
		}

		// A selection across cells is no text to write over: the browser
		// would take the boundary between two cells with it.
		if (this.crossCell()) {
			if (event.key === "Backspace" || event.key === "Delete" || event.key === "Enter") {
				event.preventDefault();
			}
			return;
		}

		if (event.key === "Enter") {
			event.preventDefault();
			this.break(cell);
			return;
		}

		const view = this.cellView(cell);
		const { start, end } = view.selection;
		if (event.key === "Backspace" && start === 0 && end === 0) {
			event.preventDefault();
		}
		if (event.key === "Delete" && end === view.value.length && start === end) {
			event.preventDefault();
		}
	}

	// before stops the browser splitting a cell into blocks: one Enter is one
	// newline, and the cell's lines are the editor's view of them.
	before(event) {
		const input = event.inputType;
		if (!input.startsWith("insert") && !input.startsWith("delete")) {
			return;
		}
		if (this.crossCell()) {
			event.preventDefault();
			return;
		}
		if (input === "insertParagraph" || input === "insertLineBreak") {
			const cell = this.cellAt(event.target);
			if (cell) {
				event.preventDefault();
				this.break(cell);
			}
		}
	}

	break(cell) {
		const view = this.cellView(cell);
		const { start, end } = view.selection;
		view.replace(start, end, "\n", start + 1);
	}

	// cellInput redraws the cell the browser typed into, so a marker reads as
	// the style it opens while it is typed, and writes the markdown back.
	cellInput(event) {
		if (event.isComposing) {
			return;
		}
		const cell = this.cellAt(event.target);
		if (!cell) {
			return;
		}

		const view = this.cellView(cell);
		const { start } = view.selection;
		const text = view.value;
		view.render(text);
		view.select(Math.min(start, text.length));
		this.cellChanged(cell, text);
	}

	paste(event) {
		const cell = this.cellAt(event.target);
		if (!cell) {
			return;
		}

		event.preventDefault();
		const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
		if (text === "") {
			return;
		}

		const view = this.cellView(cell);
		const { start, end } = view.selection;
		view.replace(start, end, text, start + text.length);
	}

	focusIn(event) {
		const cell = this.cellAt(event.target);
		if (!cell) {
			return;
		}

		this.focused = cell;
		for (const node of this.element.querySelectorAll("[data-focused]")) {
			node.removeAttribute("data-focused");
		}
		cell.setAttribute("data-focused", "");
	}

	cellAt(node) {
		const element = node?.nodeType === 3 ? node.parentElement : node;
		const cell = element?.closest?.("th, td");
		return cell && this.body?.contains(cell) ? cell : null;
	}

	crossCell() {
		const selection = document.getSelection();
		if (!selection || selection.rangeCount === 0) {
			return false;
		}

		const range = selection.getRangeAt(0);
		const start = this.cellAt(range.startContainer);
		const end = this.cellAt(range.endContainer);
		return Boolean(start && end && start !== end);
	}

	step(cell, by) {
		const cells = [...this.body.querySelectorAll("th, td")];
		const next = cells[cells.indexOf(cell) + by];
		if (next) {
			this.focusCell(next);
		}
	}

	cellView(cell) {
		return new CellView(this.editor.source, cell, (text) => this.cellChanged(cell, text));
	}

	cellChanged(cell, text) {
		this.table.rows[Number(cell.dataset.row)][Number(cell.dataset.column)] = text;
		this.write();
	}

	// focusCell puts the caret in one cell, at its end unless `at` names a
	// place.
	focusCell(cell, at = null) {
		this.focused = cell;
		cell.focus();
		const view = this.cellView(cell);
		view.select(at ?? view.value.length);
	}

	buildBar() {
		const name = (part) => `${this.prefix}__${part}`;
		const bar = document.createElement("div");
		bar.className = `${name("bar")} ${name("grid-bar")}`;
		bar.setAttribute("role", "toolbar");
		bar.setAttribute("aria-label", this.editor.texts.formatting);

		// The inline tools, acting on whichever cell holds the caret.
		for (const key of TOOLBAR_INLINE) {
			const tool = this.tools[key];
			bar.appendChild(
				this.button(key, tool.label, tool.title, tool.icon, () => {
					if (!this.focused) {
						return;
					}
					const view = this.cellView(this.focused);
					tool.run(view);
					const { start, end } = view.selection;
					this.focused.focus();
					view.select(start, end);
				}),
			);
		}

		bar.appendChild(this.divider());

		const actions = [
			["row-add", this.editor.texts.rowAdd, "icon-row-add", () => this.addRow()],
			["row-remove", this.editor.texts.rowRemove, "icon-row-remove", () => this.removeRow()],
			["column-add", this.editor.texts.columnAdd, "icon-column-add", () => this.addColumn()],
			["column-remove", this.editor.texts.columnRemove, "icon-column-remove", () => this.removeColumn()],
			["align", this.editor.texts.align, "icon-align", () => this.cycleAlignment()],
		];

		for (const [key, title, icon, run] of actions) {
			bar.appendChild(this.button(key, title, title, icon, run));
		}

		const done = this.button("grid-done", this.editor.texts.done, this.editor.texts.done, null, () =>
			this.close(),
		);
		done.classList.add(`${this.prefix}__tool--grid-done`);
		bar.appendChild(done);

		roving(bar);

		return bar;
	}

	button(key, label, title, icon, run) {
		return tool({ prefix: this.prefix, key, label, title, icon, run });
	}

	divider() {
		const line = document.createElement("span");
		line.className = `${this.prefix}__grid-divider`;
		line.setAttribute("aria-hidden", "true");
		return line;
	}

	// paint draws the grid from the parsed table. The first row is the
	// header, as markdown reads it. Every cell is editable and drawn by the
	// editor's own view, so a heading or a list in it reads as one.
	paint() {
		// The cell the writer stands in. Every row and column action
		// repaints, and the next one acts on whichever cell holds the focus:
		// with the focus back on the first cell, a second press adds a row at
		// the top of the table or takes the first column out.
		const held = this.focused
			? { row: Number(this.focused.dataset.row), column: Number(this.focused.dataset.column) }
			: null;

		const table = document.createElement("table");
		table.className = `${this.prefix}__grid-table`;

		this.table.rows.forEach((row, rowIndex) => {
			const line = document.createElement("tr");

			row.forEach((value, column) => {
				const cell = document.createElement(rowIndex === 0 ? "th" : "td");
				cell.dataset.row = String(rowIndex);
				cell.dataset.column = String(column);
				cell.dataset.align = this.table.alignments[column];
				cell.setAttribute("contenteditable", "true");
				cell.spellcheck = rowIndex !== 0;
				cell.setAttribute("aria-label", `${this.editor.texts.cell} ${rowIndex + 1}, ${column + 1}`);
				cell.replaceChildren(...this.editor.source.view(value));

				line.appendChild(cell);
			});

			table.appendChild(line);
		});

		this.body.replaceChildren(table);

		const cell = (held && this.cellIn(held.row, held.column)) ?? this.body.querySelector("th, td");
		if (cell) {
			this.focusCell(cell);
		}
	}

	// cellIn answers the cell at a row and a column, clamped to the grid as
	// it now stands: a removed row or column leaves the writer on the
	// nearest cell.
	cellIn(row, column) {
		const at = Math.min(Math.max(row, 0), this.table.rows.length - 1);
		const by = Math.min(Math.max(column, 0), this.table.alignments.length - 1);

		return this.body.querySelector(`[data-row="${at}"][data-column="${by}"]`);
	}

	// write puts the table back in the document and remembers the range it
	// now occupies.
	write() {
		const markdown = format(this.table);
		// Not at the caret: the writer is typing in a cell of the grid's
		// own, and a caret placed in the surface takes the focus with it, so
		// the rest of what they type lands nowhere.
		this.editor.source.replace(this.range.start, this.range.end, markdown, false);
		this.range.end = this.range.start + markdown.length;
		this.editor.emit("change", { value: this.editor.value });
	}

	// ── Rows, columns, alignment ──────────────────────────────────────────

	position() {
		const row = Number(this.focused?.dataset.row ?? this.table.rows.length - 1);
		const column = Number(this.focused?.dataset.column ?? this.table.alignments.length - 1);
		return { row, column };
	}

	addRow() {
		const { row } = this.position();
		this.table.rows.splice(row + 1, 0, Array(this.table.alignments.length).fill(""));
		this.write();
		this.paint();
	}

	removeRow() {
		const { row } = this.position();
		// The header row stays: a markdown table has one by definition.
		if (this.table.rows.length < 2 || row === 0) {
			return;
		}
		this.table.rows.splice(row, 1);
		this.write();
		this.paint();
	}

	addColumn() {
		const { column } = this.position();
		this.table.alignments.splice(column + 1, 0, "left");
		for (const row of this.table.rows) {
			row.splice(column + 1, 0, "");
		}
		this.write();
		this.paint();
	}

	removeColumn() {
		const { column } = this.position();
		if (this.table.alignments.length < 2) {
			return;
		}
		this.table.alignments.splice(column, 1);
		for (const row of this.table.rows) {
			row.splice(column, 1);
		}
		this.write();
		this.paint();
	}

	cycleAlignment() {
		const { column } = this.position();
		const next = (ALIGNMENTS.indexOf(this.table.alignments[column]) + 1) % ALIGNMENTS.length;
		this.table.alignments[column] = ALIGNMENTS[next];
		this.write();
		this.paint();
	}
}
