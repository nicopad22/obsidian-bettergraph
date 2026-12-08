import { GraphOptions } from "../types";

/**
 * Isolated clusters
 * =================
 *
 * Obsidian runs the Global Graph physics in a sealed Web Worker (`/sim.js`,
 * WASM many-body + link + center forces). There is no hook for custom forces,
 * so BetterGraph runs an exact copy of Obsidian's own `sim.js` inside a small
 * wrapper worker and reroutes the renderer's worker traffic to it. The
 * wrapper:
 *
 *   1. Drops links that cross cluster boundaries before they reach the
 *      simulation (no attraction between clusters, even when the links stay
 *      drawn on screen).
 *   2. After every simulation tick, applies a cluster-level "collision" force:
 *      each cluster is approximated by a circle around its centroid; when two
 *      circles (plus the configured spacing) overlap, both clusters are
 *      translated apart, rigidly, weighted by node count.
 *
 * Because whole clusters are translated rigidly, the local layout inside a
 * cluster is entirely governed by the native forces. The cluster force is
 * zero once clusters are separated, while the native center force keeps
 * pulling every cluster toward the origin, so they settle side by side at the
 * configured spacing instead of drifting off into the void.
 */

export interface IsolationConfig {
	/** Node id -> isolated cluster number (1..groupCount). Others are 0. */
	groups: Record<string, number>;
	/** Number of isolated folders; cluster 0 is "everything else". */
	groupCount: number;
	/** Empty space kept between cluster outlines, in graph units. */
	spacing: number;
	/** Changes whenever the cluster assignment or spacing changes. */
	key: string;
}

export interface SimForces {
	centerStrength: number;
	repelStrength: number;
	linkStrength: number;
	linkDistance: number;
}

/** Fraction of the remaining overlap resolved per simulation tick. */
export const ISOLATION_STRENGTH = 0.15;

/**
 * Pure cluster-separation step. Self-contained on purpose: its source is
 * embedded verbatim into the worker via `Function.prototype.toString`, so it
 * must not reference anything outside its own body.
 *
 * @param pos       interleaved node positions [x0, y0, x1, y1, ...]
 * @param group     cluster index per node (0..groupCount-1)
 * @param anchored  1 if the node has links (defines the cluster's shape), else 0
 * @returns per-cluster translation [dx0, dy0, dx1, dy1, ...], or null when no
 *          cluster pair overlaps.
 */
export function computeIsolationShifts(
	pos: ArrayLike<number>,
	group: ArrayLike<number>,
	anchored: ArrayLike<number>,
	groupCount: number,
	spacing: number,
	strength: number,
): Float64Array | null {
	const n = group.length;
	const count = new Float64Array(groupCount);
	const anchorCount = new Float64Array(groupCount);
	const sumAll = new Float64Array(groupCount * 2);
	const sumAnchor = new Float64Array(groupCount * 2);

	for (let i = 0; i < n; i++) {
		const g = group[i];
		const x = pos[i * 2];
		const y = pos[i * 2 + 1];
		if (!(x === x && y === y)) {
			continue; // NaN guard
		}
		count[g]++;
		sumAll[g * 2] += x;
		sumAll[g * 2 + 1] += y;
		if (anchored[i]) {
			anchorCount[g]++;
			sumAnchor[g * 2] += x;
			sumAnchor[g * 2 + 1] += y;
		}
	}

	let active = 0;
	const cx = new Float64Array(groupCount);
	const cy = new Float64Array(groupCount);
	for (let g = 0; g < groupCount; g++) {
		if (count[g] === 0) {
			continue;
		}
		active++;
		if (anchorCount[g] > 0) {
			cx[g] = sumAnchor[g * 2] / anchorCount[g];
			cy[g] = sumAnchor[g * 2 + 1] / anchorCount[g];
		} else {
			cx[g] = sumAll[g * 2] / count[g];
			cy[g] = sumAll[g * 2 + 1] / count[g];
		}
	}
	if (active < 2) {
		return null;
	}

	// Cluster radius: RMS distance of its linked nodes from the centroid,
	// scaled to approximate the outline (a uniform disc has RMS = R / sqrt 2).
	// Link-less orphans are ignored so they don't inflate the outline.
	const sq = new Float64Array(groupCount);
	for (let i = 0; i < n; i++) {
		const g = group[i];
		if (anchorCount[g] > 0 && !anchored[i]) {
			continue;
		}
		const dx = pos[i * 2] - cx[g];
		const dy = pos[i * 2 + 1] - cy[g];
		const d2 = dx * dx + dy * dy;
		if (d2 === d2) {
			sq[g] += d2;
		}
	}
	const radius = new Float64Array(groupCount);
	for (let g = 0; g < groupCount; g++) {
		const m = anchorCount[g] > 0 ? anchorCount[g] : count[g];
		radius[g] = m > 0 ? Math.max(Math.sqrt(sq[g] / m) * 1.4, 20) : 0;
	}

	const shifts = new Float64Array(groupCount * 2);
	let moved = false;
	for (let g = 0; g < groupCount; g++) {
		if (count[g] === 0) {
			continue;
		}
		for (let h = g + 1; h < groupCount; h++) {
			if (count[h] === 0) {
				continue;
			}
			const target = radius[g] + radius[h] + spacing;
			let dx = cx[g] - cx[h];
			let dy = cy[g] - cy[h];
			let d = Math.sqrt(dx * dx + dy * dy);
			if (d >= target) {
				continue;
			}
			if (d < 1e-6) {
				// Coincident centroids (e.g. fresh layout): deterministic direction.
				const angle = 2.399963229728653 * (g * 7 + h);
				dx = Math.cos(angle);
				dy = Math.sin(angle);
				d = 0;
			} else {
				dx /= d;
				dy /= d;
			}
			const push = (target - d) * strength;
			const total = count[g] + count[h];
			const wg = count[h] / total;
			const wh = count[g] / total;
			shifts[g * 2] += dx * push * wg;
			shifts[g * 2 + 1] += dy * push * wg;
			shifts[h * 2] -= dx * push * wh;
			shifts[h * 2 + 1] -= dy * push * wh;
			moved = true;
		}
	}
	return moved ? shifts : null;
}

