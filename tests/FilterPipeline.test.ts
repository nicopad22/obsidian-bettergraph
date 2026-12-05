import { describe, expect, it } from "vitest";
import {
	applyGraphFilters,
	isPathInFolder,
} from "../src/graph/FilterPipeline";
import { RawGraphData } from "../src/types";

function makeSampleGraph(): RawGraphData {
	return {
		nodes: {
			"Projects/Alpha.md": {
				type: "markdown",
				links: {
					"Projects/Beta.md": true,
					"Daily/2026-01-01.md": true,
					"Notes/Hub.md": true,
				},
				color: { a: 1, rgb: 100 },
			},
			"Projects/Beta.md": {
				type: "markdown",
				links: {
					"Notes/Hub.md": true,
				},
				color: { a: 1, rgb: 100 },
			},
			"Daily/2026-01-01.md": {
				type: "markdown",
				links: {
					"Projects/Alpha.md": true,
				},
				color: { a: 1, rgb: 200 },
			},
			"Daily Archive/Old.md": {
				type: "markdown",
				links: {
					"Notes/Hub.md": true,
				},
				color: { a: 1, rgb: 200 },
			},
			"Notes/Hub.md": {
				type: "markdown",
				links: {
					"Projects/Alpha.md": true,
				},
				color: { a: 1, rgb: 300 },
			},
		},
		numLinks: 7,
	};
}

describe("FilterPipeline", () => {
	it("checks folder prefix boundaries safely", () => {
		expect(isPathInFolder("Daily/2026-01-01.md", "Daily")).toBe(true);
		expect(isPathInFolder("Daily/Sub/Note.md", "Daily/")).toBe(true);
		expect(isPathInFolder("Daily Archive/Old.md", "Daily")).toBe(false);
		expect(isPathInFolder("Notes/Hub.md", "")).toBe(false);
	});

	it("excludes connections-only without deleting nodes or mutating input", () => {
		const raw = makeSampleGraph();
		const filtered = applyGraphFilters(raw, {
			excludedFolders: [{ path: "Daily", mode: "connections-only" }],
			hideSilentLinks: false,
			silentEdges: new Map(),
			focusFilter: {
				enabled: false,
				targetGroupIndex: null,
				fallbackColor: null,
			},
			resolveNodeGroupIndex: () => -1,
		});

		// Node stays visible, but all edges to/from Daily/2026-01-01.md are stripped
		expect("Daily/2026-01-01.md" in filtered.nodes).toBe(true);
		expect(filtered.nodes["Daily/2026-01-01.md"].links).toEqual({});
		expect(
			filtered.nodes["Projects/Alpha.md"].links["Daily/2026-01-01.md"],
		).toBeUndefined();
		// Daily Archive is NOT matched by Daily
		expect(
			filtered.nodes["Daily Archive/Old.md"].links["Notes/Hub.md"],
		).toBe(true);
		expect(filtered.numLinks).toBe(5);
		// Input remains untouched
		expect(
			raw.nodes["Projects/Alpha.md"].links["Daily/2026-01-01.md"],
		).toBe(true);
	});

	it("excludes nodes-and-connections completely", () => {
		const raw = makeSampleGraph();
		const filtered = applyGraphFilters(raw, {
			excludedFolders: [{ path: "Daily", mode: "nodes-and-connections" }],
			hideSilentLinks: false,
			silentEdges: new Map(),
			focusFilter: {
				enabled: false,
				targetGroupIndex: null,
				fallbackColor: null,
			},
			resolveNodeGroupIndex: () => -1,
		});

		expect("Daily/2026-01-01.md" in filtered.nodes).toBe(false);
		expect("Daily Archive/Old.md" in filtered.nodes).toBe(true);
		expect(
			filtered.nodes["Projects/Alpha.md"].links["Daily/2026-01-01.md"],
		).toBeUndefined();
		expect(filtered.numLinks).toBe(5);
	});

	it("prunes silent edges only in the silent direction", () => {
		const raw = makeSampleGraph();
		// Alpha -> Hub is silent, Hub -> Alpha is normal
		const silentEdges = new Map<string, Set<string>>([
			["Projects/Alpha.md", new Set(["Notes/Hub.md"])],
		]);

		const filtered = applyGraphFilters(raw, {
			excludedFolders: [],
			hideSilentLinks: true,
			silentEdges,
			focusFilter: {
				enabled: false,
				targetGroupIndex: null,
				fallbackColor: null,
			},
			resolveNodeGroupIndex: () => -1,
		});

		expect(
			filtered.nodes["Projects/Alpha.md"].links["Notes/Hub.md"],
		).toBeUndefined();
		expect(
			filtered.nodes["Notes/Hub.md"].links["Projects/Alpha.md"],
		).toBe(true);
		expect(filtered.numLinks).toBe(6);
	});

	it("filters to focused group and falls back to full graph when ungrouped", () => {
		const raw = makeSampleGraph();
		const groupMap: Record<string, number> = {
			"Projects/Alpha.md": 0,
			"Projects/Beta.md": 0,
			"Daily/2026-01-01.md": 1,
			"Daily Archive/Old.md": 1,
			"Notes/Hub.md": 2,
		};

		const focused = applyGraphFilters(raw, {
			excludedFolders: [],
			hideSilentLinks: false,
			silentEdges: new Map(),
			focusFilter: {
				enabled: true,
				targetGroupIndex: 0,
				fallbackColor: null,
			},
			resolveNodeGroupIndex: (id) => groupMap[id] ?? -1,
		});

		expect(Object.keys(focused.nodes)).toEqual([
			"Projects/Alpha.md",
			"Projects/Beta.md",
		]);
		expect(focused.nodes["Projects/Alpha.md"].links).toEqual({
			"Projects/Beta.md": true,
		});
		expect(focused.nodes["Projects/Beta.md"].links).toEqual({});
		expect(focused.numLinks).toBe(1);

		// Ungrouped active note -> full graph shown
		const ungroupedFallback = applyGraphFilters(raw, {
			excludedFolders: [],
			hideSilentLinks: false,
			silentEdges: new Map(),
			focusFilter: {
				enabled: true,
				targetGroupIndex: null,
				fallbackColor: null,
			},
			resolveNodeGroupIndex: (id) => groupMap[id] ?? -1,
		});

		expect(Object.keys(ungroupedFallback.nodes)).toHaveLength(5);
		expect(ungroupedFallback.numLinks).toBe(7);
	});
});
