import { Editor, MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { FocusController } from "./graph/FocusController";
import {
	applyGraphFilters,
	resolveIsolationGroup,
} from "./graph/FilterPipeline";
import { GraphAdapter } from "./graph/GraphAdapter";
import {
	IsolationBridge,
	IsolationConfig,
	SimRenderer,
	optionsToForces,
} from "./graph/IsolationForce";
import { resolveGroupIndex } from "./graph/GroupMatcher";
import {
	ExcludedFoldersModal,
	IsolatedFoldersModal,
	PresetPickerModal,
	SavePresetModal,
} from "./graph/Modals";
import { OverlayBarManager } from "./graph/OverlayBar";
import { PresetManager } from "./graph/PresetManager";
import { BetterGraphSettingTab } from "./settings/SettingsTab";
import {
	createSilentLinkEditorExtension,
	refreshSilentLinksEffect,
} from "./silent-links/SilentLinkEditorExt";
import { SilentLinkIndex } from "./silent-links/SilentLinkIndex";
import { toggleSilentModifierInLine } from "./silent-links/SilentLinkParser";
import { createSilentLinkPostProcessor } from "./silent-links/SilentLinkPostProcessor";
import {
	BetterGraphSettings,
	DEFAULT_GRAPH_OPTIONS,
	DEFAULT_SETTINGS,
	RawGraphData,
} from "./types";

export default class BetterGraphPlugin extends Plugin {
	private bgSettings: BetterGraphSettings = { ...DEFAULT_SETTINGS };
	private silentLinkIndex!: SilentLinkIndex;
	private graphAdapter!: GraphAdapter;
	private isolationBridge = new IsolationBridge();
	private focusController!: FocusController;
	private presetManager!: PresetManager;
	private overlayBar!: OverlayBarManager;
	private metadataDebounceTimer: number | null = null;
	private dirtyFiles = new Set<TFile>();

	async onload(): Promise<void> {
		await this.loadSettings();

		this.silentLinkIndex = new SilentLinkIndex(
			this.app,
			() => this.bgSettings.silentLinkModifier,
		);
		this.graphAdapter = new GraphAdapter(this.app);
		this.focusController = new FocusController(
			this.app,
			this.graphAdapter,
		);
		this.presetManager = new PresetManager(
			() => this.bgSettings,
			() => this.saveSettings(),
			this.graphAdapter,
		);
		this.overlayBar = new OverlayBarManager(
			this.app,
			() => this.bgSettings,
			() => this.saveSettings(),
			this.graphAdapter,
			this.presetManager,
			this.focusController,
		);

		this.presetManager.onChange(() => {
			this.overlayBar.renderAll();
		});
		this.focusController.onChange(() => {
			this.overlayBar.renderAll();
		});

		// Silent links: Reading View & Live Preview
		this.registerMarkdownPostProcessor(
			createSilentLinkPostProcessor(() => this.bgSettings),
		);
		this.registerEditorExtension(
			createSilentLinkEditorExtension(this.app, () => this.bgSettings),
		);

		this.registerCommands();
		this.registerEditorMenu();
		this.registerEvents();

		this.addSettingTab(
			new BetterGraphSettingTab(
				this.app,
				this,
				() => this.bgSettings,
				() => this.saveSettings(),
				this.presetManager,
			),
		);

		this.app.workspace.onLayoutReady(() => {
			this.focusController.syncActiveFileFromWorkspace();
			this.silentLinkIndex.rebuildAll();
			this.attachToOpenGlobalGraphs();
		});
	}

	onunload(): void {
		if (this.metadataDebounceTimer !== null) {
			window.clearTimeout(this.metadataDebounceTimer);
			this.metadataDebounceTimer = null;
		}
		this.overlayBar.unmountAll();
		this.isolationBridge.unload();
		this.graphAdapter.unloadAll();
	}

	private async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Partial<BetterGraphSettings> | null;
		this.bgSettings = {
			...DEFAULT_SETTINGS,
			...(loaded ?? {}),
			presets: Array.isArray(loaded?.presets)
				? loaded!.presets.map((p) => ({
						...p,
						excludedFolders: Array.isArray(p.excludedFolders)
							? p.excludedFolders
							: [],
						hideSilentLinks:
							typeof p.hideSilentLinks === "boolean"
								? p.hideSilentLinks
								: true,
						isolatedFolders: Array.isArray(p.isolatedFolders)
							? p.isolatedFolders.filter(
									(f): f is string => typeof f === "string",
								)
							: [],
					}))
				: [],
		};
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.bgSettings);
	}

	syncOverlayBars(): void {
		this.overlayBar.syncAllLeaves();
	}

	refreshGlobalGraphs(): void {
		this.graphAdapter.refreshAllGlobalGraphs();
	}

	handleSilentLinkSettingsChanged(): void {
		this.silentLinkIndex.rebuildAll();
		this.refreshLivePreviewEditors();
		this.graphAdapter.refreshAllGlobalGraphs();
	}

	private refreshLivePreviewEditors(): void {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) {
				continue;
			}
			const cm = (
				view.editor as unknown as {
					cm?: { dispatch?: (spec: unknown) => void };
				}
			)?.cm;
			if (cm && typeof cm.dispatch === "function") {
				cm.dispatch({ effects: refreshSilentLinksEffect.of(null) });
			}
		}
	}

	private registerCommands(): void {
		this.addCommand({
			id: "toggle-silent-link",
			name: "Toggle silent link under cursor",
			editorCallback: (editor: Editor) => {
				this.toggleSilentLinkAtCursor(editor);
			},
		});

		this.addCommand({
			id: "toggle-focus-mode",
			name: "Toggle Focus Mode (current note's group)",
			callback: () => {
				const enabled = this.focusController.toggleEnabled();
				this.graphAdapter.refreshAllGlobalGraphs();
				this.overlayBar.renderAll();
				new Notice(
					enabled
						? "BetterGraph Focus Mode enabled"
						: "BetterGraph Focus Mode disabled",
				);
			},
		});

		this.addCommand({
			id: "toggle-focus-pin",
			name: "Pin / unpin focused group",
			checkCallback: (checking) => {
				if (!this.focusController.isEnabled()) {
					return false;
				}
				if (!checking) {
					const pinned = this.focusController.togglePin();
					this.graphAdapter.refreshAllGlobalGraphs();
					this.overlayBar.renderAll();
					new Notice(
						pinned
							? "Pinned focused group"
							: "Unpinned focused group",
					);
				}
				return true;
			},
		});

		this.addCommand({
			id: "switch-preset-modal",
			name: "Switch Global Graph preset...",
			callback: () => {
				if (this.presetManager.getPresets().length === 0) {
					new Notice(
						"No presets saved yet. Open Global Graph View first.",
					);
					return;
				}
				new PresetPickerModal(this.app, this.presetManager).open();
			},
		});

		this.addCommand({
			id: "cycle-next-preset",
			name: "Cycle to next Global Graph preset",
			callback: async () => {
				const next = await this.presetManager.cycleNextPreset();
				if (next) {
					new Notice(`Switched to graph preset "${next.name}".`);
				}
			},
		});

		this.addCommand({
			id: "save-current-preset",
			name: "Save current Global Graph as preset",
			callback: () => {
				new SavePresetModal(
					this.app,
					this.presetManager,
					this.presetManager.getActivePreset() !== null,
				).open();
			},
		});

		this.addCommand({
			id: "manage-excluded-folders",
			name: "Manage excluded folders for active preset",
			callback: () => {
				const active = this.presetManager.getActivePreset();
				if (!active) {
					new Notice(
						"No active preset yet. Open Global Graph View first.",
					);
					return;
				}
				new ExcludedFoldersModal(
					this.app,
					active,
					this.presetManager,
					this.bgSettings.defaultExclusionMode,
				).open();
			},
		});

		this.addCommand({
			id: "manage-isolated-folders",
			name: "Manage isolated folders for active preset",
			callback: () => {
				const active = this.presetManager.getActivePreset();
				if (!active) {
					new Notice(
						"No active preset yet. Open Global Graph View first.",
					);
					return;
				}
				new IsolatedFoldersModal(
					this.app,
					active,
					this.presetManager,
				).open();
			},
		});

		for (let slot = 1; slot <= 5; slot++) {
			this.addCommand({
				id: `switch-preset-slot-${slot}`,
				name: `Switch to Global Graph preset ${slot}`,
				checkCallback: (checking) => {
					const presets = this.presetManager.getPresets();
					const target = presets[slot - 1];
					if (!target) {
						return false;
					}
					if (!checking) {
						void this.presetManager.activatePreset(target.id);
					}
					return true;
				},
			});
		}
	}

	private registerEditorMenu(): void {
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor) => {
				const cursor = editor.getCursor();
				const lineText = editor.getLine(cursor.line);
				const probe = toggleSilentModifierInLine(
					lineText,
					cursor.ch,
					this.bgSettings.silentLinkModifier,
				);
				if (!probe.changed) {
					return;
				}

				const makingSilent =
					probe.updatedLine.length > lineText.length;
				menu.addItem((item) =>
					item
						.setTitle(
							makingSilent
								? "Make link silent (hide from Graph)"
								: "Make link visible in Graph",
						)
						.setIcon(makingSilent ? "eye-off" : "eye")
						.onClick(() => {
							this.toggleSilentLinkAtCursor(editor);
						}),
				);
			}),
		);
	}

	private toggleSilentLinkAtCursor(editor: Editor): void {
		const cursor = editor.getCursor();
		const lineText = editor.getLine(cursor.line);
		const result = toggleSilentModifierInLine(
			lineText,
			cursor.ch,
			this.bgSettings.silentLinkModifier,
		);
		if (!result.changed) {
			new Notice("Place cursor inside a wikilink to toggle silent mode.");
			return;
		}
		editor.replaceRange(
			result.updatedLine,
			{ line: cursor.line, ch: 0 },
			{ line: cursor.line, ch: lineText.length },
		);
		editor.setCursor({ line: cursor.line, ch: result.newCursorCh });
	}

	private registerEvents(): void {
		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.attachToOpenGlobalGraphs();
			}),
		);

		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				const changed = this.focusController.handleFileOpen(file);
				if (
					changed &&
					this.focusController.isEnabled() &&
					!this.focusController.isPinned()
				) {
					this.graphAdapter.refreshAllGlobalGraphs();
				}
			}),
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				const changed =
					this.focusController.handleActiveLeafChange(leaf);
				if (
					changed &&
					this.focusController.isEnabled() &&
					!this.focusController.isPinned()
				) {
					this.graphAdapter.refreshAllGlobalGraphs();
				}
			}),
		);

		this.registerEvent(
			this.app.metadataCache.on("resolved", () => {
				this.silentLinkIndex.rebuildAll();
				this.graphAdapter.refreshAllGlobalGraphs();
			}),
		);

		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				this.dirtyFiles.add(file);
				if (this.metadataDebounceTimer !== null) {
					window.clearTimeout(this.metadataDebounceTimer);
				}
				this.metadataDebounceTimer = window.setTimeout(() => {
					this.metadataDebounceTimer = null;
					let anyChanged = false;
					for (const dirty of this.dirtyFiles) {
						if (this.silentLinkIndex.updateFile(dirty)) {
							anyChanged = true;
						}
					}
					this.dirtyFiles.clear();
					if (anyChanged || this.focusController.isEnabled()) {
						this.graphAdapter.refreshAllGlobalGraphs();
					}
				}, 150);
			}),
		);

		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (
					file instanceof TFile &&
					this.silentLinkIndex.removeFile(file.path)
				) {
					this.graphAdapter.refreshAllGlobalGraphs();
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (
					file instanceof TFile &&
					this.silentLinkIndex.renameFile(oldPath, file)
				) {
					this.graphAdapter.refreshAllGlobalGraphs();
				}
			}),
		);
	}

	private attachToOpenGlobalGraphs(): void {
		const leaves = this.graphAdapter.getGlobalGraphLeaves();
		for (const leaf of leaves) {
			const newlyPatched = this.graphAdapter.patchLeafRenderer(
				leaf,
				(targetLeaf, rawData) =>
					this.filterGraphData(targetLeaf, rawData),
			);

			if (newlyPatched) {
				if (this.bgSettings.presets.length === 0) {
					void this.presetManager.ensureDefaultPreset(leaf).then(() => {
						this.graphAdapter.triggerRender(leaf);
						this.overlayBar.syncAllLeaves();
					});
				} else {
					const active = this.presetManager.getActivePreset();
					if (active) {
						this.graphAdapter.applyOptions(
							leaf,
							active.nativeOptions,
						);
					} else {
						this.graphAdapter.triggerRender(leaf);
					}
				}
			}
		}

		this.overlayBar.syncAllLeaves();
	}

	private filterGraphData(
		leaf: WorkspaceLeaf,
		rawData: RawGraphData,
	): RawGraphData {
		const activePreset = this.presetManager.getActivePreset();
		const liveOptions =
			this.graphAdapter.captureOptions(leaf) ??
			activePreset?.nativeOptions ??
			DEFAULT_GRAPH_OPTIONS;
		const colorGroups = liveOptions.colorGroups ?? [];

		const focusFilter = this.focusController.resolveForRender(
			colorGroups,
			rawData,
		);

		const groupIndexCache = new Map<string, number>();
		const resolveNodeGroupIndex = (nodeId: string): number => {
			const cached = groupIndexCache.get(nodeId);
			if (cached !== undefined) {
				return cached;
			}
			const meta = this.graphAdapter.buildNoteMetadata(nodeId);
			const idx = meta ? resolveGroupIndex(meta, colorGroups) : -1;
			groupIndexCache.set(nodeId, idx);
			return idx;
		};

		const isolatedFolders = activePreset?.isolatedFolders ?? [];
		const filtered = applyGraphFilters(rawData, {
			excludedFolders: activePreset?.excludedFolders ?? [],
			hideSilentLinks: activePreset?.hideSilentLinks ?? true,
			silentEdges: this.silentLinkIndex.getSilentEdges(),
			focusFilter,
			resolveNodeGroupIndex,
			isolatedFolders,
			keepIsolatedCrossLinks: this.bgSettings.showIsolatedCrossLinks,
		});

		this.syncIsolation(leaf, filtered, isolatedFolders);
		return filtered;
	}

	/**
	 * Tells the leaf's simulation which nodes belong to which isolated cluster.
	 * The custom simulation worker is only brought in once a preset actually
	 * isolates something; until then Obsidian's native worker is untouched.
	 */
	private syncIsolation(
		leaf: WorkspaceLeaf,
		data: RawGraphData,
		isolatedFolders: string[],
	): void {
		const renderer = this.graphAdapter.getRenderer(leaf) as
			| SimRenderer
			| null;
		if (!renderer) {
			return;
		}

		let config: IsolationConfig | null = null;
		if (isolatedFolders.length > 0) {
			const groups: Record<string, number> = {};
			for (const nodeId of Object.keys(data.nodes)) {
				const g = resolveIsolationGroup(nodeId, isolatedFolders);
				if (g > 0) {
					groups[nodeId] = g;
				}
			}
			const spacing = Math.max(0, this.bgSettings.isolationSpacing);
			config = {
				groups,
				groupCount: isolatedFolders.length,
				spacing,
				key: JSON.stringify([isolatedFolders, spacing]),
			};
		}

		this.isolationBridge.configure(renderer, config);
		if (config) {
			this.isolationBridge.attach(renderer, () =>
				optionsToForces(
					this.graphAdapter.captureOptions(leaf) ??
						this.presetManager.getActivePreset()?.nativeOptions ??
						DEFAULT_GRAPH_OPTIONS,
				),
			);
		}
	}
}
