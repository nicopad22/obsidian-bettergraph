import { WorkspaceLeaf } from "obsidian";
import {
	BetterGraphSettings,
	DEFAULT_GRAPH_OPTIONS,
	FolderExclusionRule,
	GraphOptions,
	GraphPreset,
} from "../types";
import { normalizeFolderPath } from "./FilterPipeline";
import { GraphAdapter, cloneGraphOptions } from "./GraphAdapter";

function generatePresetId(name: string, existing: GraphPreset[]): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "preset";
	const ids = new Set(existing.map((p) => p.id));
	if (!ids.has(base)) {
		return base;
	}
	let n = 2;
	while (ids.has(`${base}-${n}`)) {
		n++;
	}
	return `${base}-${n}`;
}

export class PresetManager {
	private listeners = new Set<() => void>();

	constructor(
		private readonly getSettings: () => BetterGraphSettings,
		private readonly saveSettings: () => Promise<void>,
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

	getPresets(): GraphPreset[] {
		return this.getSettings().presets;
	}

	getActivePreset(): GraphPreset | null {
		const settings = this.getSettings();
		if (settings.presets.length === 0) {
			return null;
		}
		const found = settings.presets.find(
			(p) => p.id === settings.activePresetId,
		);
		return found ?? settings.presets[0];
	}

	async ensureDefaultPreset(leaf?: WorkspaceLeaf): Promise<GraphPreset> {
		const settings = this.getSettings();
		if (settings.presets.length > 0) {
			if (!settings.activePresetId) {
				settings.activePresetId = settings.presets[0].id;
				await this.saveSettings();
			}
			return this.getActivePreset()!;
		}

		const targetLeaf = leaf ?? this.adapter.getFirstGlobalGraphLeaf();
		const captured = targetLeaf
			? this.adapter.captureOptions(targetLeaf)
			: null;
		const preset: GraphPreset = {
			id: "default",
			name: "Default",
			nativeOptions: cloneGraphOptions(
				captured ?? DEFAULT_GRAPH_OPTIONS,
			),
			excludedFolders: [],
			hideSilentLinks: true,
			isolatedFolders: [],
		};
		settings.presets.push(preset);
		settings.activePresetId = preset.id;
		await this.saveSettings();
		this.emitChange();
		return preset;
	}

	async activatePreset(presetId: string): Promise<boolean> {
		const settings = this.getSettings();
		const preset = settings.presets.find((p) => p.id === presetId);
		if (!preset) {
			return false;
		}
		settings.activePresetId = preset.id;
		await this.saveSettings();

		for (const leaf of this.adapter.getGlobalGraphLeaves()) {
			this.adapter.applyOptions(leaf, preset.nativeOptions);
		}
		this.emitChange();
		return true;
	}

	async cycleNextPreset(): Promise<GraphPreset | null> {
		const presets = this.getPresets();
		if (presets.length === 0) {
			return null;
		}
		const active = this.getActivePreset();
		const currentIdx = active
			? presets.findIndex((p) => p.id === active.id)
			: -1;
		const nextIdx = (currentIdx + 1) % presets.length;
		const next = presets[nextIdx];
		await this.activatePreset(next.id);
		return next;
	}

	async saveCurrentAsPreset(
		name: string,
		copyExclusionsFromActive = true,
	): Promise<GraphPreset> {
		const settings = this.getSettings();
		const trimmedName = name.trim() || "Untitled Preset";
		const leaf = this.adapter.getFirstGlobalGraphLeaf();
		const active = this.getActivePreset();

		const captured: GraphOptions =
			(leaf ? this.adapter.captureOptions(leaf) : null) ??
			(active
				? cloneGraphOptions(active.nativeOptions)
				: cloneGraphOptions(DEFAULT_GRAPH_OPTIONS));

		const excludedFolders: FolderExclusionRule[] =
			copyExclusionsFromActive && active
				? active.excludedFolders.map((r) => ({ ...r }))
				: [];

		const preset: GraphPreset = {
			id: generatePresetId(trimmedName, settings.presets),
			name: trimmedName,
			nativeOptions: captured,
			excludedFolders,
			hideSilentLinks: active ? active.hideSilentLinks : true,
			isolatedFolders:
				copyExclusionsFromActive && active
					? [...active.isolatedFolders]
					: [],
		};

		settings.presets.push(preset);
		settings.activePresetId = preset.id;
		await this.saveSettings();
		this.emitChange();
		return preset;
	}

	async updatePresetFromCurrent(presetId: string): Promise<boolean> {
		const settings = this.getSettings();
		const preset = settings.presets.find((p) => p.id === presetId);
		if (!preset) {
			return false;
		}
		const leaf = this.adapter.getFirstGlobalGraphLeaf();
		const captured = leaf ? this.adapter.captureOptions(leaf) : null;
		if (!captured) {
			return false;
		}
		preset.nativeOptions = captured;
		await this.saveSettings();
		this.emitChange();
		return true;
	}

	async renamePreset(presetId: string, newName: string): Promise<boolean> {
		const settings = this.getSettings();
		const preset = settings.presets.find((p) => p.id === presetId);
		const trimmed = newName.trim();
		if (!preset || !trimmed) {
			return false;
		}
		preset.name = trimmed;
		await this.saveSettings();
		this.emitChange();
		return true;
	}

	async duplicatePreset(presetId: string): Promise<GraphPreset | null> {
		const settings = this.getSettings();
		const source = settings.presets.find((p) => p.id === presetId);
		if (!source) {
			return null;
		}
		const copyName = `${source.name} Copy`;
		const copy: GraphPreset = {
			id: generatePresetId(copyName, settings.presets),
			name: copyName,
			nativeOptions: cloneGraphOptions(source.nativeOptions),
			excludedFolders: source.excludedFolders.map((r) => ({ ...r })),
			hideSilentLinks: source.hideSilentLinks,
			isolatedFolders: [...source.isolatedFolders],
		};
		settings.presets.push(copy);
		await this.saveSettings();
		this.emitChange();
		return copy;
	}

	async deletePreset(presetId: string): Promise<boolean> {
		const settings = this.getSettings();
		const idx = settings.presets.findIndex((p) => p.id === presetId);
		if (idx === -1) {
			return false;
		}
		settings.presets.splice(idx, 1);
		if (settings.activePresetId === presetId) {
			const fallback = settings.presets[0] ?? null;
			settings.activePresetId = fallback ? fallback.id : null;
			if (fallback) {
				for (const leaf of this.adapter.getGlobalGraphLeaves()) {
					this.adapter.applyOptions(leaf, fallback.nativeOptions);
				}
			}
		}
		await this.saveSettings();
		this.emitChange();
		return true;
	}

	async updatePresetExclusions(
		presetId: string,
		rules: FolderExclusionRule[],
	): Promise<boolean> {
		const settings = this.getSettings();
		const preset = settings.presets.find((p) => p.id === presetId);
		if (!preset) {
			return false;
		}
		const seen = new Set<string>();
		const cleaned: FolderExclusionRule[] = [];
		for (const r of rules) {
			const norm = normalizeFolderPath(r.path);
			if (!norm || seen.has(norm)) {
				continue;
			}
			seen.add(norm);
			cleaned.push({ path: norm, mode: r.mode });
		}
		preset.excludedFolders = cleaned;
		await this.saveSettings();
		if (settings.activePresetId === presetId) {
			this.adapter.refreshAllGlobalGraphs();
		}
		this.emitChange();
		return true;
	}

	async updatePresetIsolatedFolders(
		presetId: string,
		folders: string[],
	): Promise<boolean> {
		const settings = this.getSettings();
		const preset = settings.presets.find((p) => p.id === presetId);
		if (!preset) {
			return false;
		}
		const seen = new Set<string>();
		const cleaned: string[] = [];
		for (const folder of folders) {
			const norm = normalizeFolderPath(folder);
			if (!norm || seen.has(norm)) {
				continue;
			}
			seen.add(norm);
			cleaned.push(norm);
		}
		preset.isolatedFolders = cleaned;
		await this.saveSettings();
		if (settings.activePresetId === presetId) {
			this.adapter.refreshAllGlobalGraphs();
		}
		this.emitChange();
		return true;
	}

	async setPresetHideSilentLinks(
		presetId: string,
		hideSilentLinks: boolean,
	): Promise<boolean> {
		const settings = this.getSettings();
		const preset = settings.presets.find((p) => p.id === presetId);
		if (!preset) {
			return false;
		}
		preset.hideSilentLinks = hideSilentLinks;
		await this.saveSettings();
		if (settings.activePresetId === presetId) {
			this.adapter.refreshAllGlobalGraphs();
		}
		this.emitChange();
		return true;
	}
}
