import { App, Menu, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import { BetterGraphSettings, GraphColor, GraphPreset } from "../types";
import { FocusController } from "./FocusController";
import { GraphAdapter } from "./GraphAdapter";
import {
	ExcludedFoldersModal,
	IsolatedFoldersModal,
	RenamePresetModal,
	SavePresetModal,
} from "./Modals";
import { PresetManager } from "./PresetManager";

function graphColorToCss(color: GraphColor | null): string | null {
	if (!color) {
		return null;
	}
	const r = (color.rgb >> 16) & 0xff;
	const g = (color.rgb >> 8) & 0xff;
	const b = color.rgb & 0xff;
	const a = typeof color.a === "number" ? color.a : 1;
	return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * Floating one-click toolbar mounted inside Global Graph leaves.
 */
export class OverlayBarManager {
	private mounted = new Map<WorkspaceLeaf, HTMLElement>();

	constructor(
		private readonly app: App,
		private readonly getSettings: () => BetterGraphSettings,
		private readonly saveSettings: () => Promise<void>,
		private readonly adapter: GraphAdapter,
		private readonly presetManager: PresetManager,
		private readonly focusController: FocusController,
	) {}

	syncAllLeaves(): void {
		const show = this.getSettings().showOverlayBar;
		const activeLeaves = new Set(this.adapter.getGlobalGraphLeaves());

		// Clean up closed or non-graph leaves
		for (const [leaf, el] of this.mounted.entries()) {
			if (!activeLeaves.has(leaf) || !show) {
				el.remove();
				this.mounted.delete(leaf);
			}
		}

		if (!show) {
			return;
		}

		for (const leaf of activeLeaves) {
			this.ensureMounted(leaf);
		}
		this.renderAll();
	}

	private ensureMounted(leaf: WorkspaceLeaf): void {
		const viewContent = leaf.view?.containerEl?.querySelector(
			".view-content",
		) as HTMLElement | null;
		if (!viewContent) {
			return;
		}
		const existing = this.mounted.get(leaf);
		if (existing && existing.parentElement === viewContent) {
			return;
		}
		if (existing) {
			existing.remove();
		}

		const bar = viewContent.createDiv({ cls: "bettergraph-overlay" });
		this.mounted.set(leaf, bar);
	}

	renderAll(): void {
		if (!this.getSettings().showOverlayBar) {
			return;
		}
		for (const leaf of this.adapter.getGlobalGraphLeaves()) {
			this.ensureMounted(leaf);
		}
		for (const bar of this.mounted.values()) {
			this.renderBar(bar);
		}
	}

	private renderBar(bar: HTMLElement): void {
		const settings = this.getSettings();
		bar.empty();

		if (settings.overlayCollapsed) {
			bar.addClass("is-collapsed");
			const expandBtn = bar.createEl("button", {
				cls: "bettergraph-pill bettergraph-collapse-btn",
				attr: { "aria-label": "Expand BetterGraph bar" },
			});
			const iconSpan = expandBtn.createSpan({
				cls: "bettergraph-icon",
			});
			setIcon(iconSpan, "git-fork");
			expandBtn.createSpan({ text: "BetterGraph" });
			expandBtn.addEventListener("click", async () => {
				settings.overlayCollapsed = false;
				await this.saveSettings();
				this.renderAll();
			});
			return;
		}

		bar.removeClass("is-collapsed");

		const presets = this.presetManager.getPresets();
		const activePreset = this.presetManager.getActivePreset();

		// Preset pills group
		const presetsGroup = bar.createDiv({ cls: "bettergraph-group" });
		for (const preset of presets) {
			const pill = presetsGroup.createEl("button", {
				cls:
					preset.id === activePreset?.id
						? "bettergraph-pill is-active"
						: "bettergraph-pill",
				text: preset.name,
				attr: {
					"aria-label": `Switch to preset "${preset.name}" (right-click for options)`,
				},
			});
			pill.addEventListener("click", () => {
				void this.presetManager.activatePreset(preset.id);
			});
			pill.addEventListener("contextmenu", (evt) => {
				evt.preventDefault();
				this.openPresetContextMenu(evt, preset);
			});
		}

		// Save current as preset (+)
		const addBtn = presetsGroup.createEl("button", {
			cls: "bettergraph-icon-btn",
			attr: { "aria-label": "Save current graph view as preset" },
		});
		setIcon(addBtn, "plus");
		addBtn.addEventListener("click", () => {
			new SavePresetModal(
				this.app,
				this.presetManager,
				activePreset !== null,
			).open();
		});

		bar.createDiv({ cls: "bettergraph-divider" });

		// Exclusions button for active preset
		if (activePreset) {
			const exclCount = activePreset.excludedFolders.length;
			const exclBtn = bar.createEl("button", {
				cls:
					exclCount > 0
						? "bettergraph-pill is-tinted"
						: "bettergraph-pill",
				attr: {
					"aria-label": "Manage graph-only excluded folders for this preset",
				},
			});
			const iconEl = exclBtn.createSpan({ cls: "bettergraph-icon" });
			setIcon(iconEl, "folder-x");
			exclBtn.createSpan({
				text: exclCount > 0 ? `Excluded (${exclCount})` : "Exclusions",
			});
			exclBtn.addEventListener("click", () => {
				new ExcludedFoldersModal(
					this.app,
					activePreset,
					this.presetManager,
					settings.defaultExclusionMode,
				).open();
			});
		
			const isoCount = activePreset.isolatedFolders.length;
			const isoBtn = bar.createEl("button", {
				cls:
					isoCount > 0
						? "bettergraph-pill is-tinted"
						: "bettergraph-pill",
				attr: {
					"aria-label":
						"Isolate folders into their own clusters for this preset",
				},
			});
			const isoIconEl = isoBtn.createSpan({ cls: "bettergraph-icon" });
			setIcon(isoIconEl, "ungroup");
			isoBtn.createSpan({
				text: isoCount > 0 ? `Isolated (${isoCount})` : "Isolate",
			});
			isoBtn.addEventListener("click", () => {
				new IsolatedFoldersModal(
					this.app,
					activePreset,
					this.presetManager,
				).open();
			});
		}

		// Focus Mode toggle + Pin button
		const focusGroup = bar.createDiv({ cls: "bettergraph-group" });
		const focusEnabled = this.focusController.isEnabled();
		const focusInfo = this.focusController.getResolvedInfo();
		const focusBtn = focusGroup.createEl("button", {
			cls: focusEnabled
				? "bettergraph-pill is-active"
				: "bettergraph-pill",
			attr: {
				"aria-label":
					"Focus Mode: show only the color group containing the current note",
			},
		});

		const targetIcon = focusBtn.createSpan({ cls: "bettergraph-icon" });
		setIcon(targetIcon, "crosshair");

		if (focusInfo.color) {
			const dot = focusBtn.createSpan({ cls: "bettergraph-group-dot" });
			const cssColor = graphColorToCss(focusInfo.color);
			if (cssColor) {
				dot.style.backgroundColor = cssColor;
			}
		}

		let focusLabel = "Focus";
		if (focusEnabled && focusInfo.groupIndex < 0 && !focusInfo.color) {
			focusLabel = "Focus (no group)";
		}
		focusBtn.createSpan({ text: focusLabel });

		focusBtn.addEventListener("click", () => {
			this.focusController.toggleEnabled();
			this.adapter.refreshAllGlobalGraphs();
			this.renderAll();
		});

		if (focusEnabled) {
			const isPinned = this.focusController.isPinned();
			const pinBtn = focusGroup.createEl("button", {
				cls: isPinned
					? "bettergraph-icon-btn is-active"
					: "bettergraph-icon-btn",
				attr: {
					"aria-label": isPinned
						? "Unpin focused group"
						: "Pin current group",
				},
			});
			setIcon(pinBtn, "pin");
			pinBtn.addEventListener("click", () => {
				const pinned = this.focusController.togglePin();
				if (!pinned && !this.focusController.isPinned()) {
					// If it failed to pin because note has no group
					if (this.focusController.getResolvedInfo().groupIndex < 0) {
						new Notice(
							"Current note is not in any graph color group.",
						);
					}
				}
				this.adapter.refreshAllGlobalGraphs();
				this.renderAll();
			});
		}

		// Collapse button
		const collapseBtn = bar.createEl("button", {
			cls: "bettergraph-icon-btn",
			attr: { "aria-label": "Collapse BetterGraph bar" },
		});
		setIcon(collapseBtn, "chevron-up");
		collapseBtn.addEventListener("click", async () => {
			settings.overlayCollapsed = true;
			await this.saveSettings();
			this.renderAll();
		});
	}

	private openPresetContextMenu(evt: MouseEvent, preset: GraphPreset): void {
		const menu = new Menu();

		menu.addItem((item) =>
			item
				.setTitle("Update from current graph")
				.setIcon("save")
				.onClick(async () => {
					const ok = await this.presetManager.updatePresetFromCurrent(
						preset.id,
					);
					if (ok) {
						new Notice(`Updated preset "${preset.name}".`);
					}
				}),
		);

		menu.addItem((item) =>
			item
				.setTitle("Manage excluded folders...")
				.setIcon("folder-x")
				.onClick(() => {
					new ExcludedFoldersModal(
						this.app,
						preset,
						this.presetManager,
						this.getSettings().defaultExclusionMode,
					).open();
				}),
		);

		menu.addSeparator();

		menu.addItem((item) =>
			item
				.setTitle("Rename...")
				.setIcon("pencil")
				.onClick(() => {
					new RenamePresetModal(
						this.app,
						preset,
						this.presetManager,
					).open();
				}),
		);

		menu.addItem((item) =>
			item
				.setTitle("Duplicate")
				.setIcon("copy")
				.onClick(async () => {
					await this.presetManager.duplicatePreset(preset.id);
				}),
		);

		if (this.presetManager.getPresets().length > 1) {
			menu.addItem((item) =>
				item
					.setTitle("Delete")
					.setIcon("trash")
					.onClick(async () => {
						await this.presetManager.deletePreset(preset.id);
					}),
			);
		}

		menu.showAtMouseEvent(evt);
	}

	unmountAll(): void {
		for (const el of this.mounted.values()) {
			el.remove();
		}
		this.mounted.clear();
	}
}
