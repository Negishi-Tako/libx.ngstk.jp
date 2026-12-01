/**
 * Biome の規則では表現できない禁止事項の検査（quality.md 2章・3.1、implementation-plan.md M5・M6）。
 * `npm run check` の中で実行する。コメント行は対象外。
 */
import fs from "node:fs";
import path from "node:path";
import { listFiles } from "./lib/files";
import { fromRoot, ROOT } from "./lib/paths";

interface Rule {
	name: string;
	message: string;
	/** 対象のディレクトリ（リポジトリのルートからの相対パス） */
	directories: string[];
	/** 対象のファイル名 */
	files: RegExp;
	/** 対象外のファイル（相対パス） */
	except?: RegExp;
	pattern: RegExp;
	/** コメント行も対象にする */
	includeComments?: boolean;
}

const SOURCE = /\.(ts|tsx)$/;
const TESTS = /(\.test\.tsx?$|\/test\/)/;

const RULES: Rule[] = [
	{
		name: "no-math-random",
		message:
			"Math.random() は使えません。乱数は apps/api/src/lib/random.ts（crypto.getRandomValues）を使ってください。",
		directories: ["apps/api/src", "apps/web/src", "packages/shared/src"],
		files: SOURCE,
		pattern: /\bMath\s*\.\s*random\b/,
	},
	{
		name: "no-new-function",
		message: "new Function / eval は使えません。",
		directories: ["apps/api/src", "apps/web/src", "packages/shared/src"],
		files: SOURCE,
		pattern: /\bnew\s+Function\s*\(|\beval\s*\(/,
	},
	{
		name: "no-inner-html",
		message: "innerHTML / outerHTML への代入、insertAdjacentHTML、document.write は使えません。",
		directories: ["apps/api/src", "apps/web/src", "packages/shared/src"],
		files: SOURCE,
		pattern:
			/\.(innerHTML|outerHTML)\s*[+]?=[^=]|\binsertAdjacentHTML\s*\(|\bdocument\s*\.\s*write(ln)?\s*\(/,
	},
	{
		name: "web-api-type-import-only",
		message:
			'apps/web が @libx/api から import できるのは `import type { ... } from "@libx/api"` の形だけです（インラインの type 修飾子も不可）。',
		directories: ["apps/web"],
		files: SOURCE,
		// `import type {...} from "@libx/api"` 以外の、@libx/api を参照する import / export / 動的 import / require
		pattern:
			/^(?!\s*import\s+type\s+\{[^}]*\}\s+from\s+["']@libx\/api["'];?\s*$).*(?:\bfrom\s+["']@libx\/api(?:\/[^"']*)?["']|\bimport\s*\(\s*["']@libx\/api|\brequire\s*\(\s*["']@libx\/api|^\s*import\s+["']@libx\/api)/,
	},
	{
		name: "web-no-inline-style",
		message:
			"インラインスタイル属性は使えません（CSP の style-src 'self' に違反する）。スタイルは CSS ファイルに書いてください。",
		directories: ["apps/web/src"],
		files: /\.tsx$/,
		pattern: /\bstyle\s*=\s*[{"']/,
	},
	{
		name: "api-no-cache-api",
		message:
			"Cache API は使えません。公開系の応答をサーバー側でキャッシュしない（architecture.md 6章）。",
		directories: ["apps/api/src"],
		files: SOURCE,
		pattern: /\bcaches\s*\.\s*(default|open)\b/,
	},
	{
		name: "api-no-db-transaction",
		message:
			"db.transaction() は使えません。db.batch() か条件つきの単文で書いてください（architecture.md 3.3）。",
		directories: ["apps/api/src"],
		files: SOURCE,
		pattern: /\.transaction\s*\(/,
	},
	{
		name: "api-no-forwarded-for",
		message: "X-Forwarded-For は使えません。IP は CF-Connecting-IP から取ります（api.md 7章）。",
		directories: ["apps/api/src"],
		files: SOURCE,
		pattern: /x-forwarded-for/i,
	},
	{
		name: "no-raw-control-characters",
		message:
			"ソースに制御文字・書式文字（Bidi 制御、ゼロ幅文字など）を直接書けません。エスケープ（\\u202E など）で書いてください。",
		directories: ["apps/api", "apps/web/src", "packages/shared", "e2e/tests", "scripts"],
		files: SOURCE,
		// タブ以外の Cc、Cf（ZWJ を含む）、行区切り
		pattern: /(?!\t)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u,
		includeComments: true,
	},
	{
		name: "api-src-no-test-import",
		message: "apps/api/src から apps/api/test を import できません。",
		directories: ["apps/api/src"],
		files: SOURCE,
		except: TESTS,
		pattern: /\bfrom\s+["'][^"']*\/test\/[^"']*["']/,
	},
];

interface Violation {
	rule: string;
	message: string;
	location: string;
	line: string;
}

/** 複数行の import 文を1行にまとめる（規則を行単位で書けるようにする）。 */
function joinImports(content: string): string {
	return content.replace(
		/^(\s*(?:import|export)\b[^;'"]*?\{)([^}]*)\}/gm,
		(_match, head: string, names: string) => {
			const lines = names.split("\n").length - 1;
			return `${head}${names.replace(/\s+/g, " ")}}${"\n".repeat(0)}${"\u0000".repeat(lines)}`;
		},
	);
}

const violations: Violation[] = [];

for (const rule of RULES) {
	for (const directory of rule.directories) {
		const files = listFiles(
			fromRoot(directory),
			(name) => name === "node_modules" || name === "dist" || name.startsWith("."),
		);
		for (const file of files) {
			const relative = path.relative(ROOT, file);
			if (!rule.files.test(relative)) continue;
			if (rule.except?.test(relative)) continue;
			const content = joinImports(fs.readFileSync(file, "utf8"));
			let lineNumber = 0;
			let inBlockComment = false;
			for (const rawLine of content.split("\n")) {
				lineNumber += 1;
				// まとめた import 文の行数ぶんを数え直す
				const extra = rawLine.split("\u0000").length - 1;
				const line = rawLine.replaceAll("\u0000", "");
				const trimmed = line.trim();
				if (inBlockComment) {
					if (trimmed.includes("*/")) inBlockComment = false;
				} else if (trimmed.startsWith("/*")) {
					if (!trimmed.includes("*/")) inBlockComment = true;
				} else if (
					(rule.includeComments === true ||
						(!trimmed.startsWith("//") && !trimmed.startsWith("*"))) &&
					rule.pattern.test(line)
				) {
					violations.push({
						rule: rule.name,
						message: rule.message,
						location: `${relative}:${lineNumber}`,
						line: trimmed.slice(0, 160),
					});
				}
				lineNumber += extra;
			}
		}
	}
}

if (violations.length > 0) {
	console.error("禁止事項の検査に失敗しました:");
	for (const violation of violations) {
		console.error(
			`\n  ${violation.location}  [${violation.rule}]\n    ${violation.line}\n    ${violation.message}`,
		);
	}
	process.exit(1);
}
console.log(`check-forbidden: OK（${RULES.length} 規則）`);
