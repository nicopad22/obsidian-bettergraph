import { describe, expect, it } from "vitest";
import { matchesGroupQuery, resolveGroupIndex } from "../src/graph/GroupMatcher";
import { GraphColorGroup, NoteMetadata } from "../src/types";

const sampleNote: NoteMetadata = {
	path: "Projects/BetterGraph/Design Doc.md",
	basename: "Design Doc",
	name: "Design Doc.md",
	tags: ["#project", "#work/obsidian"],
	frontmatter: {
		status: "active",
		priority: 1,
		owners: ["Alice", "Bob"],
	},
};

describe("GroupMatcher", () => {
	it("matches path:, file:, and tag: (including nested tags)", () => {
		expect(matchesGroupQuery(sampleNote, "path:Projects/BetterGraph")).toBe(
			true,
		);
		expect(matchesGroupQuery(sampleNote, 'path:"Projects/Other"')).toBe(
			false,
		);
		expect(matchesGroupQuery(sampleNote, "file:Design")).toBe(true);
		expect(matchesGroupQuery(sampleNote, "tag:#project")).toBe(true);
		expect(matchesGroupQuery(sampleNote, "tag:work")).toBe(true);
		expect(matchesGroupQuery(sampleNote, "#work/obsidian")).toBe(true);
		expect(matchesGroupQuery(sampleNote, "tag:#personal")).toBe(false);
	});

	it("matches frontmatter [prop] and [prop:value]", () => {
		expect(matchesGroupQuery(sampleNote, "[status]")).toBe(true);
		expect(matchesGroupQuery(sampleNote, "[status:active]")).toBe(true);
		expect(matchesGroupQuery(sampleNote, "[status:archived]")).toBe(false);
		expect(matchesGroupQuery(sampleNote, "[owners:alice]")).toBe(true);
		expect(matchesGroupQuery(sampleNote, "[missing]")).toBe(false);
	});

	it("supports boolean AND, OR, negation -, parentheses, and regex", () => {
		expect(
			matchesGroupQuery(sampleNote, "path:Projects -tag:#archived"),
		).toBe(true);
		expect(
			matchesGroupQuery(sampleNote, "path:Projects -tag:#project"),
		).toBe(false);
		expect(
			matchesGroupQuery(
				sampleNote,
				"(path:Archive OR tag:#work) [status:active]",
			),
		).toBe(true);
		expect(matchesGroupQuery(sampleNote, "/BetterGraph\\/.*Doc/i")).toBe(
			true,
		);
	});

	it("resolves first matching group index (first-match-wins)", () => {
		const groups: GraphColorGroup[] = [
			{ query: "path:Archive", color: { a: 1, rgb: 111 } },
			{ query: "tag:#project", color: { a: 1, rgb: 222 } },
			{ query: "path:Projects", color: { a: 1, rgb: 333 } },
		];

		expect(resolveGroupIndex(sampleNote, groups)).toBe(1);
		expect(
			resolveGroupIndex(
				{
					path: "Random/Note.md",
					basename: "Note",
					name: "Note.md",
					tags: [],
				},
				groups,
			),
		).toBe(-1);
	});
});
