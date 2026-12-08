export type FolderExclusionMode = "connections-only" | "nodes-and-connections";

export interface FolderExclusionRule {
	path: string;
	mode: FolderExclusionMode;
}

export interface GraphColor {
	a: number;
	rgb: number;
}

export interface GraphColorGroup {
	query: string;
	color: GraphColor;
}

export interface GraphOptions {
	search?: string;
	showTags?: boolean;
	showAttachments?: boolean;
	hideUnresolved?: boolean;
	showOrphans?: boolean;
	colorGroups?: GraphColorGroup[];
	showArrow?: boolean;
	textFadeMultiplier?: number;
	nodeSizeMultiplier?: number;
	lineSizeMultiplier?: number;
	centerStrength?: number;
	repelStrength?: number;
	linkStrength?: number;
	linkDistance?: number;
	[key: string]: unknown;
}

export interface GraphPreset {
	id: string;
	name: string;
	nativeOptions: GraphOptions;
	excludedFolders: FolderExclusionRule[];
	hideSilentLinks: boolean;
	/**
	 * Folders whose notes form their own physics cluster: no link attraction
	 * to anything outside the folder, plus a cluster-level repulsion that keeps
	 * them apart from every other cluster. Each folder is its own cluster.
	 */
	isolatedFolders: string[];
}

export interface BetterGraphSettings {
	silentLinkModifier: string;
	styleSilentLinks: boolean;
	showOverlayBar: boolean;
	overlayCollapsed: boolean;
	defaultExclusionMode: FolderExclusionMode;
	/** Empty space (graph units) kept between isolated clusters. */
	isolationSpacing: number;
	/** Keep drawing links that cross isolated clusters (they never pull). */
	showIsolatedCrossLinks: boolean;
	activePresetId: string | null;
	presets: GraphPreset[];
}

export const DEFAULT_GRAPH_OPTIONS: GraphOptions = {
	search: "",
	showTags: false,
	showAttachments: false,
	hideUnresolved: false,
	showOrphans: true,
	colorGroups: [],
	showArrow: false,
	textFadeMultiplier: 0,
	nodeSizeMultiplier: 1,
	lineSizeMultiplier: 1,
	centerStrength: 0.518713248970312,
	repelStrength: 10,
	linkStrength: 1,
	linkDistance: 250,
};

export const DEFAULT_SETTINGS: BetterGraphSettings = {
	silentLinkModifier: "*",
	styleSilentLinks: true,
	showOverlayBar: true,
	overlayCollapsed: false,
	defaultExclusionMode: "connections-only",
	isolationSpacing: 200,
	showIsolatedCrossLinks: false,
	activePresetId: null,
	presets: [],
};

export interface RawGraphNode {
	type: string;
	links: Record<string, boolean>;
	color?: GraphColor;
	[key: string]: unknown;
}

export interface RawGraphData {
	nodes: Record<string, RawGraphNode>;
	numLinks: number;
	[key: string]: unknown;
}

export interface FocusState {
	enabled: boolean;
	pinnedGroupIndex: number | null;
	activeGroupIndex: number | null;
	activeGroupColor: GraphColor | null;
	activeFilePath: string | null;
}

export interface NoteMetadata {
	path: string;
	basename: string;
	name: string;
	tags: string[];
	frontmatter?: Record<string, unknown>;
}
