import { GraphColorGroup, NoteMetadata } from "../types";

type AstNode =
	| { type: "and"; left: AstNode; right: AstNode }
	| { type: "or"; left: AstNode; right: AstNode }
	| { type: "not"; child: AstNode }
	| { type: "term"; raw: string; quoted: boolean };

interface Token {
	kind: "lparen" | "rparen" | "or" | "minus" | "term";
	value: string;
	quoted?: boolean;
}

function tokenize(query: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;

	while (i < query.length) {
		const ch = query[i];
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if (ch === "(") {
			tokens.push({ kind: "lparen", value: "(" });
			i++;
			continue;
		}
		if (ch === ")") {
			tokens.push({ kind: "rparen", value: ")" });
			i++;
			continue;
		}
		if (ch === "-" && i + 1 < query.length && !/\s/.test(query[i + 1])) {
			tokens.push({ kind: "minus", value: "-" });
			i++;
			continue;
		}

		// Bracketed property query: [prop] or [prop:value] or [prop:"quoted value"]
		if (ch === "[") {
			let j = i + 1;
			let inQuote = false;
			while (j < query.length) {
				if (query[j] === '"' && query[j - 1] !== "\\") {
					inQuote = !inQuote;
				} else if (query[j] === "]" && !inQuote) {
					j++;
					break;
				}
				j++;
			}
			tokens.push({
				kind: "term",
				value: query.slice(i, j),
				quoted: false,
			});
			i = j;
			continue;
		}

		// Quoted string "..."
		if (ch === '"') {
			let j = i + 1;
			let buf = "";
			while (j < query.length) {
				if (query[j] === "\\" && j + 1 < query.length) {
					buf += query[j + 1];
					j += 2;
					continue;
				}
				if (query[j] === '"') {
					j++;
					break;
				}
				buf += query[j];
				j++;
			}
			tokens.push({ kind: "term", value: buf, quoted: true });
			i = j;
			continue;
		}

		// Regex /pattern/flags
		if (ch === "/") {
			let j = i + 1;
			let closed = false;
			while (j < query.length) {
				if (query[j] === "\\" && j + 1 < query.length) {
					j += 2;
					continue;
				}
				if (query[j] === "/") {
					j++;
					closed = true;
					while (j < query.length && /[gimsuy]/.test(query[j])) {
						j++;
					}
					break;
				}
				j++;
			}
			if (closed) {
				tokens.push({
					kind: "term",
					value: query.slice(i, j),
					quoted: false,
				});
				i = j;
				continue;
			}
		}

		// Unquoted term, possibly containing a quoted value after colon e.g. path:"My Folder"
		let j = i;
		let buf = "";
		while (j < query.length && !/[\s()]/.test(query[j])) {
			if (query[j] === '"') {
				j++;
				while (j < query.length) {
					if (query[j] === "\\" && j + 1 < query.length) {
						buf += query[j + 1];
						j += 2;
						continue;
					}
					if (query[j] === '"') {
						j++;
						break;
					}
					buf += query[j];
					j++;
				}
			} else {
				buf += query[j];
				j++;
			}
		}

		if (buf === "OR") {
			tokens.push({ kind: "or", value: "OR" });
		} else if (buf.length > 0) {
			tokens.push({ kind: "term", value: buf, quoted: false });
		}
		i = j;
	}

	return tokens;
}

class QueryParser {
	private pos = 0;

	constructor(private readonly tokens: Token[]) {}

	parse(): AstNode | null {
		if (this.tokens.length === 0) {
			return null;
		}
		return this.parseOr();
	}

	private peek(): Token | undefined {
		return this.tokens[this.pos];
	}

	private consume(): Token {
		return this.tokens[this.pos++];
	}

	private parseOr(): AstNode | null {
		let left = this.parseAnd();
		if (!left) {
			return null;
		}
		while (this.peek()?.kind === "or") {
			this.consume();
			const right = this.parseAnd();
			if (!right) {
				break;
			}
			left = { type: "or", left, right };
		}
		return left;
	}

	private parseAnd(): AstNode | null {
		let left = this.parseUnary();
		if (!left) {
			return null;
		}
		while (true) {
			const next = this.peek();
			if (!next || next.kind === "rparen" || next.kind === "or") {
				break;
			}
			const right = this.parseUnary();
			if (!right) {
				break;
			}
			left = { type: "and", left, right };
		}
		return left;
	}

	private parseUnary(): AstNode | null {
		const next = this.peek();
		if (!next) {
			return null;
		}
		if (next.kind === "minus") {
			this.consume();
			const child = this.parseUnary();
			if (!child) {
				return null;
			}
			return { type: "not", child };
		}
		if (next.kind === "lparen") {
			this.consume();
			const inner = this.parseOr();
			if (this.peek()?.kind === "rparen") {
				this.consume();
			}
			return inner;
		}
		if (next.kind === "term") {
			this.consume();
			return { type: "term", raw: next.value, quoted: Boolean(next.quoted) };
		}
		// Unexpected token (e.g. stray ')' or 'OR'): skip safely
		this.consume();
		return null;
	}
}

