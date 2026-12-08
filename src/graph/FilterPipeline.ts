import {
	FolderExclusionRule,
	GraphColor,
	RawGraphData,
	RawGraphNode,
} from "../types";

export interface FocusFilterConfig {
	enabled: boolean;
	targetGroupIndex: number | null;
	fallbackColor: GraphColor | null;
}

export interface FilterContext {
	excludedFolders: FolderExclusionRule[];
	hideSilentLinks: boolean;
	silentEdges: Map<string, Set<string>>;
	focusFilter: FocusFilterConfig;
	resolveNodeGroupIndex: (nodeId: string, node: RawGraphNode) => number;
	/** Folders that each form an isolated physics cluster. */
	isolatedFolders?: string[];
	/** When false, links crossing isolated clusters are removed from the graph. */
	keepIsolatedCrossLinks?: boolean;
}

export function normalizeFolderPath(folderPath: string): string {
	return folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export function isPathInFolder(nodePath: string, folderPath: string): boolean {
	const normFolder = normalizeFolderPath(folderPath);
	if (!normFolder) {
		return false;
	}
	const normNode = nodePath.replace(/\\/g, "/").replace(/^\/+/, "");
	return normNode === normFolder || normNode.startsWith(`${normFolder}/`);
}

/**
 * Returns the isolation cluster of a node: `i + 1` for the most specific
 * (longest) folder in `isolatedFolders` containing it, or 0 for the shared
 * "everything else" cluster.
 */
export function resolveIsolationGroup(
	nodeId: string,
	isolatedFolders: readonly string[],
): number {
	let best = 0;
	let bestLen = -1;
	for (let i = 0; i < isolatedFolders.length; i++) {
		const folder = normalizeFolderPath(isolatedFolders[i]);
		if (folder.length > bestLen && isPathInFolder(nodeId, folder)) {
			best = i + 1;
			bestLen = folder.length;
		}
	}
	return best;
}

function colorsEqual(
	a: GraphColor | undefined,
	b: GraphColor | null | undefined,
): boolean {
	if (!a || !b) {
		return false;
	}
	return a.rgb === b.rgb && a.a === b.a;
}

/**
 * Pure filter pipeline applied to cloned graph data before it reaches Obsidian's
 * graph Web Worker & PixiJS renderer. Never mutates the input data object.
 */
export function applyGraphFilters(
	data: RawGraphData,
	ctx: FilterContext,
): RawGraphData {
	const inputNodes = data?.nodes ?? {};

	const hiddenNodeIds = new Set<string>();
	const disconnectedNodeIds = new Set<string>();

	if (ctx.excludedFolders.length > 0) {
		for (const nodeId of Object.keys(inputNodes)) {
			for (const rule of ctx.excludedFolders) {
				if (!isPathInFolder(nodeId, rule.path)) {
					continue;
				}
				if (rule.mode === "nodes-and-connections") {
					hiddenNodeIds.add(nodeId);
					break;
				} else {
					disconnectedNodeIds.add(nodeId);
				}
			}
		}
	}

	const isolatedFolders = ctx.isolatedFolders ?? [];
	const stripCrossLinks =
		isolatedFolders.length > 0 && !ctx.keepIsolatedCrossLinks;
	const isolationGroupCache = new Map<string, number>();
	const isolationGroupOf = (nodeId: string): number => {
		let g = isolationGroupCache.get(nodeId);
		if (g === undefined) {
			g = resolveIsolationGroup(nodeId, isolatedFolders);
			isolationGroupCache.set(nodeId, g);
		}
		return g;
	};

	// Step 1 & 2: Clone surviving nodes, applying folder exclusions, silent links
	// and isolated-cluster boundaries
	const intermediateNodes: Record<string, RawGraphNode> = {};

	for (const [sourceId, sourceNode] of Object.entries(inputNodes)) {
		if (hiddenNodeIds.has(sourceId)) {
			continue;
		}

		const sourceDisconnected = disconnectedNodeIds.has(sourceId);
		const silentTargets = ctx.hideSilentLinks
			? ctx.silentEdges.get(sourceId)
			: undefined;

		const filteredLinks: Record<string, boolean> = {};
		if (!sourceDisconnected && sourceNode.links) {
			for (const [targetId, active] of Object.entries(sourceNode.links)) {
				if (!active) {
					continue;
				}
				if (
					hiddenNodeIds.has(targetId) ||
					disconnectedNodeIds.has(targetId)
				) {
					continue;
				}
				if (silentTargets && silentTargets.has(targetId)) {
					continue;
				}
				if (
					stripCrossLinks &&
					isolationGroupOf(sourceId) !== isolationGroupOf(targetId)
				) {
					continue;
				}
				// Also prune dangling links to non-existent nodes
				if (!(targetId in inputNodes)) {
					continue;
				}
				filteredLinks[targetId] = true;
			}
		}

		intermediateNodes[sourceId] = {
			...sourceNode,
			links: filteredLinks,
		};
	}

	// Step 3: Focus Mode filtering (only when active note belongs to a group)
	const focus = ctx.focusFilter;
	const hasIndexedFocus =
		focus.enabled &&
		focus.targetGroupIndex !== null &&
		focus.targetGroupIndex >= 0;
	const hasColorFocus =
		focus.enabled && !hasIndexedFocus && focus.fallbackColor !== null;

	let finalNodes: Record<string, RawGraphNode>;
	if (hasIndexedFocus || hasColorFocus) {
		finalNodes = {};
		for (const [nodeId, node] of Object.entries(intermediateNodes)) {
			let keep = false;
			if (hasIndexedFocus) {
				keep =
					ctx.resolveNodeGroupIndex(nodeId, node) ===
					focus.targetGroupIndex;
			} else if (hasColorFocus) {
				keep = colorsEqual(node.color, focus.fallbackColor);
			}
			if (keep) {
				finalNodes[nodeId] = node;
			}
		}

		// Strip dangling links to nodes outside the focused group
		for (const node of Object.values(finalNodes)) {
			const cleanLinks: Record<string, boolean> = {};
			for (const [targetId, active] of Object.entries(node.links)) {
				if (active && targetId in finalNodes) {
					cleanLinks[targetId] = true;
				}
			}
			node.links = cleanLinks;
		}
	} else {
		finalNodes = intermediateNodes;
	}

	// Step 4: Recompute exact numLinks
	let numLinks = 0;
	for (const node of Object.values(finalNodes)) {
		numLinks += Object.keys(node.links).length;
	}

	return {
		...data,
		nodes: finalNodes,
		numLinks,
	};
}
