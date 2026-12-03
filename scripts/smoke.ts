/**
 * デプロイ後のスモークテスト（quality.md 6.1）。
 *
 *   node scripts/smoke.ts https://libx.ngstk.jp
 *
 * デプロイジョブ（依存をインストールしない）から Node だけで実行するので、他のモジュールを import しない。
 * 環境変数:
 *   SMOKE_USERNAME         公開プロフィールを持つユーザーネーム（設定すると、その公開 API が 200 であることも確かめる）
 *   SMOKE_WORKERS_DEV_URL  *.workers.dev の URL（設定すると、到達できないことを確かめる）
 */
export {};

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(base)) {
	console.error("使い方: node scripts/smoke.ts https://libx.ngstk.jp");
	process.exit(2);
}

const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(base);

const failures: string[] = [];
let passed = 0;

async function check(name: string, run: () => Promise<string | undefined>): Promise<void> {
	try {
		const problem = await run();
		if (problem === undefined) {
			passed += 1;
			console.log(`  ok    ${name}`);
		} else {
			failures.push(`${name}: ${problem}`);
			console.log(`  FAIL  ${name}: ${problem}`);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		failures.push(`${name}: ${message}`);
		console.log(`  FAIL  ${name}: ${message}`);
	}
}

function get(path: string): Promise<Response> {
	return fetch(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
}

function expectHeader(
	response: Response,
	name: string,
	test: (value: string) => boolean,
): string | undefined {
	const value = response.headers.get(name);
	return value !== null && test(value)
		? undefined
		: `ヘッダ ${name} が期待と違います（${String(value)}）`;
}

/**
 * デプロイ直後は、カスタムドメインの DNS レコードや証明書がまだ行き渡っていないことがある
 * （初回デプロイでは、名前解決できずに全件が fetch failed になった）。/healthz が 200 を返すまで
 * 待ってから検査を始める。時間切れになっても検査は行い、そこで失敗として報告する。
 * 待ち時間の上限は SMOKE_WAIT_SECONDS（既定 300 秒。ローカルは待たない）。
 */
/**
 * Cloudflare のボット対策（Bot Fight Mode など）が、実行元（GitHub のランナーなど、データセンターの
 * IP）にチャレンジを返したか。この応答は Worker に届く前にエッジが返すもので、アプリの状態を表さない。
 * 目印は `cf-mitigated: challenge` ヘッダ。無い場合に備えて、チャレンジのページの本文でも判定する。
 */
async function isEdgeChallenge(response: Response): Promise<boolean> {
	if (response.headers.get("cf-mitigated") === "challenge") return true;
	if (response.status !== 403) return false;
	const type = response.headers.get("content-type") ?? "";
	if (!type.includes("text/html")) return false;
	return (await response.clone().text()).includes("challenge-platform");
}
let blockedByEdge = false;

async function waitUntilReachable(): Promise<void> {
	const configured = Number(process.env.SMOKE_WAIT_SECONDS ?? (isLocal ? "0" : "300"));
	const limit = Number.isFinite(configured) && configured > 0 ? configured : 0;
	const deadline = Date.now() + limit * 1000;
	let last = "";
	while (Date.now() < deadline) {
		try {
			const response = await get("/healthz");
			if (response.status === 200) return;
			if (await isEdgeChallenge(response)) {
				blockedByEdge = true;
				return;
			}
			last = `status ${response.status}`;
		} catch (error) {
			last = error instanceof Error ? error.message : String(error);
		}
		console.log(`  wait  /healthz にまだ到達できない（${last}）。10 秒後に再試行`);
		await new Promise((resolve) => setTimeout(resolve, 10000));
	}
}
await waitUntilReachable();
if (blockedByEdge) {
	// 終了コード 3: 検査できなかった（合格でも不合格でもない）。デプロイのワークフローは、これを
	// 失敗として扱わない（ロールバックしない）が、警告を出して手での確認を求める
	console.error(
		[
			"",
			"スモークテストを実行できませんでした: Cloudflare のボット対策が、この実行元にチャレンジを返しました",
			"（cf-mitigated: challenge）。Worker には届いていないので、アプリが正常かどうかは分かりません。",
			"ブラウザか、チャレンジを受けない回線から確かめてください（docs/runbook.md 2.2.1）。",
		].join("\n"),
	);
	process.exit(3);
}

await check("/healthz が 200", async () => {
	const response = await get("/healthz");
	if (response.status !== 200) return `status ${response.status}`;
	const body = (await response.json()) as { status?: string };
	return body.status === "ok" ? undefined : "本文が違います";
});

await check("/readyz が 200（D1 に到達）", async () => {
	const response = await get("/readyz");
	return response.status === 200 ? undefined : `status ${response.status}`;
});

await check("/ が 200 で、アプリ用のセキュリティヘッダが付く", async () => {
	const response = await get("/");
	if (response.status !== 200) return `status ${response.status}`;
	const html = await response.text();
	if (!html.includes('<div id="root">')) return "index.html ではありません";
	return (
		expectHeader(
			response,
			"Content-Security-Policy",
			(value) => value.includes("frame-ancestors 'none'") && value.includes("default-src 'self'"),
		) ??
		expectHeader(response, "X-Frame-Options", (value) => value === "DENY") ??
		expectHeader(response, "Strict-Transport-Security", (value) => value === "max-age=31536000") ??
		expectHeader(response, "X-Content-Type-Options", (value) => value === "nosniff") ??
		expectHeader(response, "Cache-Control", (value) => value === "no-cache")
	);
});

await check("存在しないユーザーの公開 API が 404（JSON）", async () => {
	const response = await get("/api/v1/public/users/smoke_no_such_user");
	if (response.status !== 404) return `status ${response.status}`;
	const body = (await response.json()) as { error?: { code?: string } };
	return body.error?.code === "not_found" ? undefined : "本文が違います";
});

await check("存在しないユーザーの埋め込みが 404 で、frame-ancestors * が付く", async () => {
	const response = await get("/embed/users/smoke_no_such_user");
	if (response.status !== 404) return `status ${response.status}`;
	return expectHeader(response, "Content-Security-Policy", (value) =>
		value.includes("frame-ancestors *"),
	);
});

await check("未定義の /api/* が JSON の 404（index.html を返さない）", async () => {
	const response = await get("/api/v1/smoke-nope");
	if (response.status !== 404) return `status ${response.status}`;
	return (response.headers.get("Content-Type") ?? "").includes("application/json")
		? undefined
		: "JSON ではありません";
});

await check("存在しない /assets/* が HTML を返さない", async () => {
	const response = await get("/assets/smoke-missing.js");
	if (response.status !== 404) return `status ${response.status}`;
	return (response.headers.get("Content-Type") ?? "").includes("text/html")
		? "HTML が返っています"
		: undefined;
});

const edgeInjected = new Set<string>();
for (const [path, heading] of [
	["/terms", "利用規約"],
	["/privacy", "プライバシーポリシー"],
] as const) {
	await check(`${path} が 200 で、プレースホルダが残っていない`, async () => {
		const response = await get(path);
		if (response.status !== 200) return `status ${response.status}`;
		const html = await response.text();
		if (!html.includes(heading)) return "内容が違います";
		// 手元（localhost）での予行では、プレースホルダが残っていてよい
		if (!isLocal && /\{\{[A-Z_]+\}\}/.test(html)) return "未置換のプレースホルダがあります";
		// Cloudflare のエッジが HTML に差し込むボット検出のスクリプト（JavaScript Detections。
		// /cdn-cgi/challenge-platform/ を読み込むインラインの script）は、アプリの出力ではないので除く。
		// アプリの CSP（script-src 'self'）がインラインの実行を止めるので、ブラウザでは動かない。
		// それ以外の script は、これまでどおり失敗にする
		const own = html.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (element, body: string) =>
			body.includes("/cdn-cgi/challenge-platform/") ? "" : element,
		);
		if (own !== html) edgeInjected.add(path);
		return /<script/i.test(own) ? "script があります" : undefined;
	});
}
if (edgeInjected.size > 0) {
	console.log(
		`  note  ${[...edgeInjected].join("、")} に、Cloudflare のエッジがボット検出のスクリプトを差し込んでいる（検査からは除外）`,
	);
}

await check(
	"/api/v1/auth/config が Turnstile のサイトキーを返す（プレースホルダでない）",
	async () => {
		const response = await get("/api/v1/auth/config");
		if (response.status !== 200) return `status ${response.status}`;
		const body = (await response.json()) as { turnstile_site_key?: string };
		const key = body.turnstile_site_key ?? "";
		if (key.length === 0 || key.includes("REPLACE_WITH")) return "サイトキーが設定されていません";
		return key.startsWith("1x0000") || key.startsWith("2x0000") || key.startsWith("3x0000")
			? base.includes("localhost") || base.includes("127.0.0.1")
				? undefined
				: "テスト用のサイトキーが本番に設定されています"
			: undefined;
	},
);

const username = process.env.SMOKE_USERNAME;
if (username) {
	await check(`公開プロフィール（${username}）の公開 API が 200`, async () => {
		const response = await get(`/api/v1/public/users/${encodeURIComponent(username)}`);
		return response.status === 200 ? undefined : `status ${response.status}`;
	});
} else {
	console.log("  skip  公開プロフィールの確認（SMOKE_USERNAME が未設定）");
}

const workersDev = process.env.SMOKE_WORKERS_DEV_URL;
if (workersDev) {
	await check("*.workers.dev に到達できない", async () => {
		try {
			const response = await fetch(`${workersDev.replace(/\/+$/, "")}/healthz`, {
				redirect: "manual",
				signal: AbortSignal.timeout(15000),
			});
			if (response.status === 200)
				return "workers.dev から 200 が返りました（workers_dev を無効にしてください）";
			return undefined;
		} catch {
			return undefined;
		}
	});
} else {
	console.log("  skip  *.workers.dev の確認（SMOKE_WORKERS_DEV_URL が未設定）");
}

if (failures.length > 0) {
	console.error(`\nスモークテストに失敗しました（${failures.length} 件）`);
	process.exit(1);
}
console.log(`\nsmoke: OK（${passed} 件）`);
