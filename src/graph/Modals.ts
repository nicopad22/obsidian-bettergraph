import {
	App,
	FuzzySuggestModal,
	Modal,
	Notice,
	Setting,
} from "obsidian";
import {
	FolderExclusionMode,
	FolderExclusionRule,
	GraphPreset,
} from "../types";
import { normalizeFolderPath } from "./FilterPipeline";
import { FolderSuggest } from "../settings/FolderSuggest";
import { PresetManager } from "./PresetManager";

export class SavePresetModal extends Modal {
	private name = "";
	private copyExclusions = true;

	constructor(
		app: App,
		private readonly presetManager: PresetManager,
		private readonly hasActivePreset: boolean,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h3", { text: "Save Global Graph Preset" });

		new Setting(contentEl)
			.setName("Preset name")
			.setDesc("Captures all current Global Graph filters, color groups, display, and forces.")
			.addText((text) => {
				text.setPlaceholder("e.g. Projects, Research, Clean View");
				text.onChange((value) => {
					this.name = value;
				});
				setTimeout(() => text.inputEl.focus(), 10);
				text.inputEl.addEventListener("keydown", (e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						void this.submit();
					}
				});
			});

		if (this.hasActivePreset) {
			new Setting(contentEl)
				.setName("Copy excluded folders from active preset")
				.addToggle((toggle) => {
					toggle.setValue(this.copyExclusions);
					toggle.onChange((val) => {
						this.copyExclusions = val;
					});
				});
		}

