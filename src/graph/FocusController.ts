import { App, MarkdownView, TFile, WorkspaceLeaf } from "obsidian";
import {
	FocusState,
	GraphColor,
	GraphColorGroup,
	RawGraphData,
} from "../types";
import { FocusFilterConfig } from "./FilterPipeline";
import { GraphAdapter } from "./GraphAdapter";
import { resolveGroupIndex } from "./GroupMatcher";

export interface ResolvedFocusInfo {
	groupIndex: number;
	color: GraphColor | null;
	queryLabel: string | null;
}

/**
 * Tracks the current (or last active) Markdown note and resolves which
 * Global Graph Color Group it belongs to for Focus Mode.
 */
export class FocusController {
	private enabled = false;
	private pinnedGroupIndex: number | null = null;
	private lastActiveFile: TFile | null = null;
	private lastResolved: ResolvedFocusInfo = {
		groupIndex: -1,
		color: null,
		queryLabel: null,
	};
	private listeners = new Set<() => void>();

	constructor(
		private readonly app: App,
		private readonly adapter: GraphAdapter,
	) {}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private emitChange(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	isPinned(): boolean {
		return this.pinnedGroupIndex !== null;
	}

	getLastActiveFile(): TFile | null {
		return this.lastActiveFile;
	}

	getState(): FocusState {
		return {
			enabled: this.enabled,
			pinnedGroupIndex: this.pinnedGroupIndex,
			activeGroupIndex:
				this.lastResolved.groupIndex >= 0
					? this.lastResolved.groupIndex
					: null,
			activeGroupColor: this.lastResolved.color,
			activeFilePath: this.lastActiveFile?.path ?? null,
		};
	}

	getResolvedInfo(): ResolvedFocusInfo {
		return this.lastResolved;
	}

	syncActiveFileFromWorkspace(): boolean {
		const active = this.app.workspace.getActiveFile();
		if (active && active.extension === "md") {
			return this.setActiveFile(active);
		}
		const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
		for (const leaf of mdLeaves) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.extension === "md") {
				return this.setActiveFile(view.file);
			}
		}
		return false;
	}

	handleActiveLeafChange(leaf: WorkspaceLeaf | null): boolean {
		if (!leaf) {
			return false;
		}
		const view = leaf.view;
		if (view instanceof MarkdownView && view.file?.extension === "md") {
			return this.setActiveFile(view.file);
		}
		return false;
	}

	handleFileOpen(file: TFile | null): boolean {
		if (file && file.extension === "md") {
			return this.setActiveFile(file);
		}
		return false;
	}

	private setActiveFile(file: TFile): boolean {
		if (this.lastActiveFile?.path === file.path) {
			return false;
		}
		this.lastActiveFile = file;
		this.emitChange();
		return true;
	}

	setEnabled(enabled: boolean): void {
		if (this.enabled === enabled) {
			return;
		}
		this.enabled = enabled;
		if (!enabled) {
			this.pinnedGroupIndex = null;
		}
		this.emitChange();
	}

	toggleEnabled(): boolean {
		this.setEnabled(!this.enabled);
		return this.enabled;
	}

	togglePin(): boolean {
		if (this.pinnedGroupIndex !== null) {
			this.pinnedGroupIndex = null;
			this.emitChange();
			return false;
		}
		if (this.lastResolved.groupIndex >= 0) {
			this.pinnedGroupIndex = this.lastResolved.groupIndex;
			this.emitChange();
			return true;
		}
		return false;
	}

	clearPin(): void {
		if (this.pinnedGroupIndex !== null) {
			this.pinnedGroupIndex = null;
			this.emitChange();
		}
	}

	/**
	 * Resolves the target color group for the current render pass.
	 * If the active note does not match any group, returns targetGroupIndex: -1
	 * and fallbackColor: null so FilterPipeline shows the full graph.
	 */
	resolveForRender(
		colorGroups: GraphColorGroup[],
		rawData: RawGraphData,
	): FocusFilterConfig {
		let targetGroupIndex = -1;
		let fallbackColor: GraphColor | null = null;
		let queryLabel: string | null = null;

		if (
			this.pinnedGroupIndex !== null &&
			this.pinnedGroupIndex >= 0 &&
			this.pinnedGroupIndex < colorGroups.length
		) {
			targetGroupIndex = this.pinnedGroupIndex;
			fallbackColor = colorGroups[targetGroupIndex].color ?? null;
			queryLabel = colorGroups[targetGroupIndex].query;
		} else {
			if (!this.lastActiveFile) {
				this.syncActiveFileFromWorkspace();
			}
			if (this.lastActiveFile && colorGroups.length > 0) {
				const meta = this.adapter.buildNoteMetadata(
					this.lastActiveFile.path,
				);
				if (meta) {
					targetGroupIndex = resolveGroupIndex(meta, colorGroups);
				}
				if (targetGroupIndex >= 0) {
					fallbackColor = colorGroups[targetGroupIndex]?.color ?? null;
					queryLabel = colorGroups[targetGroupIndex]?.query ?? null;
				} else {
					const rawNode = rawData.nodes[this.lastActiveFile.path];
					if (rawNode?.color) {
						fallbackColor = rawNode.color;
					}
				}
			}
		}

		const prev = this.lastResolved;
		const changed =
			prev.groupIndex !== targetGroupIndex ||
			prev.queryLabel !== queryLabel ||
			prev.color?.rgb !== fallbackColor?.rgb ||
			prev.color?.a !== fallbackColor?.a;

		this.lastResolved = {
			groupIndex: targetGroupIndex,
			color: fallbackColor,
			queryLabel,
		};

		if (changed) {
			this.emitChange();
		}

		if (!this.enabled) {
			return {
				enabled: false,
				targetGroupIndex: null,
				fallbackColor: null,
			};
		}

		return {
			enabled: true,
			targetGroupIndex: targetGroupIndex >= 0 ? targetGroupIndex : null,
			fallbackColor: targetGroupIndex >= 0 ? null : fallbackColor,
		};
	}
}
