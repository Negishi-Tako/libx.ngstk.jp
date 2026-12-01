/**
 * マイグレーションの検査（quality.md 5章の security ジョブ、6.2）。
 *
 * - ファイル名は `NNNN_name.sql` で、0000 からの連番（欠番・重複なし）
 * - 適用済みのファイルを変更しない: 基準のコミット（`--base <ref>` または環境変数 MIGRATIONS_BASE_REF）
 *   に存在するマイグレーションが、変更・削除・改名されていないこと。基準が無ければこの検査は省略する
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fromRoot, ROOT } from "./lib/paths";

const DIRECTORY = "apps/api/migrations";
const problems: string[] = [];

const files = fs
	.readdirSync(fromRoot(DIRECTORY))
	.filter((name) => name.endsWith(".sql"))
	.sort();

files.forEach((name, index) => {
	const match = /^([0-9]{4})_[a-z0-9_]+\.sql$/.exec(name);
	if (!match) {
		problems.push(
			`${name}: ファイル名は NNNN_name.sql（小文字・数字・アンダースコア）にしてください`,
		);
		return;
	}
	if (Number(match[1]) !== index) {
		problems.push(`${name}: 連番が合いません（${String(index).padStart(4, "0")} のはず）`);
	}
});
if (files.length === 0) problems.push("マイグレーションがありません");

const baseIndex = process.argv.indexOf("--base");
const base =
	(baseIndex !== -1 ? process.argv[baseIndex + 1] : undefined) ?? process.env.MIGRATIONS_BASE_REF;

if (base) {
	// オプションとして解釈されないよう、先頭の - は認めない
	if (!/^[A-Za-z0-9_][A-Za-z0-9_./~^-]*$/.test(base)) {
		problems.push(`基準の指定が不正です: ${base}`);
	} else {
		try {
			const output = execFileSync(
				"git",
				["diff", "--name-status", "--no-renames", `${base}...HEAD`, "--", `${DIRECTORY}/*.sql`],
				{ cwd: ROOT, encoding: "utf8" },
			);
			for (const line of output.split("\n").filter((value) => value.length > 0)) {
				const [status, file] = line.split("\t");
				if (status !== "A") {
					problems.push(
						`${file}: 既存のマイグレーションは変更・削除できません（${status}）。新しいファイルを追加してください`,
					);
				}
			}
			console.log(`基準 ${base} との差分を検査しました`);
		} catch (error) {
			problems.push(
				`git diff に失敗しました（基準 ${base}）: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
} else {
	console.log("基準のコミットが指定されていないので、既存ファイルの変更検査は省略しました");
}

if (problems.length > 0) {
	console.error("マイグレーションの検査に失敗しました:");
	for (const problem of problems) console.error(`  - ${problem}`);
	process.exit(1);
}
console.log(`check-migrations: OK（${files.length} ファイル）`);
