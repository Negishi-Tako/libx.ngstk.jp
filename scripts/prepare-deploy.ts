/**
 * デプロイの直前に、リポジトリに載せていない本番の値を成果物に差し込む（quality.md 6.1）。
 *
 *   D1_DATABASE_ID=... TURNSTILE_SITE_KEY=... node scripts/prepare-deploy.ts \
 *     --config apps/api/wrangler.jsonc --secrets-file "$RUNNER_TEMP/libx-secrets.json"
 *
 * - D1 の ID: wrangler.jsonc のプレースホルダ（REPLACE_WITH_D1_DATABASE_ID）を置き換える
 * - Turnstile のサイトキー: `wrangler deploy --secrets-file` に渡す JSON を書き出す（Workers Secret になる）
 * - 差し込んだ後の設定を検査する（プレースホルダが残っていない、など）
 *
 * 手元から本番の D1 を操作するとき（docs/runbook.md 1.7）は、ID だけを差し込んだ写しを作る:
 *
 *   D1_DATABASE_ID=... node scripts/prepare-deploy.ts \
 *     --config apps/api/wrangler.jsonc --output apps/api/wrangler.prod.jsonc
 *
 * `--output` を付けると元のファイルは書き換えない。`--secrets-file` を省くと、サイトキーは扱わない。
 *
 * 値は、どちらも標準出力・標準エラーに出さない。未設定や形式の違いは、値を含まないメッセージで失敗させる。
 * デプロイジョブ（プロジェクトの依存をインストールしない）から Node だけで実行するので、
 * node: のモジュールと ./lib/jsonc.ts 以外を import しない。
 */
import fs from "node:fs";
import { parseJsonc } from "./lib/jsonc.ts";

export const D1_PLACEHOLDER = "REPLACE_WITH_D1_DATABASE_ID";
/** local 用の設定に書いてある、実在しない ID。本番に差し込ませない。 */
const LOCAL_D1_ID = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Turnstile の公式テスト用サイトキーの先頭（1x…: 常に合格、2x…: 常に失敗、3x…: 対話を強制）。 */
const TEST_SITE_KEY = /^[123]x0000/;
const SITE_KEY = /^[A-Za-z0-9_-]{8,128}$/;

/** 値の不備（問題が無ければ undefined）。メッセージに値そのものを入れない。 */
export function checkD1DatabaseId(value: string | undefined): string | undefined {
	if (value === undefined || value === "") {
		return "D1_DATABASE_ID が設定されていません（GitHub の Environment「production」のシークレット。docs/runbook.md 1.3）";
	}
	if (!UUID.test(value)) {
		return "D1_DATABASE_ID の形式が違います（小文字の UUID: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx。前後の空白や改行、引用符が入っていないか確かめてください）";
	}
	if (value === LOCAL_D1_ID) return "D1_DATABASE_ID が local 用の値（すべて 0）です";
	return undefined;
}

export function checkTurnstileSiteKey(value: string | undefined): string | undefined {
	if (value === undefined || value === "") {
		return "TURNSTILE_SITE_KEY が設定されていません（GitHub の Environment「production」のシークレット。docs/runbook.md 1.3）";
	}
	if (!SITE_KEY.test(value)) {
		return "TURNSTILE_SITE_KEY の形式が違います（英数字と - _ だけの 8〜128 文字。前後の空白や改行、引用符が入っていないか確かめてください）";
	}
	if (TEST_SITE_KEY.test(value)) {
		return "TURNSTILE_SITE_KEY が Turnstile の公式テスト用キーです（本番のウィジェットのサイトキーを登録してください）";
	}
	return undefined;
}

/** wrangler.jsonc の文字列に D1 の ID を差し込む。プレースホルダは、ちょうど1か所にあること。 */
export function injectD1DatabaseId(configText: string, databaseId: string): string {
	const count = configText.split(D1_PLACEHOLDER).length - 1;
	if (count !== 1) {
		throw new Error(
			`wrangler.jsonc の ${D1_PLACEHOLDER} が ${count} か所あります（ちょうど1か所のはずです。成果物が想定と違います）`,
		);
	}
	return configText.replace(D1_PLACEHOLDER, databaseId);
}

interface DeployConfig {
	vars?: Record<string, unknown>;
	d1_databases?: Array<{ binding?: unknown; database_name?: unknown; database_id?: unknown }>;
}

/**
 * 差し込んだ後の設定（トップレベル = production）の不備を列挙する。
 * ここでも値そのものはメッセージに入れない。
 */
