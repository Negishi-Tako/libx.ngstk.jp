import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseJsonc } from "./lib/jsonc";
import { fromRoot } from "./lib/paths";
import {
	buildSecretsFile,
	checkD1DatabaseId,
	checkTurnstileSiteKey,
	D1_PLACEHOLDER,
	findDeployConfigProblems,
	injectD1DatabaseId,
} from "./prepare-deploy.ts";

// 実在しない値（本番の値はテストにもリポジトリにも置かない）
const DATABASE_ID = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";
const SITE_KEY = "0x4AAAAAAAexampleSiteKey_0";
const LOCAL_SITE_KEY = "1x00000000000000000000AA";

const repositoryConfig = () => fs.readFileSync(fromRoot("apps/api/wrangler.jsonc"), "utf8");

describe("デプロイ前に差し込む値の検査", () => {
	it("D1 の ID: 未設定・空・UUID でない値・local 用の値を、値を含まないメッセージで拒否する", () => {
		expect(checkD1DatabaseId(DATABASE_ID)).toBeUndefined();
		expect(checkD1DatabaseId(undefined)).toContain("設定されていません");
		expect(checkD1DatabaseId("")).toContain("設定されていません");
		for (const value of [
			"libx-prod",
			D1_PLACEHOLDER,
			`${DATABASE_ID}\n`,
			` ${DATABASE_ID}`,
			`"${DATABASE_ID}"`,
			DATABASE_ID.toUpperCase(),
			DATABASE_ID.replaceAll("-", ""),
			`${DATABASE_ID}", "x": "y`,
		]) {
			const problem = checkD1DatabaseId(value);
			expect(problem, value).toContain("形式が違います");
			expect(problem, value).not.toContain(value.trim());
		}
		expect(checkD1DatabaseId("00000000-0000-0000-0000-000000000000")).toContain("local 用");
	});

	it("サイトキー: 未設定・空・形式の違う値・公式テスト用キーを、値を含まないメッセージで拒否する", () => {
		expect(checkTurnstileSiteKey(SITE_KEY)).toBeUndefined();
		expect(checkTurnstileSiteKey(undefined)).toContain("設定されていません");
		expect(checkTurnstileSiteKey("")).toContain("設定されていません");
		for (const value of [
			`${SITE_KEY}\n`,
			` ${SITE_KEY}`,
			`"${SITE_KEY}"`,
			"short",
			"a b c d e f g h",
		]) {
			const problem = checkTurnstileSiteKey(value);
			expect(problem, value).toContain("形式が違います");
			expect(problem, value).not.toContain(value.trim());
		}
		for (const value of [LOCAL_SITE_KEY, "2x00000000000000000000AB", "3x00000000000000000000FF"]) {
			expect(checkTurnstileSiteKey(value), value).toContain("テスト用キー");
		}
	});
});

