import { ASSETS_HEADERS, CACHE_CONTROL, securityHeadersFor } from "@libx/shared";
import type { APIResponse } from "@playwright/test";
import { expect, test } from "@playwright/test";

// 静的ページと /assets/* の応答ヘッダ（quality.md 3.3 の SEC-E1）。
// Vitest 連携のテストからは静的アセットを取得できないので、ここで本物のビルド成果物に対して確かめる。

const options = { coverImageHosts: ["cover.openbd.jp"] };

function expectHeaders(
	response: APIResponse,
	expected: Record<string, string>,
	label: string,
): void {
	const headers = response.headers();
	for (const [name, value] of Object.entries(expected)) {
		expect(headers[name.toLowerCase()], `${label}: ${name}`).toBe(value);
	}
}

async function findAssetPaths(html: string): Promise<{ script: string; style: string }> {
	const script = /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
	const style = /<link[^>]+href="(\/assets\/[^"]+\.css)"/.exec(html)?.[1];
	if (!script || !style)
		throw new Error("index.html に /assets/ の script と stylesheet が見つかりません");
	return { script, style };
}

// /terms と /privacy は静的 HTML（legal.spec.ts で確かめる）
for (const path of ["/", "/settings", "/signup", "/unknown/deep/path"]) {
	test(`[SEC-E1] 静的ページ ${path} にアプリ用のセキュリティヘッダと Cache-Control: no-cache が付く`, async ({
		request,
	}) => {
		const response = await request.get(path);
		expect(response.status()).toBe(200);
		expect(response.headers()["content-type"]).toContain("text/html");
		expect(await response.text()).toContain('<div id="root"></div>');

		expectHeaders(response, securityHeadersFor("app", options), path);
		const headers = response.headers();
		expect(headers["cache-control"]).toBe(CACHE_CONTROL.html);
		expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
		expect(headers["content-security-policy"]).toContain(
			"script-src 'self' https://challenges.cloudflare.com",
		);
		expect(headers["x-frame-options"]).toBe("DENY");
		expect(headers["access-control-allow-origin"]).toBeUndefined();
	});
}

test("[SEC-E1] /assets/* の JS と CSS に nosniff、長期キャッシュ、CORP、sandbox つき CSP が付く", async ({
	request,
}) => {
	const index = await request.get("/");
	const { script, style } = await findAssetPaths(await index.text());

	for (const [path, contentType] of [
		[script, "javascript"],
		[style, "text/css"],
	] as const) {
		const response = await request.get(path);
		expect(response.status(), path).toBe(200);
		expect(response.headers()["content-type"], path).toContain(contentType);
		expectHeaders(response, ASSETS_HEADERS, path);
		const csp = response.headers()["content-security-policy"] ?? "";
		expect(csp, path).toContain("sandbox");
		expect(csp, path).toContain("default-src 'none'");
		expect(response.headers()["x-content-type-options"], path).toBe("nosniff");
	}
});

// HTML を返す経路はすべて Worker（Hono）を通る。存在しない /assets/* は Worker を通らないが、
// Static Assets が本文の無い 404 を返すだけで、index.html は返らない（wrangler.jsonc の
// not_found_handling: "none"。docs/design/verified-facts.md）。
test("[SEC-E1] 存在しない /assets/* は HTML（index.html）を返さず、404 になる", async ({
	request,
}) => {
	for (const path of [
		"/assets/missing.js",
		"/assets/missing.html",
		"/assets/",
		"/assets",
		"/assets/a/b/c",
	]) {
		for (const headers of [
			{},
			{ "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", Accept: "text/html" },
		]) {
			const response = await request.get(path, { headers });
			expect(response.status(), path).toBe(404);
			expect(response.headers()["content-type"] ?? "", path).not.toContain("text/html");
			const body = await response.text();
			expect(body, path).not.toContain("<html");
			expect(body, path).not.toContain('<div id="root">');
			expect(response.headers()["x-content-type-options"], path).toBe("nosniff");
		}
	}
});

test("[SEC-E1] HTML を返す応答には、どのパスでもアプリ用の frame-ancestors 'none' が付く", async ({
	request,
}) => {
	const paths = [
		"/",
		"/index.html",
		"/settings",
		"/a/b/c",
		"/favicon.ico",
		"/_headers",
		"/assets/x.html",
		"/og/x",
		"/%61ssets/x",
	];
	for (const path of paths) {
		const response = await request.get(path);
		const contentType = response.headers()["content-type"] ?? "";
		if (!contentType.includes("text/html")) continue;
		expect(response.headers()["content-security-policy"], path).toContain("frame-ancestors 'none'");
		expect(response.headers()["x-frame-options"], path).toBe("DENY");
		expect(response.headers()["cache-control"], path).toBe(CACHE_CONTROL.html);
	}
});

test("[SEC-E1] /api/ で始まる未定義のパスは、ビルド成果物があっても index.html ではなく JSON の 404", async ({
	request,
}) => {
	const response = await request.get("/api/v1/nope");
	expect(response.status()).toBe(404);
	expect(await response.json()).toEqual({
		error: { code: "not_found", message: "見つかりません" },
	});
	expectHeaders(response, securityHeadersFor("api", options), "/api/v1/nope");
});

test("[SEC-E1] /og/* の画像は Worker 経由で、Cross-Origin-Resource-Policy: cross-origin が付く", async ({
	request,
}) => {
	const response = await request.get("/og/default.png");
	expect(response.status()).toBe(200);
	expect(response.headers()["content-type"]).toBe("image/png");
	expectHeaders(response, securityHeadersFor("og", options), "/og/default.png");

	const missing = await request.get("/og/missing.png");
	expect(missing.status()).toBe(404);
});

test("_headers ファイルそのものは配信されない", async ({ request }) => {
	const response = await request.get("/_headers");
	expect(await response.text()).not.toContain("/assets/*");
});
