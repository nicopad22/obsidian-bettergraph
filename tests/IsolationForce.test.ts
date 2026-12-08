import { describe, expect, it } from "vitest";
import vm from "node:vm";
import {
	applyGraphFilters,
	resolveIsolationGroup,
} from "../src/graph/FilterPipeline";
import {
	buildWorkerSource,
	computeIsolationShifts,
	optionsToForces,
} from "../src/graph/IsolationForce";
import { RawGraphData } from "../src/types";

describe("resolveIsolationGroup", () => {
	it("returns 0 for nodes outside every isolated folder", () => {
		expect(resolveIsolationGroup("Notes/A.md", ["AI-Brain"])).toBe(0);
	});

	it("returns 1-based folder index for contained nodes", () => {
		expect(
			resolveIsolationGroup("personal/AI-Brain/x.md", ["CCUC", "personal/AI-Brain"]),
		).toBe(2);
	});

	it("prefers the most specific folder for nested isolation", () => {
		const folders = ["personal", "personal/AI-Brain"];
		expect(resolveIsolationGroup("personal/AI-Brain/x.md", folders)).toBe(2);
		expect(resolveIsolationGroup("personal/daily/x.md", folders)).toBe(1);
	});

	it("does not match sibling folders sharing a prefix", () => {
		expect(resolveIsolationGroup("AI-Brain2/x.md", ["AI-Brain"])).toBe(0);
	});
});

describe("applyGraphFilters isolation", () => {
	const data: RawGraphData = {
		nodes: {
			"AI/a.md": { type: "", links: { "AI/b.md": true, "Notes/n.md": true } },
			"AI/b.md": { type: "", links: {} },
			"Notes/n.md": { type: "", links: { "AI/a.md": true, "Notes/m.md": true } },
			"Notes/m.md": { type: "", links: {} },
		},
		numLinks: 4,
	};
	const base = {
		excludedFolders: [],
		hideSilentLinks: false,
		silentEdges: new Map<string, Set<string>>(),
		focusFilter: { enabled: false, targetGroupIndex: null, fallbackColor: null },
		resolveNodeGroupIndex: () => -1,
		isolatedFolders: ["AI"],
	};

	it("strips links crossing isolated clusters by default", () => {
		const out = applyGraphFilters(data, base);
		expect(out.nodes["AI/a.md"].links).toEqual({ "AI/b.md": true });
		expect(out.nodes["Notes/n.md"].links).toEqual({ "Notes/m.md": true });
		expect(out.numLinks).toBe(2);
		expect(Object.keys(out.nodes)).toHaveLength(4);
	});

	it("keeps cross links when asked to (the worker still ignores them)", () => {
		const out = applyGraphFilters(data, { ...base, keepIsolatedCrossLinks: true });
		expect(out.numLinks).toBe(4);
	});
});