describe("wrangler.jsonc への差し込み", () => {
	it("リポジトリの wrangler.jsonc は、差し込む前は検査に通らず、差し込むと通る", () => {
		const before = repositoryConfig();
		expect(findDeployConfigProblems(before)).toEqual([
			`プレースホルダが残っています: ${D1_PLACEHOLDER}`,
			"d1_databases[0].database_id が本番の ID（UUID）になっていません",
		]);
		const after = injectD1DatabaseId(before, DATABASE_ID);
		expect(findDeployConfigProblems(after)).toEqual([]);
		const config = parseJsonc(after) as {
			d1_databases: Array<{ database_id: string }>;
			vars: Record<string, string>;
			env: {
				local: { d1_databases: Array<{ database_id: string }>; vars: Record<string, string> };
			};
		};
		expect(config.d1_databases[0]?.database_id).toBe(DATABASE_ID);
		// 変わるのは ID の1か所だけ（local の設定には触れない）
		expect(after.replace(DATABASE_ID, D1_PLACEHOLDER)).toBe(before);
		expect(config.env.local.d1_databases[0]?.database_id).toBe(
			"00000000-0000-0000-0000-000000000000",
		);
		// サイトキーは production の vars に無く、local は公式テスト用キーのまま
		expect(config.vars).not.toHaveProperty("TURNSTILE_SITE_KEY");
		expect(config.env.local.vars.TURNSTILE_SITE_KEY).toBe(LOCAL_SITE_KEY);
	});

	it("プレースホルダが無い・2か所ある設定には差し込まない", () => {
		expect(() => injectD1DatabaseId('{ "d1_databases": [] }', DATABASE_ID)).toThrow("0 か所");
		const twice = `{ "a": "${D1_PLACEHOLDER}", "b": "${D1_PLACEHOLDER}" }`;
		expect(() => injectD1DatabaseId(twice, DATABASE_ID)).toThrow("2 か所");
	});

	it("差し込み後の検査: 残ったプレースホルダ、vars のサイトキー、local 用の ID、production 以外を見つける", () => {
		const base = injectD1DatabaseId(repositoryConfig(), DATABASE_ID);
		const withVar = base.replace(
			'"ENVIRONMENT": "production",',
			`"ENVIRONMENT": "production", "TURNSTILE_SITE_KEY": "${SITE_KEY}",`,
		);
		expect(withVar).not.toBe(base);
		expect(findDeployConfigProblems(withVar).join("\n")).toContain("vars に TURNSTILE_SITE_KEY");

		const leftover = base.replace('"RP_NAME": "libx"', '"RP_NAME": "REPLACE_WITH_SOMETHING"');
		expect(findDeployConfigProblems(leftover)).toEqual([
			"プレースホルダが残っています: REPLACE_WITH_SOMETHING",
		]);

		const localId = base.replace(DATABASE_ID, "00000000-0000-0000-0000-000000000000");
		expect(findDeployConfigProblems(localId).join("\n")).toContain("本番の ID");

		const notProduction = base.replace('"ENVIRONMENT": "production"', '"ENVIRONMENT": "local"');
		expect(findDeployConfigProblems(notProduction).join("\n")).toContain("ENVIRONMENT");

		expect(findDeployConfigProblems("{ not json")).toEqual([
			"wrangler.jsonc を JSONC として読めません",
		]);
		// 検査のメッセージに、差し込んだ値は出ない
		for (const text of [withVar, leftover, notProduction]) {
			const output = findDeployConfigProblems(text).join("\n");
			expect(output).not.toContain(DATABASE_ID);
			expect(output).not.toContain(SITE_KEY);
		}
	});

	it("シークレット用のファイルは、サイトキーだけを持つ JSON", () => {
		expect(JSON.parse(buildSecretsFile(SITE_KEY))).toEqual({ TURNSTILE_SITE_KEY: SITE_KEY });
	});
});

