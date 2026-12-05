import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { BetterGraphSettings, FolderExclusionMode } from "../types";
import {
	ExcludedFoldersModal,
	RenamePresetModal,
	SavePresetModal,
} from "../graph/Modals";
import { PresetManager } from "../graph/PresetManager";
import type BetterGraphPlugin from "../main";

export class BetterGraphSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: BetterGraphPlugin,
		private readonly getSettings: () => BetterGraphSettings,
		private readonly saveSettings: () => Promise<void>,
		private readonly presetManager: PresetManager,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const settings = this.getSettings();
		containerEl.empty();

		containerEl.createEl("h2", { text: "BetterGraph Settings" });

		// --- Silent Links ---
		containerEl.createEl("h3", { text: "Silent Wikilinks" });

		new Setting(containerEl)
			.setName("Silent link modifier")
			.setDesc(
				'Prefix inside wikilink alias that hides the edge from Global Graph View (e.g. [[Note|*]] or [[Note|*Alias]]). Links stay clickable and visible in Backlinks.',
			)
			.addText((text) => {
				text.setPlaceholder("*");
				text.setValue(settings.silentLinkModifier);
				text.onChange(async (val) => {
					const trimmed = val.trim();
					if (!trimmed) {
						return;
					}
					settings.silentLinkModifier = trimmed;
					await this.saveSettings();
					this.plugin.handleSilentLinkSettingsChanged();
				});
			});

		new Setting(containerEl)
			.setName("Subtle visual cue on silent links")
			.setDesc(
				"Adds a subtle dotted underline in Reading View and Live Preview so you can tell silent links apart.",
			)
			.addToggle((toggle) => {
				toggle.setValue(settings.styleSilentLinks);
				toggle.onChange(async (val) => {
					settings.styleSilentLinks = val;
					await this.saveSettings();
					this.plugin.handleSilentLinkSettingsChanged();
				});
			});

		// --- Graph Overlay & Exclusions ---
		containerEl.createEl("h3", { text: "Global Graph & Exclusions" });

		new Setting(containerEl)
			.setName("Show floating overlay bar in Global Graph")
			.setDesc(
				"Displays one-click preset pills, folder exclusions, and Focus Mode toggle inside the Global Graph View.",
			)
			.addToggle((toggle) => {
				toggle.setValue(settings.showOverlayBar);
				toggle.onChange(async (val) => {
					settings.showOverlayBar = val;
					await this.saveSettings();
					this.plugin.syncOverlayBars();
				});
			});

		new Setting(containerEl)
			.setName("Default folder exclusion mode")
			.setDesc(
				"Default behavior when adding a new folder exclusion to a preset.",
			)
			.addDropdown((dd) => {
				dd.addOption("connections-only", "Connections only (keep nodes)");
				dd.addOption(
					"nodes-and-connections",
					"Nodes & connections (hide completely)",
				);
				dd.setValue(settings.defaultExclusionMode);
				dd.onChange(async (val) => {
					settings.defaultExclusionMode = val as FolderExclusionMode;
					await this.saveSettings();
				});
			});

		// --- Presets ---
		const presetsHeader = new Setting(containerEl)
			.setName("Global Graph Presets")
			.setDesc(
				"Each preset stores all native Global Graph settings (filters, color groups, display, forces) plus its own graph-only excluded folders.",
			)
			.addButton((btn) =>
				btn
					.setButtonText("Save current graph as preset")
					.setCta()
					.onClick(() => {
						const modal = new SavePresetModal(
							this.app,
							this.presetManager,
							this.presetManager.getActivePreset() !== null,
						);
						modal.onClose = () => this.display();
						modal.open();
					}),
			);
		presetsHeader.settingEl.addClass("bettergraph-presets-header");

		const presets = this.presetManager.getPresets();
		const activeId = this.presetManager.getActivePreset()?.id;

		if (presets.length === 0) {
			containerEl.createEl("p", {
				cls: "bettergraph-empty-note",
				text: "Open Global Graph View once (or click 'Save current graph as preset') to create your first preset.",
			});
			return;
		}

		for (const preset of presets) {
			const isActive = preset.id === activeId;
			const exclCount = preset.excludedFolders.length;
			const groupCount = preset.nativeOptions.colorGroups?.length ?? 0;

			const row = new Setting(containerEl)
				.setName(isActive ? `${preset.name} (Active)` : preset.name)
				.setDesc(
					`${exclCount} excluded folder(s) · ${groupCount} color group(s) · Silent links ${preset.hideSilentLinks ? "hidden" : "shown"}`,
				);

			if (!isActive) {
				row.addButton((btn) =>
					btn.setButtonText("Activate").onClick(async () => {
						await this.presetManager.activatePreset(preset.id);
						this.display();
					}),
				);
			}

			row.addExtraButton((btn) =>
				btn
					.setIcon("folder-x")
					.setTooltip("Edit excluded folders")
					.onClick(() => {
						const modal = new ExcludedFoldersModal(
							this.app,
							preset,
							this.presetManager,
							settings.defaultExclusionMode,
						);
						modal.onClose = () => this.display();
						modal.open();
					}),
			);

			row.addExtraButton((btn) =>
				btn
					.setIcon("save")
					.setTooltip("Overwrite with current open Global Graph")
					.onClick(async () => {
						const ok =
							await this.presetManager.updatePresetFromCurrent(
								preset.id,
							);
						if (ok) {
							new Notice(`Updated preset "${preset.name}".`);
							this.display();
						} else {
							new Notice(
								"Open a Global Graph View first to capture its settings.",
							);
						}
					}),
			);

			row.addExtraButton((btn) =>
				btn
					.setIcon("pencil")
					.setTooltip("Rename preset")
					.onClick(() => {
						const modal = new RenamePresetModal(
							this.app,
							preset,
							this.presetManager,
						);
						modal.onClose = () => this.display();
						modal.open();
					}),
			);

			row.addExtraButton((btn) =>
				btn
					.setIcon("copy")
					.setTooltip("Duplicate preset")
					.onClick(async () => {
						await this.presetManager.duplicatePreset(preset.id);
						this.display();
					}),
			);

			if (presets.length > 1) {
				row.addExtraButton((btn) =>
					btn
						.setIcon("trash")
						.setTooltip("Delete preset")
						.onClick(async () => {
							await this.presetManager.deletePreset(preset.id);
							this.display();
						}),
				);
			}
		}
	}
}