/** Mirrors the slider transforms Obsidian applies before `renderer.setForces`. */
export function optionsToForces(options: GraphOptions): SimForces {
	const expScale = (v: number, t: number) =>
		(Math.pow(t, 1 - v) - t) / (1 - t);
	const num = (v: unknown, fallback: number) =>
		typeof v === "number" && Number.isFinite(v) ? v : fallback;
	const repel = num(options.repelStrength, 10);
	return {
		centerStrength: expScale(num(options.centerStrength, 0.518713248970312), 0.01),
		repelStrength: repel * repel * repel,
		linkStrength: expScale(num(options.linkStrength, 1), 0.01),
		linkDistance: num(options.linkDistance, 250),
	};
}

/**
 * Wraps Obsidian's `sim.js` source. `postMessage` is shadowed lexically so the
 * wrapper sees every position frame; `self.onmessage` is wrapped after the sim
 * installs it.
 */
export function buildWorkerSource(simSource: string): string {
	return `
var __bgRealPost = self.postMessage.bind(self);
var __bgShifts = (${computeIsolationShifts.toString()});
var __bgSim = null;
var __bgTopo = 0;
var __bgState = {
	groups: null, groupCount: 0, spacing: 0, strength: ${ISOLATION_STRENGTH}, key: "",
	rawLinks: null, degree: Object.create(null),
	cacheTopo: -1, cacheFirst: null, cacheLast: null, groupArr: null, anchorArr: null
};

function __bgFilterLinks(links) {
	var g = __bgState.groups;
	if (!g) return links;
	var out = [];
	for (var i = 0; i < links.length; i++) {
		var l = links[i];
		if ((g[l[0]] || 0) === (g[l[1]] || 0)) out.push(l);
	}
	return out;
}

function __bgSetLinks(links) {
	var filtered = __bgFilterLinks(links);
	var deg = Object.create(null);
	for (var i = 0; i < filtered.length; i++) {
		var l = filtered[i];
		deg[l[0]] = (deg[l[0]] || 0) + 1;
		deg[l[1]] = (deg[l[1]] || 0) + 1;
	}
	__bgState.degree = deg;
	__bgTopo++;
	return filtered;
}

function __bgAfterTick(msg) {
	var st = __bgState;
	if (!st.groups || !__bgSim) return;
	var ids = msg.id;
	var n = ids.length;
	if (!n) return;
	if (st.cacheTopo !== __bgTopo || !st.groupArr || st.groupArr.length !== n ||
		st.cacheFirst !== ids[0] || st.cacheLast !== ids[n - 1]) {
		var ga = new Int32Array(n), aa = new Uint8Array(n);
		for (var i = 0; i < n; i++) {
			var gi = st.groups[ids[i]] || 0;
			ga[i] = gi >= 0 && gi <= st.groupCount ? gi : 0;
			aa[i] = st.degree[ids[i]] ? 1 : 0;
		}
		st.groupArr = ga; st.anchorArr = aa;
		st.cacheTopo = __bgTopo; st.cacheFirst = ids[0]; st.cacheLast = ids[n - 1];
	}
	var pos = new Float32Array(msg.buffer, 0, n * 2);
	var shifts = __bgShifts(pos, st.groupArr, st.anchorArr, st.groupCount + 1, st.spacing, st.strength);
	if (!shifts) return;
	var moved = false;
	for (var s = 0; s < shifts.length; s++) {
		if (Math.abs(shifts[s]) > 0.01) { moved = true; break; }
	}
	if (!moved) return;
	var nodes = {};
	for (var j = 0; j < n; j++) {
		var g = st.groupArr[j];
		var x = pos[j * 2] + shifts[g * 2];
		var y = pos[j * 2 + 1] + shifts[g * 2 + 1];
		pos[j * 2] = x;
		pos[j * 2 + 1] = y;
		nodes[ids[j]] = [x, y];
	}
	// Feed the shifted positions back into the simulation (keeps velocities).
	__bgSim.call(self, { data: { nodes: nodes } });
}

function __bgPost(msg, transfer) {
	try {
		if (msg && msg.id && msg.buffer) __bgAfterTick(msg);
	} catch (e) {
		console.error("[BetterGraph] isolation force failed:", e);
	}
	return transfer === undefined ? __bgRealPost(msg) : __bgRealPost(msg, transfer);
}

(function (postMessage) {
${simSource}
}).call(self, __bgPost);

__bgSim = self.onmessage;
self.onmessage = function (ev) {
	var d = ev.data;
	if (d && Object.prototype.hasOwnProperty.call(d, "bgIsolation")) {
		var st = __bgState;
		var cfg = d.bgIsolation;
		var prevKey = st.key;
		if (cfg && cfg.groupCount > 0) {
			st.groups = cfg.groups || {};
			st.groupCount = cfg.groupCount | 0;
			st.spacing = +cfg.spacing || 0;
			st.key = String(cfg.key || "");
		} else {
			st.groups = null; st.groupCount = 0; st.key = "";
		}
		__bgTopo++;
		if (st.key !== prevKey && __bgSim) {
			var m = { alpha: 0.3, run: true };
			if (st.rawLinks) m.links = __bgSetLinks(st.rawLinks);
			__bgSim.call(self, { data: m });
		}
		return;
	}
	if (d && d.links) {
		__bgState.rawLinks = d.links;
		var copy = {};
		for (var k in d) copy[k] = d[k];
		copy.links = __bgSetLinks(d.links);
		d = copy;
	}
	if (d && d.nodes) __bgTopo++;
	if (__bgSim) __bgSim.call(self, { data: d });
};

__bgRealPost({ ignore: true, bgReady: true });
`;
}

