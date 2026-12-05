import { MarkdownPostProcessor } from "obsidian";
import { BetterGraphSettings } from "../types";
import {
	formatSilentLinkLabel,
	isSilentDisplayText,
} from "./SilentLinkParser";

/**
 * Creates a Reading View markdown post-processor that strips the silent link
 * modifier from rendered internal links and adds clean styling classes.
 */
export function createSilentLinkPostProcessor(
	getSettings: () => BetterGraphSettings,
): MarkdownPostProcessor {
	return (el) => {
		const settings = getSettings();
		const modifier = settings.silentLinkModifier;
		if (!modifier) {
			return;
		}

		const anchors = el.querySelectorAll<HTMLAnchorElement>("a.internal-link");
		for (const anchor of Array.from(anchors)) {
			const text = anchor.textContent ?? "";
			if (!isSilentDisplayText(text, modifier)) {
				continue;
			}

			const href =
				anchor.dataset.href ?? anchor.getAttribute("href") ?? "";
			const cleanLabel = formatSilentLinkLabel(href, text, modifier);
			if (cleanLabel) {
				anchor.textContent = cleanLabel;
			}

			anchor.classList.add("bettergraph-silent-link");
			if (settings.styleSilentLinks) {
				anchor.classList.add("bettergraph-silent-link-styled");
			}
			if (!anchor.getAttribute("aria-label")) {
				anchor.setAttribute(
					"aria-label",
					`${cleanLabel || href} (hidden from Graph View)`,
				);
			}
		}
	};
}
