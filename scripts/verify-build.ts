/**
 * npm run verify:build [-- --release]
 * ビルド成果物の検査（quality.md 3.4）。`npm run build` の後に実行する。
 *
 * `--release`（または環境変数 LIBX_RELEASE=1）は本番に出すビルド用。オーナーが決める値の
 * プレースホルダ（規約の運営者名・連絡先など）が1つでも未置換なら失敗する。付けない場合
 * （PR の CI など）は警告だけ出す。
 *
 * D1 の ID と Turnstile のサイトキーは、リポジトリに載せない（オーナーの方針）。ここでは
 * 「載っていないこと」を確かめる。本番の値は、デプロイジョブが成果物に差し込み、差し込んだ後の
 * 検査もそこで行う（scripts/prepare-deploy.ts）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { buildHeadersFile, CURRENT_TERMS_VERSION, EMBED_CSS_VERSION } from "@libx/shared";
import { listFiles } from "./lib/files";
import { parseJsonc } from "./lib/jsonc";
import { contentVersion, legalVersion, renderLegalPage } from "./lib/legal";
import { fromRoot, ROOT } from "./lib/paths";
import { D1_PLACEHOLDER } from "./prepare-deploy.ts";

const release = process.argv.includes("--release") || process.env.LIBX_RELEASE === "1";

const WEB_DIST = fromRoot("apps/web/dist");
const WORKER_DIST = fromRoot("apps/api/dist");
const WRANGLER_CONFIG = fromRoot("apps/api/wrangler.jsonc");

const SERVER_ONLY_MARKER = "__LIBX_SERVER_ONLY__";
const STUB_MARKER = "__LIBX_STUB_MARKER__";
const SIZE_WARNING_BYTES = 200 * 1024;

const errors: string[] = [];
const warnings: string[] = [];
const passed: string[] = [];

function check(name: string, run: () => string | undefined): void {
	try {
		const problem = run();
		if (problem === undefined) passed.push(name);
		else errors.push(`${name}: ${problem}`);
	} catch (error) {
		errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

const relative = (file: string) => path.relative(ROOT, file);
const read = (file: string) => fs.readFileSync(file, "utf8");

interface WranglerConfig {
	workers_dev?: unknown;
	preview_urls?: unknown;
	define?: Record<string, unknown>;
	vars?: Record<string, unknown>;
	secrets?: { required?: unknown };
	assets?: { run_worker_first?: unknown; directory?: unknown; not_found_handling?: unknown };
	d1_databases?: Array<{ binding?: unknown; database_id?: unknown; migrations_dir?: unknown }>;
}

if (!fs.existsSync(WEB_DIST) || !fs.existsSync(WORKER_DIST)) {
	console.error("ビルド成果物がありません。先に npm run build を実行してください。");
	process.exit(1);
}

const config = parseJsonc(read(WRANGLER_CONFIG)) as WranglerConfig;
const webFiles = listFiles(WEB_DIST);
const webScripts = webFiles.filter((file) => /\.(js|mjs)$/.test(file));
const workerScripts = listFiles(WORKER_DIST).filter((file) => /\.(js|mjs)$/.test(file));

check("_headers が security-headers.ts から再生成したものと一致する", () => {
	const file = path.join(WEB_DIST, "_headers");
	if (!fs.existsSync(file)) return "apps/web/dist/_headers がありません";
	return read(file) === buildHeadersFile()
		? undefined
		: "内容が一致しません（npm run build をやり直してください）";
});

check("Web のバンドルにサーバーのコードが無い", () => {
	if (webScripts.length === 0) return "apps/web/dist に JS がありません";
	const found = webFiles.filter((file) => fs.readFileSync(file).includes(SERVER_ONLY_MARKER));
	return found.length === 0
		? undefined
		: `${SERVER_ONLY_MARKER} が含まれています: ${found.map(relative).join(", ")}`;
});

check("Worker のバンドルに目印がある（上の検査が意味を持つための前提）", () => {
	if (workerScripts.length === 0) return "apps/api/dist に JS がありません";
	return workerScripts.some((file) => read(file).includes(SERVER_ONLY_MARKER))
		? undefined
		: `${SERVER_ONLY_MARKER} が Worker のバンドルにありません（目印が消えています）`;
});

check("production 用の Worker バンドルにスタブが無い", () => {
	const found = listFiles(WORKER_DIST).filter((file) =>
		fs.readFileSync(file).includes(STUB_MARKER),
	);
	return found.length === 0
		? undefined
		: `${STUB_MARKER} が含まれています: ${found.map(relative).join(", ")}`;
});

check("production 用の Worker バンドルの元ソースにスタブのモジュールが無い", () => {
	const maps = listFiles(WORKER_DIST).filter((file) => file.endsWith(".map"));
	if (maps.length === 0)
		return "ソースマップがありません（バンドルに含まれるモジュールを確認できません）";
	for (const file of maps) {
		const map = JSON.parse(read(file)) as { sources?: string[] };
		const sources = map.sources ?? [];
		for (const required of ["src/index.ts", "src/external/resolve.ts"]) {
			if (!sources.some((source) => source.endsWith(required))) {
				return `${relative(file)}: ${required} が含まれていません（想定と違うバンドルです）`;
			}
		}
		const stubs = sources.filter(
			(source) => /(^|\/)external\/stubs\//.test(source) || /(^|\/)test\//.test(source),
		);
		if (stubs.length > 0)
			return `スタブまたはテストのモジュールが含まれています: ${stubs.join(", ")}`;
	}
	return undefined;
});

check(
	"陽性対照: スタブを入れたビルド（--env local）には目印が残る（上の検査が空振りしていない）",
	() => {
		// 目印が、バンドルの過程で消える書き方（使われない定数、コメント）になっていると、
		// スタブが混入しても上の検査は合格してしまう。実際にスタブ入りのバンドルを作って確かめる
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "libx-stub-check-"));
		try {
			const result = spawnSync(
				fromRoot("node_modules/.bin/wrangler"),
				["deploy", "--dry-run", "--env", "local", "--outdir", out],
				{
					cwd: fromRoot("apps/api"),
					encoding: "utf8",
					env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
				},
			);
			if (result.status !== 0)
				return `スタブ入りのビルドに失敗しました: ${(result.stderr || result.stdout).slice(0, 300)}`;
			const scripts = listFiles(out).filter((file) => /\.(js|mjs)$/.test(file));
			if (scripts.length === 0) return "スタブ入りのビルドの出力がありません";
			return scripts.some((file) => read(file).includes(STUB_MARKER))
				? undefined
				: `スタブ入りのバンドル（.js）に ${STUB_MARKER} がありません。目印がバンドル時に消えています`;
		} finally {
			fs.rmSync(out, { recursive: true, force: true });
		}
	},
);

check("production の define / vars でスタブが無効", () => {
	if (config.define?.__LIBX_STUBS__ !== "false")
		return 'define.__LIBX_STUBS__ が "false" ではありません';
	if (config.vars?.ENVIRONMENT !== "production")
		return 'vars.ENVIRONMENT が "production" ではありません';
	if (config.vars && "EXTERNAL_STUBS" in config.vars) return "vars に EXTERNAL_STUBS があります";
	return undefined;
});

check("production の Turnstile の期待値", () => {
	if (config.vars?.TURNSTILE_EXPECTED_HOSTNAME !== "libx.ngstk.jp") {
		return 'vars.TURNSTILE_EXPECTED_HOSTNAME が "libx.ngstk.jp" ではありません';
	}
	if (config.vars?.TURNSTILE_EXPECTED_ACTION !== "register") {
		return 'vars.TURNSTILE_EXPECTED_ACTION が "register" ではありません';
	}
	return undefined;
});

check("本番の D1 の ID と Turnstile のサイトキーがリポジトリに載っていない", () => {
	// どちらも、デプロイジョブが GitHub のシークレットから差し込む（scripts/prepare-deploy.ts）
	const databases = config.d1_databases ?? [];
	if (databases.length !== 1 || databases[0]?.binding !== "DB") {
		return "トップレベルの d1_databases が、DB の1件だけではありません";
	}
	if (databases[0]?.database_id !== D1_PLACEHOLDER) {
		return `d1_databases[0].database_id が ${D1_PLACEHOLDER} ではありません（本番の ID は GitHub のシークレット D1_DATABASE_ID に置き、ここには書かない）`;
	}
	if (config.vars && "TURNSTILE_SITE_KEY" in config.vars) {
		return "トップレベルの vars に TURNSTILE_SITE_KEY があります（本番のサイトキーは Workers Secret。vars に同じ名前を置くと衝突する）";
	}
	const required = config.secrets?.required;
	if (!Array.isArray(required) || !required.includes("TURNSTILE_SITE_KEY")) {
		return "secrets.required に TURNSTILE_SITE_KEY がありません（渡し忘れたデプロイを wrangler に止めさせる）";
	}
	return undefined;
});

check("production の RP ID と許可オリジン", () => {
	if (config.vars?.RP_ID !== "libx.ngstk.jp") return 'vars.RP_ID が "libx.ngstk.jp" ではありません';
	if (config.vars?.ALLOWED_ORIGIN !== "https://libx.ngstk.jp") {
		return 'vars.ALLOWED_ORIGIN が "https://libx.ngstk.jp" ではありません';
	}
	return undefined;
});

check("/assets/ に .html と .svg が無い", () => {
	const found = listFiles(path.join(WEB_DIST, "assets")).filter((file) =>
		/\.(html?|svg|svgz|xml|xhtml)$/i.test(file),
	);
	return found.length === 0
		? undefined
		: `置けないファイルがあります: ${found.map(relative).join(", ")}`;
});

check("index.html に、Worker が書き換える OGP 用の meta がある", () => {
	// /users/{username} で HTMLRewriter が content を書き換える先（apps/api/src/public/ogp.ts）。
	// 要素を新しく作ることはできないので、index.html に置き場所が無いと OGP も noindex も出ない
	const html = read(path.join(WEB_DIST, "index.html"));
	const required = [
		["title", /<title>[^<]*<\/title>/],
		['meta name="description"', /<meta\s+name="description"\s+content="[^"]*"/],
		['meta name="robots"', /<meta\s+name="robots"\s+content="[^"]*"/],
		['meta property="og:type"', /<meta\s+property="og:type"\s+content="[^"]*"/],
		['meta property="og:title"', /<meta\s+property="og:title"\s+content="[^"]*"/],
		['meta property="og:description"', /<meta\s+property="og:description"\s+content="[^"]*"/],
		['meta property="og:url"', /<meta\s+property="og:url"\s+content="[^"]*"/],
		['meta property="og:image"', /<meta\s+property="og:image"\s+content="[^"]*"/],
		['meta name="twitter:card"', /<meta\s+name="twitter:card"\s+content="[^"]*"/],
	] as const;
	const missing = required.filter(([, pattern]) => !pattern.test(html)).map(([name]) => name);
	return missing.length === 0
		? undefined
		: `apps/web/index.html に次がありません: ${missing.join(", ")}`;
});

check(
	"規約・プライバシーポリシーの静的 HTML がある（JavaScript なし、原本から再生成したものと一致）",
	() => {
		for (const name of ["terms", "privacy"]) {
			const file = path.join(WEB_DIST, `${name}.html`);
			if (!fs.existsSync(file)) return `apps/web/dist/${name}.html がありません`;
			const html = read(file);
			if (/<script/i.test(html)) return `${name}.html に script があります`;
			const source = read(fromRoot(`docs/legal/${name}.md`));
			const cssVersion = contentVersion(
				fs.readFileSync(path.join(WEB_DIST, "assets", "legal.css")),
			);
			if (html !== renderLegalPage(source, cssVersion)) {
				return `${name}.html が docs/legal/${name}.md から再生成したものと一致しません（npm run build をやり直してください）`;
			}
		}
		if (!fs.existsSync(path.join(WEB_DIST, "assets", "legal.css")))
			return "dist/assets/legal.css がありません";
		return undefined;
	},
);

check("規約の版が、登録時に記録する版（CURRENT_TERMS_VERSION）と一致する", () => {
	for (const name of ["terms", "privacy"]) {
		const version = legalVersion(read(fromRoot(`docs/legal/${name}.md`)));
		if (version !== CURRENT_TERMS_VERSION) {
			return `docs/legal/${name}.md の版（${String(version)}）が CURRENT_TERMS_VERSION（${CURRENT_TERMS_VERSION}）と違います`;
		}
	}
	return undefined;
});

check("ハッシュの付かない /assets/ のファイルは、版つきの URL（?v=）で参照されている", () => {
	// /assets/* は1年間の immutable キャッシュ。ファイル名にハッシュが無いものは、内容を変えても
	// 閲覧者のブラウザに届かなくなるので、内容のハッシュを ?v= に付けて参照する
	const assets = listFiles(path.join(WEB_DIST, "assets")).map((file) => path.basename(file));
	const unhashed = assets.filter((name) => !/-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(name));
	const allowed = ["embed.css", "legal.css"];
	const unexpected = unhashed.filter((name) => !allowed.includes(name));
	if (unexpected.length > 0) {
		return `ハッシュの無いファイルがあります: ${unexpected.join(", ")}（版つきで参照する仕組みを足すか、Vite に処理させてください）`;
	}
	for (const name of allowed) {
		if (!assets.includes(name)) return `apps/web/dist/assets/${name} がありません`;
	}
	const embedVersion = contentVersion(fs.readFileSync(path.join(WEB_DIST, "assets", "embed.css")));
	if (embedVersion !== EMBED_CSS_VERSION) {
		return `EMBED_CSS_VERSION（${EMBED_CSS_VERSION}）が embed.css の内容（${embedVersion}）と違います。packages/shared/src/embed.ts を更新してください`;
	}
	if (
		!workerScripts.some((file) => {
			const code = read(file);
			return code.includes("/assets/embed.css?v=") && code.includes(embedVersion);
		})
	) {
		return "Worker のバンドルが、版つきの embed.css を参照していません";
	}
	return undefined;
});

check("workers.dev とバージョン URL が無効", () => {
	if (config.workers_dev !== false) return '"workers_dev": false がありません';
	if (config.preview_urls !== false) return '"preview_urls": false がありません';
	return undefined;
});

check("HTML を返す経路がすべて Worker を通る設定", () => {
	// SPA フォールバックを Static Assets に任せると、存在しない /assets/* に index.html が直接返る
	if (config.assets?.not_found_handling !== "none") {
		return 'assets.not_found_handling が "none" ではありません';
	}
	const expected = ["/*", "!/assets/*"];
	return JSON.stringify(config.assets?.run_worker_first) === JSON.stringify(expected)
		? undefined
		: `assets.run_worker_first が ${JSON.stringify(expected)} ではありません`;
});

// プレースホルダ（オーナーが決める値）。--release のときだけ失敗にする
{
	const placeholders: string[] = [];
	// コメントを除いた設定値の中の REPLACE_WITH_...。D1 の ID のプレースホルダだけは、
	// リポジトリとビルドの成果物に残っているのが正しい（デプロイジョブが差し込む）
	for (const match of JSON.stringify(config).matchAll(/REPLACE_WITH_[A-Z0-9_]+/g)) {
		if (match[0] !== D1_PLACEHOLDER) placeholders.push(`apps/api/wrangler.jsonc: ${match[0]}`);
	}
	const braces = /\{\{[A-Z0-9_]+\}\}/g;
	const textFiles = [
		...listFiles(fromRoot("docs/legal")),
		...webFiles.filter((file) => /\.(html?|js|mjs|css|txt|json|webmanifest)$/.test(file)),
	];
	for (const file of textFiles) {
		const found = new Set(read(file).match(braces) ?? []);
		for (const placeholder of found) placeholders.push(`${relative(file)}: ${placeholder}`);
	}
	if (placeholders.length > 0) {
		const list = placeholders.map((value) => `\n      ${value}`).join("");
		if (release) errors.push(`未置換のプレースホルダがあります（--release）:${list}`);
		else
			warnings.push(
				`未置換のプレースホルダがあります（本番に出すビルドでは --release で失敗します）:${list}`,
			);
	} else {
		passed.push("プレースホルダがすべて置換されている");
	}
}

// サイズ（出力のみ。200KB 超で警告）
const sizes: string[] = [];
{
	const workerBytes = workerScripts.reduce((total, file) => total + fs.statSync(file).size, 0);
	const workerGzip = workerScripts.reduce(
		(total, file) => total + gzipSync(fs.readFileSync(file)).length,
		0,
	);
	sizes.push(
		`Worker のバンドル: ${(workerBytes / 1024).toFixed(1)} KB（gzip ${(workerGzip / 1024).toFixed(1)} KB）`,
	);

	// 初期 JS = index.html が直接読み込む script と modulepreload
	const indexHtml = read(path.join(WEB_DIST, "index.html"));
	const initial = new Set<string>();
	for (const match of indexHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)) {
		if (match[1]) initial.add(match[1]);
	}
	let initialGzip = 0;
	for (const asset of initial) {
		initialGzip += gzipSync(fs.readFileSync(path.join(WEB_DIST, asset))).length;
	}
	sizes.push(
		`Web の初期 JS: gzip ${(initialGzip / 1024).toFixed(1)} KB（${initial.size} ファイル）`,
	);
	if (initialGzip > SIZE_WARNING_BYTES) {
		warnings.push(
			`Web の初期 JS が gzip で 200KB を超えています（${(initialGzip / 1024).toFixed(1)} KB）`,
		);
	}
	if (initial.size === 0) errors.push("index.html から読み込む /assets/*.js が見つかりません");
}

for (const name of passed) console.log(`  ok    ${name}`);
for (const size of sizes) console.log(`  size  ${size}`);
for (const warning of warnings) console.warn(`  warn  ${warning}`);
if (errors.length > 0) {
	console.error("\nビルド成果物の検査に失敗しました:");
	for (const error of errors) console.error(`  - ${error}`);
	process.exit(1);
}
console.log(`\nverify-build: OK${release ? "（--release）" : ""}`);
