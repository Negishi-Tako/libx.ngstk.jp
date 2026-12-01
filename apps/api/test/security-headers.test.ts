import { CACHE_CONTROL, classifyPath, securityHeadersFor } from "@libx/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { clearDatabase } from "./helpers/db";
import { createLoggedInUser } from "./helpers/fixtures";
import { call, errorCode, fakeAssets } from "./helpers/worker";

const options = { coverImageHosts: ["cover.openbd.jp"] };

/** 定義にあるヘッダがすべて付き、種別ごとに「付かないはず」のヘッダが付いていないこと。 */
function expectSecurityHeaders(response: Response, path: string): void {
	const responseClass = classifyPath(path);
	const expected = securityHeadersFor(responseClass, options);
	for (const [name, value] of Object.entries(expected)) {
		expect(response.headers.get(name), `${path}: ${name}`).toBe(value);
	}
	for (const name of ["X-Frame-Options", "X-Robots-Tag", "Cross-Origin-Resource-Policy"]) {
		if (!(name in expected)) {
			expect(response.headers.get(name), `${path}: ${name} は付かない`).toBeNull();
		}
	}
	// CORS ヘッダは（M5 で公開 JSON に付けるまで）どこにも付かない
	expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
}

beforeEach(clearDatabase);

describe("Worker が生成する応答のヘッダ", () => {
	it("[SEC-13] /healthz に API 用のヘッダが付く", async () => {
		const response = await call("/healthz");
		expect(response.status).toBe(200);
		expectSecurityHeaders(response, "/healthz");
		expect(response.headers.get("Content-Security-Policy")).toBe(
			"default-src 'none'; frame-ancestors 'none'",
		);
		expect(response.headers.get("X-Frame-Options")).toBe("DENY");
		expect(response.headers.get("Cache-Control")).toBe(CACHE_CONTROL.api);
	});

	it.each([
		["/api/v1/nope"],
		["/api/nope"],
		["/api"],
		["/api/"],
		["/api/v2/me"],
		["/api/v1/me/nope"],
		["/api/v1/auth/nope"],
		["/api/v1/books/nope/nope"],
	])(
		"[SEC-13] 未定義の %s は JSON の 404（index.html を返さない）で、API 用のヘッダが付く",
		async (path) => {
			let assetsCalled = false;
			const response = await call(path, {
				env: {
					ASSETS: fakeAssets(() => {
						assetsCalled = true;
						return new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } });
					}),
				},
			});
			expect(response.status).toBe(404);
			expect(response.headers.get("Content-Type")).toContain("application/json");
			expect(await response.json()).toEqual({
				error: { code: "not_found", message: "見つかりません" },
			});
			expect(assetsCalled).toBe(false);
			expectSecurityHeaders(response, path);
			expect(response.headers.get("Cache-Control")).toBe(CACHE_CONTROL.api);
		},
	);

	it("[SEC-13] 未定義の /api/* は POST でも JSON の 404", async () => {
		const response = await call("/api/v1/nope", { method: "POST", body: {} });
		expect(response.status).toBe(404);
		expect(await errorCode(response)).toBe("not_found");
		expectSecurityHeaders(response, "/api/v1/nope");
	});

	it("[SEC-13] /api/v1/me は未ログイン（401）でもログイン済みでも API 用のヘッダが付く", async () => {
		const anonymous = await call("/api/v1/me");
		expect(anonymous.status).toBe(401);
		expectSecurityHeaders(anonymous, "/api/v1/me");
		expect(anonymous.headers.get("Cache-Control")).toBe(CACHE_CONTROL.api);

		const { cookie } = await createLoggedInUser();
		const loggedIn = await call("/api/v1/me", { cookie });
		expect(loggedIn.status).not.toBe(401);
		expectSecurityHeaders(loggedIn, "/api/v1/me");
		expect(loggedIn.headers.get("Cache-Control")).toBe(CACHE_CONTROL.api);
	});

	it.each([
		["/api/v1/public/users/test_x"],
		["/api/v1/public/users/test_x/readings"],
		["/api/v1/public/nope"],
	])("[SEC-13] 公開 JSON %s に API 用のヘッダと noindex が付く", async (path) => {
		const response = await call(path);
		expectSecurityHeaders(response, path);
		expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
		expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
	});

	it.each([["/users/test_x"], ["/users/test_x/nope"], ["/users"]])(
		"[SEC-13] %s にアプリ用の CSP、X-Frame-Options: DENY、noindex が付く",
		async (path) => {
			const response = await call(path);
			expectSecurityHeaders(response, path);
			expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
			expect(response.headers.get("X-Frame-Options")).toBe("DENY");
			expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
		},
	);

	it.each([["/embed/users/test_x"], ["/embed/nope"], ["/embed"]])(
		"[SEC-13] %s だけ frame-ancestors * で、X-Frame-Options が無く、スクリプトを許可しない",
		async (path) => {
			const response = await call(path);
			expectSecurityHeaders(response, path);
			const csp = response.headers.get("Content-Security-Policy") ?? "";
			expect(csp).toContain("frame-ancestors *");
			expect(csp).toContain("default-src 'none'");
			expect(csp).not.toContain("script-src");
			expect(response.headers.get("X-Frame-Options")).toBeNull();
			expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
		},
	);

	it("[SEC-13] エラー応答（403、415、413、422、500）にもヘッダが付く", async () => {
		const forbidden = await call("/api/v1/auth/logout", {
			method: "POST",
			origin: "https://evil.example",
		});
		expect(forbidden.status).toBe(403);
		expectSecurityHeaders(forbidden, "/api/v1/auth/logout");

		const unsupported = await call("/api/v1/auth/logout", {
			method: "POST",
			contentType: "text/plain",
		});
		expect(unsupported.status).toBe(415);
		expectSecurityHeaders(unsupported, "/api/v1/auth/logout");

		const tooLarge = await call("/api/v1/auth/recovery", {
			method: "POST",
			body: "x".repeat(17 * 1024),
		});
		expect(tooLarge.status).toBe(413);
		expectSecurityHeaders(tooLarge, "/api/v1/auth/recovery");

		const invalid = await call("/api/v1/auth/recovery", { method: "POST", body: {} });
		expect(invalid.status).toBe(422);
		expectSecurityHeaders(invalid, "/api/v1/auth/recovery");

		const broken = await call("/healthz", { env: { ENVIRONMENT: "staging" } });
		expect(broken.status).toBe(500);
		expectSecurityHeaders(broken, "/healthz");
	});

	it("[SEC-13] ハンドラが例外を投げた場合の 500 にもヘッダが付き、詳細を返さない", async () => {
		const response = await call("/", {
			env: {
				ASSETS: fakeAssets(() => {
					throw new Error("secret detail: boom");
				}),
			},
		});
		expect(response.status).toBe(500);
		const text = await response.text();
		expect(JSON.parse(text)).toEqual({
			error: { code: "internal", message: "サーバーでエラーが発生しました" },
		});
		expect(text).not.toContain("boom");
		expectSecurityHeaders(response, "/");
	});
});
