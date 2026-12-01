/**
 * npm run check:sec-tests [-- --require-empty]
 * 必須セキュリティテスト（quality.md 3.3）の存在検査。規則は lib/security-tests.ts。
 */
import fs from "node:fs";
import path from "node:path";
import { listFiles } from "./lib/files";
import { fromRoot, ROOT } from "./lib/paths";
import { checkSecurityTests, SECURITY_TEST_IDS } from "./lib/security-tests";

const SEARCH_DIRECTORIES = ["apps/api/test", "packages/shared", "e2e"];
const TEST_FILE = /\.(test|spec)\.tsx?$/;

const files = SEARCH_DIRECTORIES.flatMap((directory) =>
	listFiles(fromRoot(directory), (name) => name === "node_modules" || name.startsWith(".")),
)
	.filter((file) => TEST_FILE.test(file))
	.map((file) => ({ file: path.relative(ROOT, file), content: fs.readFileSync(file, "utf8") }));

const pendingPath = fromRoot("security-tests.pending.json");
const pending: unknown = JSON.parse(fs.readFileSync(pendingPath, "utf8"));
if (!Array.isArray(pending) || !pending.every((id) => typeof id === "string")) {
	console.error("security-tests.pending.json は ID の配列にしてください");
	process.exit(1);
}

const { problems, counts } = checkSecurityTests({
	files,
	pending: pending as string[],
	requireEmpty: process.argv.includes("--require-empty"),
});

for (const id of SECURITY_TEST_IDS) {
	const count = counts.get(id) ?? 0;
	const state = (pending as string[]).includes(id) ? "pending" : `${count} tests`;
	console.log(`${id}  ${state}`);
}

if (problems.length > 0) {
	console.error("\n必須セキュリティテストの検査に失敗しました:");
	for (const problem of problems) console.error(`  - ${problem}`);
	process.exit(1);
}
console.log(
	`\nOK: ${SECURITY_TEST_IDS.length - (pending as string[]).length} 件の ID にテストがあります（pending ${(pending as string[]).length} 件）`,
);