interface InternalSimNode {
	id: string;
	x: number | null;
	y: number | null;
}

interface InternalSimLink {
	source: { id: string };
	target: { id: string };
}

/** Subset of Obsidian's graph renderer touched by the bridge. */
export interface SimRenderer {
	worker?: Worker;
	nodes?: InternalSimNode[];
	links?: InternalSimLink[];
	destroyed?: boolean;
}

interface Route {
	renderer: SimRenderer;
	original: Worker;
	target: Worker;
	getForces: () => SimForces;
}

const ROUTE_KEY = "__betterGraphRoute";
const NATIVE_SIM_URL = "/sim.js";

/**
 * Reroutes a graph renderer's worker traffic to a BetterGraph worker. The
 * renderer's original `Worker` object is kept (its drag handlers hold a direct
 * reference to it); only its `postMessage` / `terminate` are redirected.
 */
export class IsolationBridge {
	private workerUrl: Promise<string | null> | null = null;
	private blobUrl: string | null = null;
	private routes = new Set<Route>();
	private pending = new WeakSet<object>();
	private latest = new WeakMap<object, IsolationConfig | null>();
	private unloaded = false;

	/** Records the config for a renderer and forwards it if already routed. */
	configure(renderer: SimRenderer, config: IsolationConfig | null): void {
		this.latest.set(renderer, config);
		const route = this.findRoute(renderer);
		if (route) {
			route.target.postMessage({ bgIsolation: config });
		}
	}

	/** Starts routing the renderer through the BetterGraph worker (async, idempotent). */
	attach(renderer: SimRenderer, getForces: () => SimForces): void {
		if (
			this.unloaded ||
			!renderer.worker ||
			this.pending.has(renderer) ||
			this.findRoute(renderer)
		) {
			return;
		}
		this.pending.add(renderer);
		void this.doAttach(renderer, getForces).finally(() => {
			this.pending.delete(renderer);
		});
	}

	/** Hands every graph back to a fresh native simulation worker. */
	unload(): void {
		this.unloaded = true;
		for (const route of Array.from(this.routes)) {
			try {
				const native = new Worker(NATIVE_SIM_URL, { name: "Graph Worker" });
				this.route(route.renderer, route.original, native, route.getForces);
			} catch (err) {
				console.warn("[BetterGraph] Could not restore native graph worker:", err);
				route.target.postMessage({ bgIsolation: null });
			}
		}
		this.routes.clear();
		if (this.blobUrl) {
			URL.revokeObjectURL(this.blobUrl);
			this.blobUrl = null;
		}
	}