describe("node scripts/prepare-deploy.ts（デプロイジョブと同じ呼び方）", () => {
	const directories: string[] = [];
	afterEach(() => {
		for (const directory of directories.splice(0)) {
			fs.rmSync(directory, { recursive: true, force: true });
		}
	});

	function workspace() {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "libx-prepare-deploy-"));
		directories.push(directory);
		const config = path.join(directory, "wrangler.jsonc");
		fs.writeFileSync(config, repositoryConfig());
		return { directory, config };
	}

	function run(environment: Record<string, string>) {
		const { directory, config } = workspace();
		const secrets = path.join(directory, "secrets.json");
		// 依存をインストールしていない Node だけで動くこと（tsx を使わない）
		const result = spawnSync(
			process.execPath,
			[fromRoot("scripts/prepare-deploy.ts"), "--config", config, "--secrets-file", secrets],
			{
				encoding: "utf8",
				env: { PATH: process.env.PATH ?? "", NODE_NO_WARNINGS: "1", ...environment },
			},
		);
		return { result, config, secrets, output: `${result.stdout}${result.stderr}` };
	}

	it("値がそろっていれば、ID を差し込み、シークレット用のファイルを書き、値を出力しない", () => {
		const { result, config, secrets, output } = run({
			D1_DATABASE_ID: DATABASE_ID,
			TURNSTILE_SITE_KEY: SITE_KEY,
		});
		expect(output).not.toContain(DATABASE_ID);
		expect(output).not.toContain(SITE_KEY);
		expect(result.status, output).toBe(0);
		expect(findDeployConfigProblems(fs.readFileSync(config, "utf8"))).toEqual([]);
		expect(JSON.parse(fs.readFileSync(secrets, "utf8"))).toEqual({ TURNSTILE_SITE_KEY: SITE_KEY });
		expect(fs.statSync(secrets).mode & 0o077).toBe(0);
	});

	it.each([
		["D1 の ID が未設定", { TURNSTILE_SITE_KEY: SITE_KEY }, "D1_DATABASE_ID が設定されていません"],
		[
			"D1 の ID が UUID でない",
			{ D1_DATABASE_ID: "libx-prod", TURNSTILE_SITE_KEY: SITE_KEY },
			"D1_DATABASE_ID の形式が違います",
		],
		[
			"サイトキーが未設定",
			{ D1_DATABASE_ID: DATABASE_ID },
			"TURNSTILE_SITE_KEY が設定されていません",
		],
		[
			"サイトキーが空",
			{ D1_DATABASE_ID: DATABASE_ID, TURNSTILE_SITE_KEY: "" },
			"TURNSTILE_SITE_KEY が設定されていません",
		],
		[
			"サイトキーが公式テスト用キー",
			{ D1_DATABASE_ID: DATABASE_ID, TURNSTILE_SITE_KEY: LOCAL_SITE_KEY },
			"テスト用キー",
		],
	])("%s なら失敗し、何も書き換えない", (_label, environment, message) => {
		const { result, config, secrets, output } = run(environment);
		expect(result.status, output).toBe(1);
		expect(output).toContain(message);
		expect(output).not.toContain(DATABASE_ID);
		expect(output).not.toContain(SITE_KEY);
		expect(fs.readFileSync(config, "utf8")).toBe(repositoryConfig());
		expect(fs.existsSync(secrets)).toBe(false);
	});

	it("--output を付けると、ID だけを差し込んだ写しを作り、元のファイルは書き換えない（手元の操作用）", () => {
		const { directory, config } = workspace();
		const output = path.join(directory, "wrangler.prod.jsonc");
		const result = spawnSync(
			process.execPath,
			[fromRoot("scripts/prepare-deploy.ts"), "--config", config, "--output", output],
			{
				encoding: "utf8",
				env: { PATH: process.env.PATH ?? "", NODE_NO_WARNINGS: "1", D1_DATABASE_ID: DATABASE_ID },
			},
		);
		const text = `${result.stdout}${result.stderr}`;
		expect(result.status, text).toBe(0);
		expect(text).not.toContain(DATABASE_ID);
		expect(fs.readFileSync(config, "utf8")).toBe(repositoryConfig());
		expect(findDeployConfigProblems(fs.readFileSync(output, "utf8"))).toEqual([]);
		expect(fs.readdirSync(directory).sort()).toEqual(["wrangler.jsonc", "wrangler.prod.jsonc"]);
	});

	it("書き出し先を1つも指定しないと、使い方を出して終わる（元のファイルをサイトキーなしで書き換えない）", () => {
		const { config } = workspace();
		const result = spawnSync(
			process.execPath,
			[fromRoot("scripts/prepare-deploy.ts"), "--config", config],
			{
				encoding: "utf8",
				env: { PATH: process.env.PATH ?? "", NODE_NO_WARNINGS: "1", D1_DATABASE_ID: DATABASE_ID },
			},
		);
		expect(result.status).toBe(2);
		expect(fs.readFileSync(config, "utf8")).toBe(repositoryConfig());
	});
});
