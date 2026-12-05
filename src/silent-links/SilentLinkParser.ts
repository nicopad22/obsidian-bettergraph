export interface SilentWikilinkMatch {
	fullFrom: number;
	fullTo: number;
	target: string;
	displayText: string;
	modifierPos: number;
	aliasFrom: number;
	aliasTo: number;
	isBareModifier: boolean;
}

export interface ToggleSilentResult {
	updatedLine: string;
	newCursorCh: number;
	changed: boolean;
}

/**
 * Returns true when a wikilink's display text begins with the configured silent modifier.
 */
export function isSilentDisplayText(
	displayText: string | undefined,
	modifier: string,
): boolean {
	if (!modifier || displayText === undefined) {
		return false;
	}
	return displayText.startsWith(modifier);
}

/**
 * Computes a clean human-readable label for a silent wikilink.
 * Examples (modifier "*"):
 * - ("My Note", "*", "*") -> "My Note"
 * - ("Folder/My Note", "*", "*") -> "My Note"
 * - ("My Note#Section", "*", "*") -> "My Note > Section"
 * - ("My Note#^blockid", "*", "*") -> "My Note"
 * - ("#Local Heading", "*", "*") -> "Local Heading"
 * - ("My Note", "*Custom Alias", "*") -> "Custom Alias"
 */
