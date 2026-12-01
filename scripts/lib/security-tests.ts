/**
 * 必須セキュリティテストの存在検査（quality.md 3.3）。
 *
 * ID の一覧の正本はこの配列（quality.md 3.3 の表と一致させる）。
 * テスト名に `[SEC-04]` の形で ID を含める。`.skip`・`.todo` のテストは数えない。
 */
export const SECURITY_TEST_IDS = [
	"SEC-01",
	"SEC-02",
	"SEC-03",
	"SEC-04",
	"SEC-05",
	"SEC-06",
	"SEC-07",
	"SEC-08",
	"SEC-09",
	"SEC-10",
	"SEC-11",
	"SEC-12",
	"SEC-13",
	"SEC-14",
	"SEC-15",
	"SEC-16",
	"SEC-17",
	"SEC-18",
	"SEC-19",
	"SEC-20",
	"SEC-21",
	"SEC-22",
	"SEC-E1",
	"SEC-E2",
	"SEC-E3",
] as const;

const ID_PATTERN = /\[(SEC-E?[0-9]+)\]/g;
/** `it` / `test` と、その修飾（`.each`、`.skip` など）、続く `(` またはタグつきテンプレートの開始。 */
const TEST_CALL_PATTERN = /(?<![A-Za-z0-9_$.])(?:it|test)((?:\s*\.\s*[A-Za-z]+)*)\s*([(`])/g;
/** これらの修飾は、テスト名の前にもう1つ引数の組を取る: `it.each(table)("name", ...)`。 */
const CURRIED_MODIFIERS: ReadonlySet<string> = new Set(["each", "for", "skipIf", "runIf"]);
const DISABLED_MODIFIERS: ReadonlySet<string> = new Set([
	"skip",
	"todo",
	"skipIf",
	"runIf",
	"fails",
	"fail",
	"fixme",
]);
const DISABLED_SUITE_PATTERN =
	/(?<![A-Za-z0-9_$])(?:describe|suite)(?:\s*\.\s*[A-Za-z]+)*\s*\.\s*(?:skip|todo|skipIf|runIf|fixme)\b|(?<![A-Za-z0-9_$.])x(?:describe|it|test)\s*\(/;

export interface ScanResult {
	/** ID → その ID を名前に含む有効なテストの数 */
	counts: Map<string, number>;
	problems: string[];
}

interface Masked {
	/** コメントを空白にしたもの（文字列の中身は残す）。位置は元のまま */
	withoutComments: string;
	/** コメントと文字列の中身を空白にしたもの（引用符は残す）。位置は元のまま */
	codeOnly: string;
}

/**
 * コメントと文字列を見分けて、位置を保ったまま空白に置き換える。
 * テストファイルに出てくる範囲の構文（文字列、テンプレート、行・ブロックコメント）だけを扱う。
 */
function mask(content: string): Masked {
	const withoutComments = content.split("");
	const codeOnly = content.split("");
	const blankBoth = (index: number) => {
		if (content.charAt(index) !== "\n") {
			withoutComments[index] = " ";
			codeOnly[index] = " ";
		}
	};
	const blankCode = (index: number) => {
		if (content.charAt(index) !== "\n") codeOnly[index] = " ";
	};

	let i = 0;
	const length = content.length;

	const skipString = (quote: string): void => {
		// i は開き引用符の位置
		i += 1;
		while (i < length) {
			const char = content.charAt(i);
			if (char === "\\") {
				blankCode(i);
				blankCode(i + 1);
				i += 2;
				continue;
			}
			if (char === quote) {
				i += 1;
				return;
			}
			if (quote === "`" && char === "$" && content.charAt(i + 1) === "{") {
				// テンプレートの式。対応する } まで（入れ子の文字列も含めて）文字列の中身として扱う
				let depth = 0;
				while (i < length) {
					const inner = content.charAt(i);
					blankCode(i);
					if (inner === "{") depth += 1;
					if (inner === "}") {
						depth -= 1;
						if (depth === 0) {
							i += 1;
							break;
						}
					}
					i += 1;
				}
				continue;
			}
			if (quote !== "`" && char === "\n") return; // 閉じていない文字列
			blankCode(i);
			i += 1;
		}
	};

	while (i < length) {
		const char = content.charAt(i);
		const next = content.charAt(i + 1);
		if (char === "/" && next === "/") {
			while (i < length && content.charAt(i) !== "\n") {
				blankBoth(i);
				i += 1;
			}
		} else if (char === "/" && next === "*") {
			while (i < length && !(content.charAt(i) === "*" && content.charAt(i + 1) === "/")) {
				blankBoth(i);
				i += 1;
			}
			blankBoth(i);
			blankBoth(i + 1);
			i += 2;
		} else if (char === '"' || char === "'" || char === "`") {
			skipString(char);
		} else {
			i += 1;
		}
	}
	return { withoutComments: withoutComments.join(""), codeOnly: codeOnly.join("") };
}

/** `open`（`(` の位置）に対応する `)` の次の位置。対応が無ければ -1。 */
function skipParens(code: string, open: number): number {
	let depth = 0;
	for (let i = open; i < code.length; i += 1) {
		const char = code.charAt(i);
		if (char === "(") depth += 1;
		else if (char === ")") {
			depth -= 1;
			if (depth === 0) return i + 1;
		}
	}
	return -1;
}

function skipWhitespace(code: string, from: number): number {
	let i = from;
	while (i < code.length && /\s/.test(code.charAt(i))) i += 1;
	return i;
}

function lineOf(content: string, index: number): number {
	return content.slice(0, index).split("\n").length;
}

