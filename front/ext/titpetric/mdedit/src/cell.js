// The DOM arithmetic of a table cell: the characters a cell draws and where
// one drawn offset stands in it. The surface edits the cells of a drawn
// table with this; the full-screen grid edits the same cells with it.
//
// CellView is the grid's cell: a contenteditable element, the editor's own
// view drawing the markdown it holds, and the moves of Source over it.

import { Source } from "./source.js";
import { SENTINEL, cellText } from "./util.js";

const SPACE = new RegExp(String.fromCharCode(0xa0), "g");

// sentinels counts the zero-width spaces in one run of text.
export const sentinels = (text) => text.split(SENTINEL).length - 1;

// size answers how many drawn characters a node holds. A break counts the
// newline it stands for; a placeholder break and a sentinel count none.
export function size(node) {
	if (node.nodeType === 3) {
		return node.length - sentinels(node.data);
	}
	if (node.nodeName === "BR") {
		return !node.hasAttribute("data-placeholder") && node.nextSibling ? 1 : 0;
	}

	let total = 0;
	for (const child of node.childNodes) {
		total += size(child);
	}
	return total;
}

// placeholder answers the <br> that gives an empty line or cell its height.
export function placeholder() {
	const br = document.createElement("br");
	br.setAttribute("data-placeholder", "");

	return br;
}

// domAt answers the DOM offset in a text node for one drawn offset.
export function domAt(data, offset) {
	let seen = 0;

	for (let at = 0; at < data.length; at += 1) {
		if (data[at] === SENTINEL) {
			continue;
		}
		if (seen === offset) {
			return at;
		}
		seen += 1;
	}

	return data.length;
}

// within answers how many drawn characters stand before one DOM position in
// a cell.
export function within(root, container, offset) {
	let total = 0;

	if (container.nodeType === 3) {
		total = offset - sentinels(container.data.slice(0, offset));
	} else {
		for (let at = 0; at < offset && at < container.childNodes.length; at += 1) {
			total += size(container.childNodes[at]);
		}
	}

	for (let at = container; at && at !== root; at = at.parentNode) {
		for (let sibling = at.previousSibling; sibling; sibling = sibling.previousSibling) {
			total += size(sibling);
		}
	}

	return total;
}

// locate answers the DOM position one drawn offset into a cell names.
export function locate(root, offset) {
	let total = 0;
	let last = null;

	const walk = (node) => {
		for (const child of node.childNodes) {
			if (child.nodeType === 3) {
				if (child.data === SENTINEL) {
					if (offset === total) {
						return { node: child, offset: 0 };
					}
					continue;
				}
				const length = child.length - sentinels(child.data);
				if (offset < total + length) {
					return { node: child, offset: domAt(child.data, offset - total) };
				}
				total += length;
				last = child;
				continue;
			}
			if (child.nodeName === "BR" && !child.hasAttribute("data-placeholder") && child.nextSibling) {
				if (offset < total + 1) {
					return { node, offset: [...node.childNodes].indexOf(child) };
				}
				total += 1;
				last = child;
				continue;
			}

			const found = walk(child);
			if (found) {
				return found;
			}
		}
		return null;
	};

	const found = walk(root);
	if (found) {
		return found;
	}
	if (last?.nodeType === 3) {
		return { node: last, offset: last.length };
	}
	if (last) {
		return { node: last.parentNode, offset: [...last.parentNode.childNodes].indexOf(last) + 1 };
	}

	return { node: root, offset: 0 };
}

// CellView edits one markdown string in a contenteditable cell. `onChange`
// hears each write, with the string the cell now holds.
export class CellView extends Source {
	constructor(surface, element, onChange = null) {
		super(null);
		this.surface = surface;
		this.element = element;
		this.onChange = onChange;
	}

	get value() {
		return cellText(this.element).replace(SPACE, " ");
	}

	set value(text) {
		this.replace(0, this.value.length, text);
	}

	get selection() {
		const range = this.live();
		if (!range) {
			const end = this.value.length;
			return { start: end, end, text: "" };
		}

		const start = within(this.element, range.startContainer, range.startOffset);
		const end = this.element.contains(range.endContainer)
			? within(this.element, range.endContainer, range.endOffset)
			: start;
		return { start, end, text: this.value.slice(start, end) };
	}

	select(from, to = from) {
		const start = this.surface.visible(locate(this.element, from), this.element);
		const end = to === from ? start : this.surface.visible(locate(this.element, to), this.element);
		const range = document.createRange();
		range.setStart(start.node, start.offset);
		range.setEnd(end.node, end.offset);

		const selection = document.getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
		this.surface.mark = range.cloneRange();
	}

	focus(options) {
		this.element.focus(options);
	}

	live() {
		const selection = document.getSelection();
		if (selection && selection.rangeCount > 0) {
			const range = selection.getRangeAt(0);
			if (this.element.contains(range.commonAncestorContainer)) {
				return range;
			}
		}

		return null;
	}

	render(text) {
		this.element.replaceChildren(...this.surface.view(text));
	}

	// replace writes a cell's markdown and names the string it now holds.
	replace(start, end, text, selectFrom, selectTo) {
		const value = this.value;
		const insert = String(text).replace(/\r\n?/g, "\n");
		const next = value.slice(0, start) + insert + value.slice(end);

		this.render(next);
		this.onChange?.(next);

		if (selectFrom !== false) {
			const to = Math.min(selectFrom ?? start + insert.length, next.length);
			this.select(to, Math.min(selectTo ?? to, next.length));
		}
	}
}
