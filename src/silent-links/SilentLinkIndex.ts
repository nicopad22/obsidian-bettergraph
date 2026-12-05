import { App, TFile, parseLinktext } from "obsidian";
import { isSilentDisplayText } from "./SilentLinkParser";

function setsEqual(a: Set<string> | undefined, b: Set<string>): boolean {
	if (!a) {
		return b.size === 0;
	}
	if (a.size !== b.size) {
		return false;
	}
	for (const item of b) {
		if (!a.has(item)) {
			return false;
		}
	}
	return true;
}

function isLinkCacheSilent(
	displayText: string | undefined,
	original: string | undefined,
	modifier: string,
): boolean {
	if (!modifier) {
		return false;
	}
	if (isSilentDisplayText(displayText, modifier)) {
		return true;
	}
	if (original && original.startsWith("[[") && original.endsWith("]]")) {
		const inner = original.slice(2, -2);
		const pipeIdx = inner.indexOf("|");
		if (pipeIdx !== -1) {
			const alias = inner.slice(pipeIdx + 1);
			return alias.startsWith(modifier);
		}
	}
	return false;
}

/**
 * Maintains an in-memory map of sourcePath -> Set<targetPath> for pairs where
 * every link from sourcePath to targetPath uses the silent modifier.
 * Uses Obsidian's MetadataCache exclusively (zero extra disk reads).
 */
export class SilentLinkIndex {
	private silentEdges = new Map<string, Set<string>>();

	constructor(
		private readonly app: App,
		private getModifier: () => string,
	) {}

	getSilentEdges(): Map<string, Set<string>> {
		return this.silentEdges;
	}

	rebuildAll(): void {
		this.silentEdges.clear();
		for (const file of this.app.vault.getMarkdownFiles()) {
			this.updateFile(file);
		}
	}

	removeFile(path: string): boolean {
		return this.silentEdges.delete(path);
	}

	renameFile(oldPath: string, newFile: TFile): boolean {
		const hadOld = this.silentEdges.delete(oldPath);
		const updated = this.updateFile(newFile);
		return hadOld || updated;
	}

	/**
	 * Recomputes silent edges for a single Markdown file.
	 * Returns true if the file's silent edge set changed.
	 */
	updateFile(file: TFile): boolean {
		const modifier = this.getModifier();
		const cache = this.app.metadataCache.getFileCache(file);
		const links = cache?.links;

		if (!modifier || !links || links.length === 0) {
			const hadPrev =
				(this.silentEdges.get(file.path)?.size ?? 0) > 0;
			this.silentEdges.delete(file.path);
			return hadPrev;
		}

		const edgeFlags = new Map<
			string,
			{ hasSilent: boolean; hasNormal: boolean }
		>();

		for (const linkCache of links) {
			const parsed = parseLinktext(linkCache.link);
			const dest =
				parsed.path === ""
					? file
					: this.app.metadataCache.getFirstLinkpathDest(
							parsed.path,
							file.path,
						);
			if (!dest) {
				continue;
			}

			let entry = edgeFlags.get(dest.path);
			if (!entry) {
				entry = { hasSilent: false, hasNormal: false };
				edgeFlags.set(dest.path, entry);
			}

			if (
				isLinkCacheSilent(
					linkCache.displayText,
					linkCache.original,
					modifier,
				)
			) {
				entry.hasSilent = true;
			} else {
				entry.hasNormal = true;
			}
		}

		const nextSet = new Set<string>();
		for (const [targetPath, flags] of edgeFlags.entries()) {
			if (flags.hasSilent && !flags.hasNormal) {
				nextSet.add(targetPath);
			}
		}

		const prevSet = this.silentEdges.get(file.path);
		if (setsEqual(prevSet, nextSet)) {
			return false;
		}

		if (nextSet.size === 0) {
			this.silentEdges.delete(file.path);
		} else {
			this.silentEdges.set(file.path, nextSet);
		}
		return true;
	}
}