		new Setting(contentEl).addButton((btn) =>
			btn
				.setButtonText("Save Preset")
				.setCta()
				.onClick(() => {
					void this.submit();
				}),
		);
	}

	private async submit(): Promise<void> {
		const trimmed = this.name.trim();
		if (!trimmed) {
			new Notice("Please enter a preset name.");
			return;
		}
		const created = await this.presetManager.saveCurrentAsPreset(
			trimmed,
			this.copyExclusions,
		);
		new Notice(`Saved graph preset "${created.name}".`);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class RenamePresetModal extends Modal {
	private name: string;

	constructor(
		app: App,
		private readonly preset: GraphPreset,
		private readonly presetManager: PresetManager,
	) {
		super(app);
		this.name = preset.name;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h3", { text: "Rename Preset" });

		new Setting(contentEl).setName("Preset name").addText((text) => {
			text.setValue(this.name);
			text.onChange((val) => {
				this.name = val;
			});
			setTimeout(() => {
				text.inputEl.focus();
				text.inputEl.select();
			}, 10);
			text.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					void this.submit();
				}
			});
		});

		new Setting(contentEl).addButton((btn) =>
			btn
				.setButtonText("Rename")
				.setCta()
				.onClick(() => {
					void this.submit();
				}),
		);
	}

	private async submit(): Promise<void> {
		const trimmed = this.name.trim();
		if (!trimmed) {
			new Notice("Preset name cannot be empty.");
			return;
		}
		await this.presetManager.renamePreset(this.preset.id, trimmed);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class ExcludedFoldersModal extends Modal {
	private newFolderPath = "";
	private newFolderMode: FolderExclusionMode;
	private rules: FolderExclusionRule[];
	private hideSilentLinks: boolean;

	constructor(
		app: App,
		private readonly preset: GraphPreset,
		private readonly presetManager: PresetManager,
		defaultMode: FolderExclusionMode,
	) {
		super(app);
		this.newFolderMode = defaultMode;
		this.rules = preset.excludedFolders.map((r) => ({ ...r }));
		this.hideSilentLinks = preset.hideSilentLinks;
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("bettergraph-exclusions-modal");

		contentEl.createEl("h3", {
			text: `Graph Exclusions — ${this.preset.name}`,
		});
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "Only affects the Global Graph View. Search, Quick Switcher, and Backlinks are unaffected.",
		});

		new Setting(contentEl)
			.setName("Hide silent links in this preset")
			.setDesc(
				"Hides edges from [[Note|*]] and [[Note|*Alias]] links while keeping notes clickable and visible in Backlinks.",
			)
			.addToggle((toggle) => {
				toggle.setValue(this.hideSilentLinks);
				toggle.onChange(async (val) => {
					this.hideSilentLinks = val;
					await this.presetManager.setPresetHideSilentLinks(
						this.preset.id,
						val,
					);
				});
			});

		let pathInputEl: HTMLInputElement | null = null;
		const addSetting = new Setting(contentEl)
			.setName("Exclude folder")
			.setDesc("Choose a folder and whether to hide only its connections or both nodes and connections.");

		addSetting.addText((text) => {
			pathInputEl = text.inputEl;
			text.setPlaceholder("Folder path (e.g. Daily Notes)");
			text.setValue(this.newFolderPath);
			text.onChange((val) => {
				this.newFolderPath = val;
			});
			new FolderSuggest(this.app, text.inputEl, (picked) => {
				this.newFolderPath = picked;
			});
			text.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					void this.addRule();
				}
			});
		});

		addSetting.addDropdown((dd) => {
			dd.addOption("connections-only", "Connections only");
			dd.addOption("nodes-and-connections", "Nodes & connections");
			dd.setValue(this.newFolderMode);
			dd.onChange((val) => {
				this.newFolderMode = val as FolderExclusionMode;
			});
		});

		addSetting.addButton((btn) =>
			btn
				.setButtonText("Add")
				.setCta()
				.onClick(() => {
					void this.addRule();
					pathInputEl?.focus();
				}),
		);

		const listEl = contentEl.createDiv({
			cls: "bettergraph-exclusions-list",
		});

		if (this.rules.length === 0) {
			listEl.createEl("p", {
				cls: "bettergraph-empty-note",
				text: "No excluded folders configured for this preset.",
			});
			return;
		}

		for (let i = 0; i < this.rules.length; i++) {
			const rule = this.rules[i];
			new Setting(listEl)
				.setName(rule.path)
				.addDropdown((dd) => {
					dd.addOption("connections-only", "Connections only");
					dd.addOption(
						"nodes-and-connections",
						"Nodes & connections",
					);
					dd.setValue(rule.mode);
					dd.onChange(async (val) => {
						rule.mode = val as FolderExclusionMode;
						await this.persistRules();
					});
				})
				.addExtraButton((btn) =>
					btn
						.setIcon("trash")
						.setTooltip("Remove folder exclusion")
						.onClick(async () => {
							this.rules.splice(i, 1);
							await this.persistRules();
							this.render();
						}),
				);
		}
	}

	private async addRule(): Promise<void> {
		const norm = normalizeFolderPath(this.newFolderPath);
		if (!norm) {
			new Notice("Enter a valid folder path.");
			return;
		}
		const existing = this.rules.find((r) => r.path === norm);
		if (existing) {
			existing.mode = this.newFolderMode;
		} else {
			this.rules.push({ path: norm, mode: this.newFolderMode });
		}
		this.newFolderPath = "";
		await this.persistRules();
		this.render();
	}

	private async persistRules(): Promise<void> {
		await this.presetManager.updatePresetExclusions(
			this.preset.id,
			this.rules,
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class IsolatedFoldersModal extends Modal {
	private newFolderPath = "";
	private folders: string[];

	constructor(
		app: App,
		private readonly preset: GraphPreset,
		private readonly presetManager: PresetManager,
	) {
		super(app);
		this.folders = [...preset.isolatedFolders];
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("bettergraph-exclusions-modal");

		contentEl.createEl("h3", {
			text: `Isolated Folders — ${this.preset.name}`,
		});
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "Each isolated folder becomes its own cluster: its notes keep their colors and links inside the folder, but feel no attraction to anything outside it and are pushed apart from every other cluster. Everything not isolated stays together as one normal cluster.",
		});

		let pathInputEl: HTMLInputElement | null = null;
		const addSetting = new Setting(contentEl)
			.setName("Isolate folder")
			.setDesc("Subfolders belong to the folder unless they are isolated themselves.");

		addSetting.addText((text) => {
			pathInputEl = text.inputEl;
			text.setPlaceholder("Folder path (e.g. personal/AI-Brain)");
			text.setValue(this.newFolderPath);
			text.onChange((val) => {
				this.newFolderPath = val;
			});
			new FolderSuggest(this.app, text.inputEl, (picked) => {
				this.newFolderPath = picked;
			});
			text.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					void this.addFolder();
				}
			});
		});

		addSetting.addButton((btn) =>
			btn
				.setButtonText("Add")
				.setCta()
				.onClick(() => {
					void this.addFolder();
					pathInputEl?.focus();
				}),
		);

		const listEl = contentEl.createDiv({
			cls: "bettergraph-exclusions-list",
		});

		if (this.folders.length === 0) {
			listEl.createEl("p", {
				cls: "bettergraph-empty-note",
				text: "No isolated folders configured for this preset.",
			});
			return;
		}

		for (let i = 0; i < this.folders.length; i++) {
			new Setting(listEl).setName(this.folders[i]).addExtraButton((btn) =>
				btn
					.setIcon("trash")
					.setTooltip("Stop isolating this folder")
					.onClick(async () => {
						this.folders.splice(i, 1);
						await this.persist();
						this.render();
					}),
			);
		}
	}

	private async addFolder(): Promise<void> {
		const norm = normalizeFolderPath(this.newFolderPath);
		if (!norm) {
			new Notice("Enter a valid folder path.");
			return;
		}
		if (!this.folders.includes(norm)) {
			this.folders.push(norm);
		}
		this.newFolderPath = "";
		await this.persist();
		this.render();
	}

	private async persist(): Promise<void> {
		await this.presetManager.updatePresetIsolatedFolders(
			this.preset.id,
			this.folders,
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class PresetPickerModal extends FuzzySuggestModal<GraphPreset> {
	constructor(
		app: App,
		private readonly presetManager: PresetManager,
	) {
		super(app);
		this.setPlaceholder("Switch Global Graph preset...");
	}

	getItems(): GraphPreset[] {
		return this.presetManager.getPresets();
	}

	getItemText(item: GraphPreset): string {
		const activeId = this.presetManager.getActivePreset()?.id;
		const suffix = item.id === activeId ? " (active)" : "";
		return `${item.name}${suffix}`;
	}

	onChooseItem(item: GraphPreset): void {
		void this.presetManager.activatePreset(item.id);
	}
}