	private findRoute(renderer: SimRenderer): Route | null {
		for (const route of this.routes) {
			if (route.renderer === renderer && route.original === renderer.worker) {
				return route;
			}
		}
		return null;
	}

	private async doAttach(
		renderer: SimRenderer,
		getForces: () => SimForces,
	): Promise<void> {
		const original = renderer.worker;
		if (!original) {
			return;
		}
		const url = await this.getWorkerUrl();
		if (!url || this.unloaded || renderer.destroyed || renderer.worker !== original) {
			return;
		}
		const target = await spawnReadyWorker(url);
		if (!target) {
			return;
		}
		if (this.unloaded || renderer.destroyed || renderer.worker !== original) {
			target.terminate();
			return;
		}
		const route = this.route(renderer, original, target, getForces);
		this.routes.add(route);
		target.postMessage({ bgIsolation: this.latest.get(renderer) ?? null });
	}

	private route(
		renderer: SimRenderer,
		original: Worker,
		target: Worker,
		getForces: () => SimForces,
	): Route {
		const holder = original as unknown as Record<string, unknown>;
		const previous = holder[ROUTE_KEY] as Worker | undefined;

		target.onmessage = (ev: MessageEvent) => {
			if ((ev.data as { bgReady?: boolean } | null)?.bgReady) {
				return;
			}
			const handler = original.onmessage;
			if (handler) {
				handler.call(original, ev);
			}
		};

		// Stop whatever simulation was running before (native or a previous route).
		Worker.prototype.terminate.call(original);
		if (previous && previous !== target) {
			previous.terminate();
		}

		const route: Route = { renderer, original, target, getForces };
		Object.defineProperty(original, "postMessage", {
			configurable: true,
			writable: true,
			value: (...args: unknown[]) =>
				(target.postMessage as (...a: unknown[]) => void)(...args),
		});
		Object.defineProperty(original, "terminate", {
			configurable: true,
			writable: true,
			value: () => {
				target.terminate();
				this.routes.delete(route);
			},
		});
		holder[ROUTE_KEY] = target;

		// Seed the new simulation with the current layout so nothing jumps.
		const nodes: Record<string, [number, number]> = {};
		for (const node of renderer.nodes ?? []) {
			if (
				typeof node.x === "number" &&
				typeof node.y === "number" &&
				Number.isFinite(node.x) &&
				Number.isFinite(node.y)
			) {
				nodes[node.id] = [node.x, node.y];
			} else {
				nodes[node.id] = [0, 0];
			}
		}
		const links: Array<[string, string]> = [];
		for (const link of renderer.links ?? []) {
			if (link?.source?.id !== undefined && link?.target?.id !== undefined) {
				links.push([link.source.id, link.target.id]);
			}
		}
		let forces: SimForces | undefined;
		try {
			forces = getForces();
		} catch {
			forces = undefined;
		}
		target.postMessage({ nodes, links, forces, alpha: 0.3, run: true });
		return route;
	}

	private getWorkerUrl(): Promise<string | null> {
		if (!this.workerUrl) {
			this.workerUrl = (async () => {
				try {
					const res = await fetch(NATIVE_SIM_URL);
					if (!res.ok) {
						throw new Error(`HTTP ${res.status}`);
					}
					const simSource = await res.text();
					if (!simSource.includes("onmessage")) {
						throw new Error("unexpected sim.js contents");
					}
					const blob = new Blob([buildWorkerSource(simSource)], {
						type: "text/javascript",
					});
					this.blobUrl = URL.createObjectURL(blob);
					return this.blobUrl;
				} catch (err) {
					console.warn(
						"[BetterGraph] Isolated clusters unavailable (could not load graph simulation):",
						err,
					);
					return null;
				}
			})();
		}
		return this.workerUrl;
	}
}

function spawnReadyWorker(url: string): Promise<Worker | null> {
	return new Promise((resolve) => {
		let worker: Worker;
		try {
			worker = new Worker(url, { name: "BetterGraph Graph Worker" });
		} catch (err) {
			console.warn("[BetterGraph] Could not start graph worker:", err);
			resolve(null);
			return;
		}
		const timer = window.setTimeout(() => {
			console.warn("[BetterGraph] Graph worker did not start in time.");
			worker.terminate();
			resolve(null);
		}, 5000);
		worker.onmessage = (ev: MessageEvent) => {
			if ((ev.data as { bgReady?: boolean } | null)?.bgReady) {
				window.clearTimeout(timer);
				worker.onmessage = null;
				resolve(worker);
			}
		};
		worker.onerror = (ev) => {
			window.clearTimeout(timer);
			console.warn("[BetterGraph] Graph worker failed to start:", ev);
			worker.terminate();
			resolve(null);
		};
	});
}
