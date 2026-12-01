import { CACHE_CONTROL } from "@libx/shared";
import { describe, expect, it } from "vitest";
import { call, errorCode, fakeAssets } from "./helpers/worker";

// Vitest 連携では本物の静的アセットを取得できないので、ASSETS を差し替えて pageHandler の
// 振る舞いだけを確かめる。本物のアセットに対するヘッダの検査は Playwright（SEC-E1）。

const INDEX_HTML = "<!doctype html><title>libx</title>";

function spaAssets(requested: string[] = []) {
	return fakeAssets((request) => {
		const { pathname } = new URL(request.url);
		requested.push(pathname);
		if (pathname === "/og/default.png") {
			return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
				headers: {
					"Content-Type": "image/png",
					"Cache-Control": "public, max-age=0, must-revalidate",
				},
			});
		}
		if (pathname === "/favicon.ico") {
			return new Response(new Uint8Array([0]), { headers: { "Content-Type": "image/x-icon" } });
		}
		if (pathname === "/og/evil.svg") {
			return new Response(
				"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
				{
					headers: { "Content-Type": "image/svg+xml" },
				},
			);
		}
		// not_found_handling: "none" の Static Assets: `/` だけが index.html、それ以外は 404
		if (pathname !== "/") return new Response(null, { status: 404 });
		return new Response(INDEX_HTML, {
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "public, max-age=0, must-revalidate",
			},
		});
	});
}

describe("pageHandler", () => {
	it.each([["/"], ["/settings"], ["/terms"], ["/signup"], ["/unknown/deep/path"]])(
		"%s は index.html を Cache-Control: no-cache とアプリ用の CSP つきで返す",
		async (path) => {
			const response = await call(path, { env: { ASSETS: spaAssets() } });
			expect(response.status).toBe(200);
			expect(await response.text()).toBe(INDEX_HTML);
			expect(response.headers.get("Cache-Control")).toBe(CACHE_CONTROL.html);
			expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
			expect(response.headers.get("X-Frame-Options")).toBe("DENY");
		},
	);

	it("SPA フォールバックは、Static Assets が 404 のときに index.html を取り直して返す", async () => {
		const requested: string[] = [];
		const response = await call("/settings/passkeys", { env: { ASSETS: spaAssets(requested) } });
		expect(response.status).toBe(200);
		expect(requested).toEqual(["/settings/passkeys", "/"]);
	});

	it("index.html が取れなければ JSON の 404（HTML を作らない）", async () => {
		const response = await call("/settings", {
			env: { ASSETS: fakeAssets(() => new Response(null, { status: 404 })) },
		});
		expect(response.status).toBe(404);
		expect(await errorCode(response)).toBe("not_found");
	});

	it("HEAD でも同じヘッダが付く", async () => {
		const response = await call("/settings", { method: "HEAD", env: { ASSETS: spaAssets() } });
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("");
		expect(response.headers.get("Cache-Control")).toBe(CACHE_CONTROL.html);
		expect(response.headers.get("X-Frame-Options")).toBe("DENY");
	});

	it("HTML 以外の静的ファイルは Cache-Control を書き換えない", async () => {
		const response = await call("/favicon.ico", { env: { ASSETS: spaAssets() } });
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBeNull();
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	});

	it.each([["/api"], ["/api/"], ["/api/v1/nope"], ["/api/v1/me/readings/x/y"]])(
		"/api/ で始まる %s は ASSETS に渡さない",
		async (path) => {
			const requested: string[] = [];
			const response = await call(path, { env: { ASSETS: spaAssets(requested) } });
			expect(response.status).toBe(404);
			expect(await errorCode(response)).toBe("not_found");
			expect(requested).toEqual([]);
		},
	);

	it("Worker に届いた /assets/* （存在しないアセット）は index.html ではなく 404", async () => {
		const requested: string[] = [];
		const response = await call("/assets/missing.js", { env: { ASSETS: spaAssets(requested) } });
		expect(response.status).toBe(404);
		expect(requested).toEqual([]);
	});

	it("GET / HEAD 以外は静的ページを返さない", async () => {
		for (const method of ["POST", "PUT", "DELETE"]) {
			const requested: string[] = [];
			const response = await call("/settings", { method, env: { ASSETS: spaAssets(requested) } });
			expect(response.status, method).toBe(404);
			expect(requested).toEqual([]);
		}
	});
});

describe("/og/*", () => {
	it("ラスタ画像を Cross-Origin-Resource-Policy: cross-origin つきで返す", async () => {
		const response = await call("/og/default.png", { env: { ASSETS: spaAssets() } });
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/png");
		expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	});

	it("存在しない画像と SVG は 404", async () => {
		for (const path of ["/og/missing.png", "/og/evil.svg", "/og/"]) {
			const response = await call(path, { env: { ASSETS: spaAssets() } });
			expect(response.status, path).toBe(404);
			expect(await errorCode(response), path).toBe("not_found");
			expect(response.headers.get("Cross-Origin-Resource-Policy"), path).toBe("cross-origin");
		}
	});
});