function normalizeTag(tag: string): string {
	const trimmed = tag.trim().toLowerCase();
	if (!trimmed) {
		return "";
	}
	return trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
}

function stripOuterQuotes(value: string): string {
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		return value.slice(1, -1);
	}
	return value;
}

function matchFrontmatterProperty(
	frontmatter: Record<string, unknown> | undefined,
	expr: string,
): boolean {
	if (!frontmatter) {
		return false;
	}
	const colonIdx = expr.indexOf(":");
	const propName = (colonIdx === -1 ? expr : expr.slice(0, colonIdx)).trim();
	const expectedRaw =
		colonIdx === -1 ? undefined : stripOuterQuotes(expr.slice(colonIdx + 1).trim());

	if (!propName) {
		return false;
	}

	const keyMatch = Object.keys(frontmatter).find(
		(k) => k.toLowerCase() === propName.toLowerCase(),
	);
	if (!keyMatch) {
		return false;
	}

	const propVal = frontmatter[keyMatch];
	if (expectedRaw === undefined || expectedRaw === "") {
		return propVal !== undefined && propVal !== null;
	}

	const needle = expectedRaw.toLowerCase();
	if (Array.isArray(propVal)) {
		return propVal.some((item) =>
			String(item).toLowerCase().includes(needle),
		);
	}
	if (propVal === null || propVal === undefined) {
		return false;
	}
	return String(propVal).toLowerCase().includes(needle);
}

function matchTerm(
	note: NoteMetadata,
	raw: string,
	quoted: boolean,
): boolean {
	const normPath = note.path.replace(/\\/g, "/").toLowerCase();
	const normName = note.name.toLowerCase();
	const normBasename = note.basename.toLowerCase();

	if (quoted) {
		const needle = raw.toLowerCase();
		return normPath.includes(needle) || normBasename.includes(needle);
	}

	// Bracketed property [prop] or [prop:value]
	if (raw.startsWith("[") && raw.endsWith("]") && raw.length >= 2) {
		return matchFrontmatterProperty(note.frontmatter, raw.slice(1, -1));
	}

	// Regex /pattern/flags
	if (raw.startsWith("/") && raw.length > 2) {
		const lastSlash = raw.lastIndexOf("/");
		if (lastSlash > 0) {
			const pattern = raw.slice(1, lastSlash);
			const flags = raw.slice(lastSlash + 1);
			try {
				const re = new RegExp(pattern, flags);
				return re.test(note.path) || re.test(note.name);
			} catch {
				return false;
			}
		}
	}

	// Inline tag shorthand #tag
	if (raw.startsWith("#")) {
		const needle = normalizeTag(raw);
		return note.tags.some((t) => {
			const nt = normalizeTag(t);
			return nt === needle || nt.startsWith(`${needle}/`);
		});
	}

	const colonIdx = raw.indexOf(":");
	if (colonIdx > 0) {
		const op = raw.slice(0, colonIdx).toLowerCase();
		const arg = stripOuterQuotes(raw.slice(colonIdx + 1));

		switch (op) {
			case "path": {
				const needle = arg.replace(/\\/g, "/").toLowerCase();
				return normPath.includes(needle);
			}
			case "file": {
				const needle = arg.toLowerCase();
				return (
					normName.includes(needle) || normBasename.includes(needle)
				);
			}
			case "tag": {
				const needle = normalizeTag(arg);
				if (!needle) {
					return false;
				}
				return note.tags.some((t) => {
					const nt = normalizeTag(t);
					return nt === needle || nt.startsWith(`${needle}/`);
				});
			}
			default:
				break;
		}
	}

	const needle = raw.toLowerCase();
	return normPath.includes(needle) || normBasename.includes(needle);
}

function evalAst(node: AstNode, note: NoteMetadata): boolean {
	switch (node.type) {
		case "and":
			return evalAst(node.left, note) && evalAst(node.right, note);
		case "or":
			return evalAst(node.left, note) || evalAst(node.right, note);
		case "not":
			return !evalAst(node.child, note);
		case "term":
			return matchTerm(note, node.raw, node.quoted);
	}
}

/**
 * Evaluates an Obsidian Graph View color-group query string against note metadata.
 */
export function matchesGroupQuery(note: NoteMetadata, query: string): boolean {
	const trimmed = query.trim();
	if (!trimmed) {
		return false;
	}
	const ast = new QueryParser(tokenize(trimmed)).parse();
	if (!ast) {
		return false;
	}
	return evalAst(ast, note);
}

/**
 * Resolves the first matching color group index (0-based), matching Obsidian's
 * first-match-wins behavior. Returns -1 if no group matches.
 */
export function resolveGroupIndex(
	note: NoteMetadata,
	colorGroups: GraphColorGroup[],
): number {
	for (let i = 0; i < colorGroups.length; i++) {
		if (matchesGroupQuery(note, colorGroups[i].query)) {
			return i;
		}
	}
	return -1;
}