export function findDeployConfigProblems(configText: string): string[] {
	const problems: string[] = [];
	let config: DeployConfig;
	try {
		config = parseJsonc(configText) as DeployConfig;
	} catch {
		return ["wrangler.jsonc を JSONC として読めません"];
	}
	// コメントを除いた設定値の中のプレースホルダ
	const leftovers = new Set(JSON.stringify(config).match(/REPLACE_WITH_[A-Z0-9_]+/g) ?? []);
	for (const name of leftovers) problems.push(`プレースホルダが残っています: ${name}`);

	const databases = config.d1_databases ?? [];
	const database = databases.find((entry) => entry.binding === "DB");
	if (databases.length !== 1 || database === undefined) {
		problems.push("トップレベルの d1_databases が、DB の1件だけではありません");
	} else {
		if (database.database_name !== "libx-prod") {
			problems.push('d1_databases[0].database_name が "libx-prod" ではありません');
		}
		const id = database.database_id;
		if (typeof id !== "string" || !UUID.test(id) || id === LOCAL_D1_ID) {
			problems.push("d1_databases[0].database_id が本番の ID（UUID）になっていません");
		}
	}
	// サイトキーは Workers Secret で渡す。同じ名前の var があると、デプロイ時に衝突する
	if (config.vars !== undefined && "TURNSTILE_SITE_KEY" in config.vars) {
		problems.push(
			"トップレベルの vars に TURNSTILE_SITE_KEY があります（Workers Secret と同じ名前は置けません）",
		);
	}
	if (config.vars?.ENVIRONMENT !== "production") {
		problems.push('トップレベルの vars.ENVIRONMENT が "production" ではありません');
	}
	return problems;
}

/** `wrangler deploy --secrets-file` に渡す JSON。 */
export function buildSecretsFile(siteKey: string): string {
	return `${JSON.stringify({ TURNSTILE_SITE_KEY: siteKey })}\n`;
}

function argument(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
}

function main(): void {
	const configPath = argument("--config");
	const secretsPath = argument("--secrets-file");
	const outputPath = argument("--output") ?? configPath;
	// 元のファイルを書き換える（--output なし）のは、サイトキーも一緒に渡すデプロイジョブの呼び方だけ
	if (!configPath || !outputPath || (!secretsPath && outputPath === configPath)) {
		console.error(
			[
				"使い方:",
				"  デプロイジョブ: node scripts/prepare-deploy.ts --config apps/api/wrangler.jsonc --secrets-file <書き出し先>",
				"  手元の操作用:   node scripts/prepare-deploy.ts --config apps/api/wrangler.jsonc --output apps/api/wrangler.prod.jsonc",
			].join("\n"),
		);
		process.exit(2);
	}
	const databaseId = process.env.D1_DATABASE_ID;
	const siteKey = process.env.TURNSTILE_SITE_KEY;
	const inputProblems = [
		checkD1DatabaseId(databaseId),
		secretsPath ? checkTurnstileSiteKey(siteKey) : undefined,
	].filter((problem) => problem !== undefined);
	if (inputProblems.length > 0 || databaseId === undefined) {
		console.error("デプロイの準備に失敗しました（何も書き換えていません）:");
		for (const problem of inputProblems) console.error(`  - ${problem}`);
		process.exit(1);
	}

	let injected: string;
	try {
		injected = injectD1DatabaseId(fs.readFileSync(configPath, "utf8"), databaseId);
	} catch (error) {
		console.error(`デプロイの準備に失敗しました: ${error instanceof Error ? error.message : ""}`);
		process.exit(1);
	}
	const problems = findDeployConfigProblems(injected);
	if (problems.length > 0) {
		console.error("差し込み後の wrangler.jsonc の検査に失敗しました（何も書き換えていません）:");
		for (const problem of problems) console.error(`  - ${problem}`);
		process.exit(1);
	}
	fs.writeFileSync(outputPath, injected, { mode: 0o600 });
	console.log(`  ok    D1 の ID を差し込んだ設定を ${outputPath} に書いた（値は表示しない）`);
	if (secretsPath && siteKey !== undefined) {
		fs.writeFileSync(secretsPath, buildSecretsFile(siteKey), { mode: 0o600 });
		console.log(
			"  ok    Turnstile のサイトキーをシークレット用のファイルに書き出した（値は表示しない）",
		);
	}
	console.log("  ok    差し込み後の設定にプレースホルダが残っていない");
}

if (import.meta.main) main();
