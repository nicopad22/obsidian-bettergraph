import { describe, expect, it } from "vitest";
import {
	findSilentWikilinksInLine,
	formatSilentLinkLabel,
	isSilentDisplayText,
	toggleSilentModifierInLine,
} from "../src/silent-links/SilentLinkParser";

describe("SilentLinkParser", () => {
	describe("isSilentDisplayText", () => {
		it("detects silent modifier prefix", () => {
			expect(isSilentDisplayText("*", "*")).toBe(true);
			expect(isSilentDisplayText("*Custom Alias", "*")).toBe(true);
			expect(isSilentDisplayText("Normal Alias", "*")).toBe(false);
			expect(isSilentDisplayText(undefined, "*")).toBe(false);
			expect(isSilentDisplayText("*Alias", "")).toBe(false);
		});
	});

	describe("formatSilentLinkLabel", () => {
		it("returns stripped alias when non-bare", () => {
			expect(formatSilentLinkLabel("My Note", "*Custom", "*")).toBe(
				"Custom",
			);
			expect(formatSilentLinkLabel("Folder/Note#H1", "*Read more", "*")).toBe(
				"Read more",
			);
		});

		it("derives clean label for bare modifier links", () => {
			expect(formatSilentLinkLabel("My Note", "*", "*")).toBe("My Note");
			expect(formatSilentLinkLabel("Projects/Alpha.md", "*", "*")).toBe(
				"Alpha",
			);
			expect(formatSilentLinkLabel("My Note#Section 2", "*", "*")).toBe(
				"My Note > Section 2",
			);
			expect(formatSilentLinkLabel("My Note#^block123", "*", "*")).toBe(
				"My Note",
			);
			expect(formatSilentLinkLabel("#Local Heading", "*", "*")).toBe(
				"Local Heading",
			);
		});
	});

	describe("findSilentWikilinksInLine", () => {
		it("finds silent wikilinks and skips embeds and inline code", () => {
			const line =
				"See [[Note A|*]], ![[Embed|*]], `[[Code|*]]`, and [[Dir/Note B|*Alias B]].";
			const matches = findSilentWikilinksInLine(line, "*");

			expect(matches).toHaveLength(2);
			expect(matches[0]).toMatchObject({
				target: "Note A",
				displayText: "*",
				isBareModifier: true,
			});
			expect(line.slice(matches[0].fullFrom, matches[0].fullTo)).toBe(
				"[[Note A|*]]",
			);
			expect(
				line.slice(matches[0].modifierPos, matches[0].modifierPos + 1),
			).toBe("*");

			expect(matches[1]).toMatchObject({
				target: "Dir/Note B",
				displayText: "*Alias B",
				isBareModifier: false,
			});
			expect(line.slice(matches[1].fullFrom, matches[1].fullTo)).toBe(
				"[[Dir/Note B|*Alias B]]",
			);
		});
	});

	describe("toggleSilentModifierInLine", () => {
		it("toggles [[Note]] <-> [[Note|*]]", () => {
			const line = "Go to [[Note]] now";
			const res1 = toggleSilentModifierInLine(line, 9, "*");
			expect(res1.changed).toBe(true);
			expect(res1.updatedLine).toBe("Go to [[Note|*]] now");

			const res2 = toggleSilentModifierInLine(res1.updatedLine, 9, "*");
			expect(res2.changed).toBe(true);
			expect(res2.updatedLine).toBe("Go to [[Note]] now");
		});

		it("toggles [[Note|Alias]] <-> [[Note|*Alias]]", () => {
			const line = "See [[Note|Alias]] here";
			const res1 = toggleSilentModifierInLine(line, 13, "*");
			expect(res1.changed).toBe(true);
			expect(res1.updatedLine).toBe("See [[Note|*Alias]] here");
			expect(res1.newCursorCh).toBe(14);

			const res2 = toggleSilentModifierInLine(
				res1.updatedLine,
				res1.newCursorCh,
				"*",
			);
			expect(res2.changed).toBe(true);
			expect(res2.updatedLine).toBe("See [[Note|Alias]] here");
			expect(res2.newCursorCh).toBe(13);
		});

		it("ignores embeds and cursor outside wikilink", () => {
			expect(
				toggleSilentModifierInLine("![[Image]]", 4, "*").changed,
			).toBe(false);
			expect(
				toggleSilentModifierInLine("Text [[Note]]", 1, "*").changed,
			).toBe(false);
		});
	});
});