function makeCluster(cx: number, cy: number, n: number, r: number): number[] {
	const pts: number[] = [];
	for (let i = 0; i < n; i++) {
		const a = (i / n) * Math.PI * 2;
		const rr = r * Math.sqrt((i + 1) / n);
		pts.push(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
	}
	return pts;
}

describe("computeIsolationShifts", () => {
	it("returns null with fewer than two populated clusters", () => {
		const pos = makeCluster(0, 0, 10, 100);
		const group = new Array(10).fill(1);
		expect(
			computeIsolationShifts(pos, group, new Array(10).fill(1), 3, 100, 0.2),
		).toBeNull();
	});

	it("returns null once clusters are far enough apart", () => {
		const pos = [...makeCluster(0, 0, 20, 100), ...makeCluster(5000, 0, 20, 100)];
		const group = [...new Array(20).fill(0), ...new Array(20).fill(1)];
		expect(
			computeIsolationShifts(pos, group, new Array(40).fill(1), 2, 100, 0.2),
		).toBeNull();
	});

	it("pushes overlapping clusters apart, the lighter one further", () => {
		const pos = [...makeCluster(0, 0, 90, 200), ...makeCluster(50, 0, 10, 100)];
		const group = [...new Array(90).fill(0), ...new Array(10).fill(1)];
		const s = computeIsolationShifts(pos, group, new Array(100).fill(1), 2, 100, 0.2)!;
		expect(s).not.toBeNull();
		expect(s[0]).toBeLessThan(0); // heavy cluster moves left a little
		expect(s[2]).toBeGreaterThan(0); // light cluster moves right
		expect(Math.abs(s[2])).toBeGreaterThan(Math.abs(s[0]) * 5);
		// momentum-neutral: n0*dx0 + n1*dx1 == 0
		expect(90 * s[0] + 10 * s[2]).toBeCloseTo(0, 6);
	});

	it("separates coincident clusters in a deterministic direction", () => {
		const pos = [...makeCluster(0, 0, 10, 100), ...makeCluster(0, 0, 10, 100)];
		const group = [...new Array(10).fill(0), ...new Array(10).fill(1)];
		const a = computeIsolationShifts(pos, group, new Array(20).fill(1), 2, 0, 0.2)!;
		const b = computeIsolationShifts(pos, group, new Array(20).fill(1), 2, 0, 0.2)!;
		expect(Array.from(a)).toEqual(Array.from(b));
		expect(Math.hypot(a[0], a[1])).toBeGreaterThan(0);
	});

	it("ignores link-less orphans when sizing a cluster", () => {
		const core = makeCluster(0, 0, 20, 100);
		const orphans = makeCluster(0, 0, 20, 3000);
		const pos = [...core, ...orphans, ...makeCluster(600, 0, 20, 100)];
		const group = [...new Array(40).fill(0), ...new Array(20).fill(1)];
		const anchored = [...new Array(20).fill(1), ...new Array(20).fill(0), ...new Array(20).fill(1)];
		// Core radii ~ 100 each + spacing 100 << 600 distance: no push.
		expect(computeIsolationShifts(pos, group, anchored, 2, 100, 0.2)).toBeNull();
	});

	it("settles at a stable separation against a center pull", () => {
		// Two clusters starting on top of each other, each node pulled to the
		// origin like Obsidian's center force; translate rigidly per cluster.
		let pos = [...makeCluster(0, 0, 40, 150), ...makeCluster(10, 0, 20, 100)];
		const group = [...new Array(40).fill(0), ...new Array(20).fill(1)];
		const anchored = new Array(60).fill(1);
		const spacing = 200;
		for (let step = 0; step < 400; step++) {
			const shifts = computeIsolationShifts(pos, group, anchored, 2, spacing, 0.15);
			// center pull on the cluster centroids only (keeps shapes intact)
			const c = [0, 0, 0, 0];
			const n = [0, 0];
			for (let i = 0; i < 60; i++) {
				c[group[i] * 2] += pos[i * 2];
				c[group[i] * 2 + 1] += pos[i * 2 + 1];
				n[group[i]]++;
			}
			pos = pos.map((v, k) => {
				const i = Math.floor(k / 2);
				const g = group[i];
				const axis = k % 2;
				const centroid = c[g * 2 + axis] / n[g];
				return v - centroid * 0.02 + (shifts ? shifts[g * 2 + axis] : 0);
			});
		}
		const cx = (g: number) => {
			let sx = 0, sy = 0, k = 0;
			for (let i = 0; i < 60; i++) if (group[i] === g) { sx += pos[i * 2]; sy += pos[i * 2 + 1]; k++; }
			return [sx / k, sy / k];
		};
		const [ax, ay] = cx(0);
		const [bx, by] = cx(1);
		const dist = Math.hypot(ax - bx, ay - by);
		// Outlines (~1.4 * RMS radius) plus spacing, minus a small center-pull sag.
		expect(dist).toBeGreaterThan(spacing + 150);
		expect(dist).toBeLessThan(spacing + 400);
	});
});

describe("optionsToForces", () => {
	it("mirrors Obsidian's slider transforms", () => {
		const f = optionsToForces({ centerStrength: 1, repelStrength: 10, linkStrength: 0, linkDistance: 250 });
		expect(f.centerStrength).toBeCloseTo(1, 6);
		expect(f.linkStrength).toBeCloseTo(0, 6);
		expect(f.repelStrength).toBe(1000);
		expect(f.linkDistance).toBe(250);
	});
});

describe("buildWorkerSource", () => {
	/**
	 * Fake sim.js: records what it receives, and on "tick" posts a position
	 * frame exactly like Obsidian's worker ({ id: string[], buffer }).
	 */
	const fakeSim = `
		var received = [];
		var state = {};
		self.__received = received;
		self.__state = state;
		self.onmessage = function (t) {
			var e = t.data;
			received.push(e);
			if (e.nodes) {
				for (var k in e.nodes) {
					if (e.nodes[k]) state[k] = e.nodes[k].slice();
					else if (!state[k]) state[k] = [0, 0];
				}
				for (var k2 in state) if (!(k2 in e.nodes)) delete state[k2];
			}
			if (e.tick) {
				var ids = Object.keys(state);
				var buf = new ArrayBuffer(ids.length * 8);
				var f = new Float32Array(buf);
				ids.forEach(function (id, i) { f[i * 2] = state[id][0]; f[i * 2 + 1] = state[id][1]; });
				postMessage({ id: ids, buffer: buf }, [buf]);
			}
		};
	`;

	function boot() {
		const posted: unknown[] = [];
		const self: Record<string, unknown> = {
			postMessage: (msg: unknown) => posted.push(msg),
		};
		const ctx = vm.createContext({ self, console, Float32Array, Int32Array, Uint8Array, Float64Array, Object, Math, String });
		vm.runInContext(buildWorkerSource(fakeSim), ctx);
		const send = (data: unknown) =>
			(self.onmessage as (ev: { data: unknown }) => void)({ data });
		return { self, posted, send };
	}

	it("boots and announces readiness", () => {
		const { posted } = boot();
		expect(posted).toContainEqual({ ignore: true, bgReady: true });
	});

	it("passes messages through untouched when isolation is off", () => {
		const { self, send } = boot();
		send({ nodes: { a: [1, 2] }, links: [["a", "b"]], alpha: 0.3 });
		const received = self.__received as Array<{ links: unknown }>;
		expect(received[0].links).toEqual([["a", "b"]]);
	});

	it("drops cross-cluster links and re-filters on config change", () => {
		const { self, send } = boot();
		send({ nodes: { a: [0, 0], b: [0, 0], c: [0, 0] }, links: [["a", "b"], ["b", "c"]] });
		send({ bgIsolation: { groups: { c: 1 }, groupCount: 1, spacing: 100, key: "k1" } });
		const received = self.__received as Array<{ links?: unknown; alpha?: number }>;
		const last = received[received.length - 1];
		expect(last.links).toEqual([["a", "b"]]);
		expect(last.alpha).toBe(0.3);

		// Same key again: no reheat / re-send
		const before = received.length;
		send({ bgIsolation: { groups: { c: 1 }, groupCount: 1, spacing: 100, key: "k1" } });
		expect(received.length).toBe(before);
	});

	it("shifts overlapping clusters in the posted frame and feeds them back", () => {
		const { self, posted, send } = boot();
		send({ bgIsolation: { groups: { c: 1, d: 1 }, groupCount: 1, spacing: 100, key: "k" } });
		send({
			nodes: { a: [-10, 0], b: [10, 0], c: [-5, 1], d: [5, 1] },
			links: [["a", "b"], ["c", "d"]],
		});
		send({ tick: true });
		const frame = posted.find(
			(m) => (m as { id?: unknown }).id,
		) as { id: string[]; buffer: ArrayBuffer };
		const f = new Float32Array(frame.buffer);
		const at = (id: string) => {
			const i = frame.id.indexOf(id);
			return [f[i * 2], f[i * 2 + 1]];
		};
		// Rigid translation: intra-cluster offsets preserved
		expect(at("b")[0] - at("a")[0]).toBeCloseTo(20, 4);
		expect(at("d")[0] - at("c")[0]).toBeCloseTo(10, 4);
		// Clusters moved apart vertically (centroids were (0,0) and (0,1))
		expect(at("c")[1] - at("a")[1]).toBeGreaterThan(1);
		// Shifted positions were pushed back into the simulation
		const state = self.__state as Record<string, number[]>;
		expect(state.c[1]).toBeCloseTo(at("c")[1], 4);
	});
});