export function formatSilentLinkLabel(
	targetLink: string,
	displayText: string,
	modifier: string,
): string {
	const stripped =
		modifier && displayText.startsWith(modifier)
			? displayText.slice(modifier.length)
			: displayText;

	if (stripped.length > 0) {
		return stripped;
	}

	const trimmedTarget = targetLink.trim();
	if (!trimmedTarget) {
		return "";
	}

	const hashIndex = trimmedTarget.indexOf("#");
	const rawPath =
		hashIndex === -1 ? trimmedTarget : trimmedTarget.slice(0, hashIndex);
	const rawSubpath =
		hashIndex === -1 ? "" : trimmedTarget.slice(hashIndex + 1);

	let noteLabel = "";
	if (rawPath.length > 0) {
		const normalizedPath = rawPath.replace(/\\/g, "/");
		const lastSlash = normalizedPath.lastIndexOf("/");
		const fileName =
			lastSlash === -1
				? normalizedPath
				: normalizedPath.slice(lastSlash + 1);
		noteLabel = fileName.endsWith(".md")
			? fileName.slice(0, -3)
			: fileName;
	}

	const heading =
		rawSubpath.length > 0 && !rawSubpath.startsWith("^")
			? rawSubpath.replace(/^#+/, "").trim()
			: "";

	if (noteLabel && heading) {
		return `${noteLabel} > ${heading}`;
	}
	if (noteLabel) {
		return noteLabel;
	}
	if (heading) {
		return heading;
	}
	return trimmedTarget;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Computes character ranges inside inline code spans (`...`) on a single line
 * so wikilinks inside backticks are ignored.
 */
function getInlineCodeRanges(lineText: string): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	let i = 0;
	while (i < lineText.length) {
		if (lineText[i] !== "`") {
			i++;
			continue;
		}
		let tickCount = 0;
		const start = i;
		while (i < lineText.length && lineText[i] === "`") {
			tickCount++;
			i++;
		}
		const closing = "`".repeat(tickCount);
		const closeIdx = lineText.indexOf(closing, i);
		if (closeIdx === -1) {
			break;
		}
		// Ensure exact tick run length match if possible, otherwise consume to closeIdx
		const end = closeIdx + tickCount;
		ranges.push([start, end]);
		i = end;
	}
	return ranges;
}

function isInsideRanges(pos: number, ranges: Array<[number, number]>): boolean {
	for (const [start, end] of ranges) {
		if (pos >= start && pos < end) {
			return true;
		}
	}
	return false;
}

/**
 * Finds all silent wikilink spans [[target|modifier...]] in a single line.
 * Ignores embeds (![[...]]) and wikilinks inside inline code backticks.
 */
export function findSilentWikilinksInLine(
	lineText: string,
	modifier: string,
): SilentWikilinkMatch[] {
	if (!modifier) {
		return [];
	}

	const codeRanges = getInlineCodeRanges(lineText);
	const escapedMod = escapeRegExp(modifier);
	const regex = new RegExp(
		`(!?)\\[\\[([^\\]|\\r\\n]+)\\|(${escapedMod}[^\\]\\r\\n]*)\\]\\]`,
		"g",
	);

	const matches: SilentWikilinkMatch[] = [];
	let match: RegExpExecArray | null;
	while ((match = regex.exec(lineText)) !== null) {
		// Skip embeds ![[...]]
		if (match[1] === "!") {
			continue;
		}
		const fullFrom = match.index;
		const fullTo = fullFrom + match[0].length;
		if (isInsideRanges(fullFrom, codeRanges)) {
			continue;
		}

		const target = match[2];
		const displayText = match[3];
		const pipeOffset = 2 + target.length;
		const aliasFrom = fullFrom + pipeOffset + 1;
		const aliasTo = fullTo - 2;

		matches.push({
			fullFrom,
			fullTo,
			target,
			displayText,
			modifierPos: aliasFrom,
			aliasFrom,
			aliasTo,
			isBareModifier: displayText === modifier,
		});
	}

	return matches;
}

/**
 * Toggles the silent modifier on the wikilink enclosing cursorCh on a single line.
 * - [[Note]] -> [[Note|*]]
 * - [[Note|Alias]] -> [[Note|*Alias]]
 * - [[Note|*]] -> [[Note]]
 * - [[Note|*Alias]] -> [[Note|Alias]]
 */
export function toggleSilentModifierInLine(
	lineText: string,
	cursorCh: number,
	modifier: string,
): ToggleSilentResult {
	if (!modifier) {
		return { updatedLine: lineText, newCursorCh: cursorCh, changed: false };
	}

	const codeRanges = getInlineCodeRanges(lineText);
	const wikiRegex = /(!?)\[\[([^\]\r\n]+)\]\]/g;
	let match: RegExpExecArray | null;

	while ((match = wikiRegex.exec(lineText)) !== null) {
		if (match[1] === "!") {
			continue;
		}
		const fullFrom = match.index;
		const fullTo = fullFrom + match[0].length;
		if (isInsideRanges(fullFrom, codeRanges)) {
			continue;
		}
		if (cursorCh < fullFrom || cursorCh > fullTo) {
			continue;
		}

		const inner = match[2];
		const pipeIdx = inner.indexOf("|");
		const innerStart = fullFrom + 2;

		let newInner: string;
		let deltaAtCursor = 0;

		if (pipeIdx === -1) {
			// [[Note]] -> [[Note|*]]
			newInner = `${inner}|${modifier}`;
			const insertPos = innerStart + inner.length;
			if (cursorCh >= insertPos) {
				deltaAtCursor = 1 + modifier.length;
			}
		} else {
			const target = inner.slice(0, pipeIdx);
			const alias = inner.slice(pipeIdx + 1);
			if (alias === modifier) {
				// [[Note|*]] -> [[Note]]
				newInner = target;
				const removeStart = innerStart + pipeIdx;
				const removeEnd = removeStart + 1 + modifier.length;
				if (cursorCh >= removeEnd) {
					deltaAtCursor = -(1 + modifier.length);
				} else if (cursorCh > removeStart) {
					deltaAtCursor = removeStart - cursorCh;
				}
			} else if (alias.startsWith(modifier)) {
				// [[Note|*Alias]] -> [[Note|Alias]]
				newInner = `${target}|${alias.slice(modifier.length)}`;
				const removeStart = innerStart + pipeIdx + 1;
				const removeEnd = removeStart + modifier.length;
				if (cursorCh >= removeEnd) {
					deltaAtCursor = -modifier.length;
				} else if (cursorCh > removeStart) {
					deltaAtCursor = removeStart - cursorCh;
				}
			} else {
				// [[Note|Alias]] -> [[Note|*Alias]]
				newInner = `${target}|${modifier}${alias}`;
				const insertPos = innerStart + pipeIdx + 1;
				if (cursorCh >= insertPos) {
					deltaAtCursor = modifier.length;
				}
			}
		}

		const updatedLine =
			lineText.slice(0, fullFrom) +
			`[[${newInner}]]` +
			lineText.slice(fullTo);

		return {
			updatedLine,
			newCursorCh: Math.max(0, cursorCh + deltaAtCursor),
			changed: true,
		};
	}

	return { updatedLine: lineText, newCursorCh: cursorCh, changed: false };
}