/**
 * テストファイル1つを調べる。
 *
 * - 数えるのは、`it(...)` / `test(...)`（`.each(...)` などの修飾つきを含む）の第1引数（テスト名）に
 *   書かれた ID だけ。`.skip`・`.todo` などで無効化されたテストは数えない
 * - テスト名以外（describe の名前、変数など）に書かれた ID は問題として報告する
 * - 無効化された describe の中かどうかまでは追わない。代わりに、ID を含むファイルに
 *   `describe.skip` や、テスト本体の中の `test.skip(条件)` などがあれば問題として報告する
 */
export function scanTestFile(file: string, content: string): ScanResult {
	const counts = new Map<string, number>();
	const problems: string[] = [];
	const { withoutComments, codeOnly } = mask(content);

	const idMatches = [...withoutComments.matchAll(ID_PATTERN)];
	if (idMatches.length === 0) return { counts, problems };

	/** テスト名の範囲（開始、終了、有効かどうか） */
	const titles: Array<{ start: number; end: number; enabled: boolean }> = [];

	for (const match of codeOnly.matchAll(TEST_CALL_PATTERN)) {
		const modifiers = (match[1] ?? "")
			.split(".")
			.map((part) => part.trim())
			.filter((part) => part.length > 0);
		// Playwright の test.describe / test.beforeEach / test.use などはテストではない
		if (
			modifiers.some(
				(name) =>
					!CURRIED_MODIFIERS.has(name) &&
					!DISABLED_MODIFIERS.has(name) &&
					!["only", "concurrent", "sequential", "serial", "parallel", "slow"].includes(name),
			)
		) {
			continue;
		}
		let position = match.index + match[0].length - 1; // `(` または ` の位置
		const last = modifiers.at(-1);
		if (last !== undefined && CURRIED_MODIFIERS.has(last)) {
			if (codeOnly.charAt(position) === "`") {
				const close = codeOnly.indexOf("`", position + 1);
				if (close === -1) continue;
				position = skipWhitespace(codeOnly, close + 1);
			} else {
				const after = skipParens(codeOnly, position);
				if (after === -1) continue;
				position = skipWhitespace(codeOnly, after);
			}
			if (codeOnly.charAt(position) !== "(") continue;
		} else if (codeOnly.charAt(position) !== "(") {
			continue;
		}

		const enabled = !modifiers.some((name) => DISABLED_MODIFIERS.has(name));
		const titleStart = skipWhitespace(codeOnly, position + 1);
		const quote = codeOnly.charAt(titleStart);
		if (quote !== '"' && quote !== "'" && quote !== "`") {
			// 第1引数が文字列でない。Playwright の test.skip(条件) / test.fixme() など
			if (!enabled) {
				problems.push(
					`${file}:${lineOf(content, match.index)}: 必須セキュリティテストを含むファイルで、条件つきの skip / fixme を使わないでください`,
				);
			}
			continue;
		}
		const titleEnd = codeOnly.indexOf(quote, titleStart + 1);
		if (titleEnd === -1) continue;
		titles.push({ start: titleStart, end: titleEnd, enabled });
	}

	for (const match of idMatches) {
		const id = match[1];
		if (!id) continue;
		const title = titles.find((span) => match.index > span.start && match.index < span.end);
		if (!title) {
			problems.push(
				`${file}:${lineOf(content, match.index)}: [${id}] はテスト名（it / test の第1引数）に書いてください`,
			);
			continue;
		}
		if (title.enabled) counts.set(id, (counts.get(id) ?? 0) + 1);
	}

	if (DISABLED_SUITE_PATTERN.test(codeOnly)) {
		problems.push(
			`${file}: 必須セキュリティテストを含むファイルで describe.skip / describe.todo / xit などを使わないでください`,
		);
	}
	return { counts, problems };
}

export interface CheckInput {
	files: Array<{ file: string; content: string }>;
	pending: readonly string[];
	requireEmpty: boolean;
}

/** 問題の一覧を返す。空なら合格。 */
export function checkSecurityTests(input: CheckInput): {
	problems: string[];
	counts: Map<string, number>;
} {
	const problems: string[] = [];
	const counts = new Map<string, number>();
	for (const { file, content } of input.files) {
		const result = scanTestFile(file, content);
		problems.push(...result.problems);
		for (const [id, count] of result.counts) counts.set(id, (counts.get(id) ?? 0) + count);
	}

	const known: ReadonlySet<string> = new Set(SECURITY_TEST_IDS);
	const pending = new Set(input.pending);

	for (const id of counts.keys()) {
		if (!known.has(id)) problems.push(`${id}: 一覧に無い ID がテスト名に使われています`);
	}
	for (const id of pending) {
		if (!known.has(id))
			problems.push(`${id}: security-tests.pending.json に一覧に無い ID があります`);
	}
	if (new Set(input.pending).size !== input.pending.length) {
		problems.push("security-tests.pending.json に重複した ID があります");
	}

	for (const id of SECURITY_TEST_IDS) {
		const count = counts.get(id) ?? 0;
		if (pending.has(id)) {
			if (count > 0) {
				problems.push(
					`${id}: テストがあるのに pending に残っています（security-tests.pending.json から外す）`,
				);
			}
		} else if (count === 0) {
			problems.push(`${id}: テストがありません（テスト名に [${id}] を含むテストが必要）`);
		}
	}

	if (input.requireEmpty && pending.size > 0) {
		problems.push(`--require-empty: pending が空ではありません（${[...pending].join(", ")}）`);
	}
	return { problems, counts };
}
