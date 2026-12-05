import {
	App,
	Keymap,
	editorInfoField,
	editorLivePreviewField,
} from "obsidian";
import { Extension, RangeSetBuilder, StateEffect } from "@codemirror/state";
import {
	Decoration,
	DecorationSet,
	EditorView,
	ViewPlugin,
	ViewUpdate,
	WidgetType,
} from "@codemirror/view";
import { BetterGraphSettings } from "../types";
import {
	findSilentWikilinksInLine,
	formatSilentLinkLabel,
} from "./SilentLinkParser";

export const refreshSilentLinksEffect = StateEffect.define<null>();

class SilentLinkLabelWidget extends WidgetType {
	constructor(
		private readonly label: string,
		private readonly target: string,
		private readonly styled: boolean,
		private readonly app: App,
		private readonly sourcePath: string,
	) {
		super();
	}

	eq(other: SilentLinkLabelWidget): boolean {
		return (
			this.label === other.label &&
			this.target === other.target &&
			this.styled === other.styled &&
			this.sourcePath === other.sourcePath
		);
	}

	toDOM(view: EditorView): HTMLElement {
		const span = document.createElement("span");
		span.textContent = this.label;
		span.className = this.styled
			? "cm-hmd-internal-link cm-underline bettergraph-silent-link bettergraph-silent-link-styled bettergraph-silent-widget"
			: "cm-hmd-internal-link cm-underline bettergraph-silent-link bettergraph-silent-widget";
		span.setAttribute(
			"aria-label",
			`${this.label} (hidden from Graph View)`,
		);

		span.addEventListener("mousedown", (evt: MouseEvent) => {
			if (evt.button !== 0 && evt.button !== 1) {
				return;
			}
			evt.preventDefault();
			evt.stopPropagation();
			void this.app.workspace.openLinkText(
				this.target,
				this.sourcePath,
				Keymap.isModEvent(evt),
			);
		});

		span.addEventListener("mouseover", (evt: MouseEvent) => {
			const info = view.state.field(editorInfoField, false);
			this.app.workspace.trigger("hover-link", {
				event: evt,
				source: "editor",
				hoverParent: info ?? view,
				targetEl: span,
				linktext: this.target,
				sourcePath: this.sourcePath,
			});
		});

		return span;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

function selectionOverlapsRange(
	view: EditorView,
	from: number,
	to: number,
): boolean {
	for (const range of view.state.selection.ranges) {
		if (range.from <= to && range.to >= from) {
			return true;
		}
	}
	return false;
}

function buildDecorations(
	view: EditorView,
	app: App,
	settings: BetterGraphSettings,
): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>();
	const modifier = settings.silentLinkModifier;
	if (!modifier) {
		return builder.finish();
	}

	const isLivePreview = view.state.field(editorLivePreviewField, false);
	if (!isLivePreview) {
		return builder.finish();
	}

	const info = view.state.field(editorInfoField, false);
	const sourcePath = info?.file?.path ?? "";

	// Determine max visible line to bound fenced code block tracking
	let maxVisibleLine = 1;
	for (const range of view.visibleRanges) {
		const endLine = view.state.doc.lineAt(range.to).number;
		if (endLine > maxVisibleLine) {
			maxVisibleLine = endLine;
		}
	}

	const fencedLines = new Set<number>();
	let fenceChar: string | null = null;
	let fenceLen = 0;
	for (let lineNum = 1; lineNum <= maxVisibleLine; lineNum++) {
		const text = view.state.doc.line(lineNum).text;
		const fenceMatch = text.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (fenceMatch) {
			const marker = fenceMatch[1];
			if (!fenceChar) {
				fenceChar = marker[0];
				fenceLen = marker.length;
				fencedLines.add(lineNum);
				continue;
			} else if (marker[0] === fenceChar && marker.length >= fenceLen) {
				fencedLines.add(lineNum);
				fenceChar = null;
				fenceLen = 0;
				continue;
			}
		}
		if (fenceChar) {
			fencedLines.add(lineNum);
		}
	}

	const visitedLines = new Set<number>();
	const pending: Array<{ from: number; to: number; deco: Decoration }> = [];

	for (const range of view.visibleRanges) {
		const startLine = view.state.doc.lineAt(range.from).number;
		const endLine = view.state.doc.lineAt(range.to).number;

		for (let lineNum = startLine; lineNum <= endLine; lineNum++) {
			if (visitedLines.has(lineNum) || fencedLines.has(lineNum)) {
				continue;
			}
			visitedLines.add(lineNum);

			const line = view.state.doc.line(lineNum);
			const matches = findSilentWikilinksInLine(line.text, modifier);
			for (const match of matches) {
				const absFullFrom = line.from + match.fullFrom;
				const absFullTo = line.from + match.fullTo;
				if (selectionOverlapsRange(view, absFullFrom, absFullTo)) {
					continue;
				}

				const absModFrom = line.from + match.modifierPos;
				const absModTo = absModFrom + modifier.length;

				if (match.isBareModifier) {
					const label = formatSilentLinkLabel(
						match.target,
						match.displayText,
						modifier,
					);
					pending.push({
						from: absModFrom,
						to: absModTo,
						deco: Decoration.replace({
							widget: new SilentLinkLabelWidget(
								label,
								match.target,
								settings.styleSilentLinks,
								app,
								sourcePath,
							),
						}),
					});
				} else {
					pending.push({
						from: absModFrom,
						to: absModTo,
						deco: Decoration.replace({}),
					});

					const absAliasTextFrom = absModTo;
					const absAliasTo = line.from + match.aliasTo;
					if (absAliasTextFrom < absAliasTo) {
						const cls = settings.styleSilentLinks
							? "bettergraph-silent-link bettergraph-silent-link-styled"
							: "bettergraph-silent-link";
						pending.push({
							from: absAliasTextFrom,
							to: absAliasTo,
							deco: Decoration.mark({ class: cls }),
						});
					}
				}
			}
		}
	}

	pending.sort((a, b) => a.from - b.from || a.to - b.to);
	for (const item of pending) {
		builder.add(item.from, item.to, item.deco);
	}

	return builder.finish();
}

export function createSilentLinkEditorExtension(
	app: App,
	getSettings: () => BetterGraphSettings,
): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;

			constructor(view: EditorView) {
				this.decorations = buildDecorations(view, app, getSettings());
			}

			update(update: ViewUpdate): void {
				const hasRefresh = update.transactions.some((tr) =>
					tr.effects.some((e) => e.is(refreshSilentLinksEffect)),
				);
				if (
					update.docChanged ||
					update.selectionSet ||
					update.viewportChanged ||
					hasRefresh
				) {
					this.decorations = buildDecorations(
						update.view,
						app,
						getSettings(),
					);
				}
			}
		},
		{
			decorations: (v) => v.decorations,
		},
	);
}
