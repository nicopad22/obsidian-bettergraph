import { App, TFile, WorkspaceLeaf, getAllTags } from "obsidian";
import { around } from "monkey-around";
import {
	DEFAULT_GRAPH_OPTIONS,
	GraphOptions,
	NoteMetadata,
	RawGraphData,
} from "../types";

export interface InternalGraphDataEngine {
	options?: GraphOptions;
	getOptions?: () => GraphOptions;
	setOptions?: (options: GraphOptions) => void;
	render?: () => void;
}

export interface InternalGraphRenderer {
	setData?: (data: RawGraphData) => unknown;
}

export interface InternalGraphView {
	getViewType?: () => string;
	dataEngine?: InternalGraphDataEngine;
	renderer?: InternalGraphRenderer;
}

export function cloneGraphOptions(options: GraphOptions): GraphOptions {
	return {
		...options,
		colorGroups: Array.isArray(options.colorGroups)
			? options.colorGroups.map((g) => ({
					query: g.query,
					color: { a: g.color?.a ?? 1, rgb: g.color?.rgb ?? 0 },
				}))
			: [],
	};
}

/**
 * Isolated facade over Obsidian's undocumented Global Graph View internals
 * (`view.dataEngine` and `view.renderer`).
 */
export class GraphAdapter {
	private patchedRenderers = new WeakSet<object>();
	private uninstallers: Array<() => void> = [];

	constructor(private readonly app: App) {}

	getGlobalGraphLeaves(): WorkspaceLeaf[] {
		return this.app.workspace.getLeavesOfType("graph");
	}

	getFirstGlobalGraphLeaf(): WorkspaceLeaf | null {
		const leaves = this.getGlobalGraphLeaves();
		return leaves.length > 0 ? leaves[0] : null;
	}

	private getInternalView(leaf: WorkspaceLeaf): InternalGraphView | null {
		const view = leaf.view as unknown as InternalGraphView | undefined;
		if (!view) {
			return null;
		}
		if (
			typeof view.getViewType === "function" &&
			view.getViewType() !== "graph"
		) {
			return null;
		}
		return view;
	}

	captureOptions(leaf: WorkspaceLeaf): GraphOptions | null {
		const view = this.getInternalView(leaf);
		const engine = view?.dataEngine;
		if (!engine) {
			return null;
		}
		try {
			const raw =
				typeof engine.getOptions === "function"
					? engine.getOptions()
					: engine.options;
			if (!raw || typeof raw !== "object") {
				return null;
			}
			return cloneGraphOptions({ ...DEFAULT_GRAPH_OPTIONS, ...raw });
		} catch (err) {
			console.warn("[BetterGraph] Failed to capture graph options:", err);
			return null;
		}
	}

	applyOptions(leaf: WorkspaceLeaf, options: GraphOptions): boolean {
		const view = this.getInternalView(leaf);
		const engine = view?.dataEngine;
		if (!engine) {
			return false;
		}
		const cloned = cloneGraphOptions(options);
		try {
			if (typeof engine.setOptions === "function") {
				engine.setOptions(cloned);
			} else {
				engine.options = cloned;
			}
			if (typeof engine.render === "function") {
				engine.render();
			}
			return true;
		} catch (err) {
			console.warn("[BetterGraph] Failed to apply graph options:", err);
			return false;
		}
	}

	/** The view's internal graph renderer (owns the simulation worker). */
	getRenderer(leaf: WorkspaceLeaf): InternalGraphRenderer | null {
		return this.getInternalView(leaf)?.renderer ?? null;
	}

	triggerRender(leaf: WorkspaceLeaf): boolean {
		const view = this.getInternalView(leaf);
		const engine = view?.dataEngine;
		if (!engine || typeof engine.render !== "function") {
			return false;
		}
		try {
			engine.render();
			return true;
		} catch (err) {
			console.warn("[BetterGraph] Failed to render graph:", err);
			return false;
		}
	}

	refreshAllGlobalGraphs(): void {
		for (const leaf of this.getGlobalGraphLeaves()) {
			this.triggerRender(leaf);
		}
	}

	/**
	 * Patches `renderer.setData` once per renderer instance via `monkey-around`.
	 */
	patchLeafRenderer(
		leaf: WorkspaceLeaf,
		filterData: (leaf: WorkspaceLeaf, data: RawGraphData) => RawGraphData,
	): boolean {
		const view = this.getInternalView(leaf);
		const renderer = view?.renderer;
		if (!renderer || typeof renderer.setData !== "function") {
			return false;
		}
		if (this.patchedRenderers.has(renderer)) {
			return false;
		}

		const patchable = renderer as {
			setData: (data: RawGraphData) => unknown;
		};
		this.patchedRenderers.add(renderer);
		const uninstaller = around(patchable, {
			setData(next) {
				return function (
					this: InternalGraphRenderer,
					data: RawGraphData,
				) {
					let filtered = data;
					try {
						if (data && typeof data === "object" && data.nodes) {
							filtered = filterData(leaf, data);
						}
					} catch (err) {
						console.error(
							"[BetterGraph] Error inside graph filter pipeline:",
							err,
						);
						filtered = data;
					}
					return next.call(this, filtered);
				};
			},
		});

		this.uninstallers.push(uninstaller);
		return true;
	}

	buildNoteMetadata(filePath: string): NoteMetadata | null {
		const abstract = this.app.vault.getAbstractFileByPath(filePath);
		if (!(abstract instanceof TFile)) {
			return null;
		}
		const cache = this.app.metadataCache.getFileCache(abstract);
		const tags = cache ? (getAllTags(cache) ?? []) : [];
		return {
			path: abstract.path,
			basename: abstract.basename,
			name: abstract.name,
			tags,
			frontmatter: cache?.frontmatter
				? { ...cache.frontmatter }
				: undefined,
		};
	}

	unloadAll(): void {
		for (const uninstall of this.uninstallers) {
			try {
				uninstall();
			} catch {
				// Ignore cleanup errors on unload
			}
		}
		this.uninstallers = [];
		this.patchedRenderers = new WeakSet<object>();
	}
}
