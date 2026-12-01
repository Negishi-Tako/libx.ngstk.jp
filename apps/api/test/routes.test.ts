import { beforeEach, describe, expect, it } from "vitest";
import { clearDatabase, countRows } from "./helpers/db";
import { createLoggedInUser } from "./helpers/fixtures";
import { PRIVATE_ROUTES, PUBLIC_ROUTES, SAMPLE_ID } from "./helpers/routes";
import { call, errorCode, indexAssets } from "./helpers/worker";

beforeEach(clearDatabase);

describe("ルートの定義（api.md 5章）", () => {
	it("api.md 5章のルートがすべて実装されている（501 のスタブが残っていない）", async () => {
		expect(PRIVATE_ROUTES.filter((route) => !route.implemented)).toEqual([]);
		expect(PUBLIC_ROUTES.filter((route) => !route.implemented)).toEqual([]);
		const { cookie } = await createLoggedInUser();
		for (const route of PRIVATE_ROUTES) {
			const response = await call(route.path, { method: route.method, body: route.body, cookie });
			expect(response.status, `${route.method} ${route.path}`).not.toBe(501);
			expect(response.status, `${route.method} ${route.path}`).not.toBe(500);
		}
		for (const route of PUBLIC_ROUTES) {
			const response = await call(route.path, { env: { ASSETS: indexAssets() } });
			expect(response.status, route.path).not.toBe(501);
			expect(response.status, route.path).not.toBe(500);
		}
	});

	it("GET /healthz は D1 に触れずに 200 を返す", async () => {
		const before = await countRows();
		const response = await call("/healthz");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: "ok" });
		expect(await countRows()).toEqual(before);
	});

	it("定義していないメソッドは 404（index.html を返さない）", async () => {
		const { cookie } = await createLoggedInUser();
		for (const [method, path] of [
			["PUT", "/api/v1/me"],
			["DELETE", "/api/v1/books"],
			["POST", `/api/v1/me/readings/${SAMPLE_ID}`],
			["PATCH", "/api/v1/auth/logout"],
		] as const) {
			const response = await call(path, { method, body: {}, cookie });
			expect(response.status, `${method} ${path}`).toBe(404);
			expect(await errorCode(response)).toBe("not_found");
		}
	});
});

describe("入力の検証とエラー形式（api.md 5.6）", () => {
	it("スキーマに合わない JSON は 422 validation_failed と fields を返す", async () => {
		const response = await call("/api/v1/auth/passkey/register/options", {
			method: "POST",
			body: {
				username: "admin",
				display_name: "公式アカウント",
				terms_version: "1",
				turnstile_token: "t",
			},
		});
		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			error: {
				code: "validation_failed",
				message: "入力内容に誤りがあります",
				fields: [
					{ path: "username", code: "reserved" },
					{ path: "display_name", code: "forbidden_word" },
				],
			},
		});
	});

	it("制御文字を含む表示名・ラベル・タイトル・著者は 422（forbidden_character）", async () => {
		const { cookie } = await createLoggedInUser();
		const cases: Array<[string, string, unknown, string]> = [
			["PATCH", "/api/v1/me", { display_name: "a\u202Eb" }, "display_name"],
			["PATCH", `/api/v1/me/passkeys/${SAMPLE_ID}`, { label: "a\u200Bb" }, "label"],
			["POST", "/api/v1/books", { title: "a\nb", authors: [] }, "title"],
			["POST", "/api/v1/books", { title: "ok", authors: ["ok", "a\u0000b"] }, "authors.1"],
		];
		for (const [method, path, body, field] of cases) {
			const response = await call(path, { method, body, cookie });
			expect(response.status, path).toBe(422);
			expect(await response.json(), path).toEqual({
				error: {
					code: "validation_failed",
					message: "入力内容に誤りがあります",
					fields: [{ path: field, code: "forbidden_character" }],
				},
			});
		}
	});

	it("読書記録の日付の組み合わせを検証する", async () => {
		const { cookie } = await createLoggedInUser();
		const invalid = [
			{ book_id: SAMPLE_ID, status: "finished" },
			{ book_id: SAMPLE_ID, status: "reading", finished_on: "2026-11-30" },
			{
				book_id: SAMPLE_ID,
				status: "finished",
				started_on: "2026-11-30",
				finished_on: "2026-11-29",
			},
			{ book_id: SAMPLE_ID, status: "reading", started_on: "2026-02-30" },
			{ book_id: SAMPLE_ID, status: "reading", started_on: "2026/11/30" },
			{ book_id: SAMPLE_ID, status: "paused" },
			{ book_id: "not-a-uuid", status: "reading" },
			{ book_id: SAMPLE_ID, status: "reading", visibility: "friends" },
		];
		for (const body of invalid) {
			const response = await call("/api/v1/me/readings", { method: "POST", body, cookie });
			expect(response.status, JSON.stringify(body)).toBe(422);
		}
		const valid = [
			{ book_id: SAMPLE_ID, status: "reading" },
			{ book_id: SAMPLE_ID, status: "finished", finished_on: "2026-11-30" },
			{
				book_id: SAMPLE_ID,
				status: "finished",
				started_on: "2026-11-30",
				finished_on: "2026-11-30",
			},
		];
		for (const body of valid) {
			const response = await call("/api/v1/me/readings", { method: "POST", body, cookie });
			// 検証は通る（本が存在しないので 404）
			expect(response.status, JSON.stringify(body)).toBe(404);
		}
	});

	it("JSON として読めない本文は 400 bad_request", async () => {
		const response = await call("/api/v1/auth/recovery", { method: "POST", body: "{not json" });
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: { code: "bad_request", message: "リクエストの形式が正しくありません" },
		});
	});

	it("クエリの検証に失敗すると 422", async () => {
		const { cookie } = await createLoggedInUser();
		for (const path of [
			"/api/v1/books/lookup?isbn=123",
			"/api/v1/books/lookup",
			"/api/v1/books/search?q=",
			"/api/v1/books/search?q=%20%20",
			"/api/v1/me/readings?limit=0",
			"/api/v1/me/readings?limit=101",
			"/api/v1/me/readings?limit=abc",
			"/api/v1/me/readings?status=paused",
		]) {
			const response = await call(path, { cookie });
			expect(response.status, path).toBe(422);
			expect(await errorCode(response), path).toBe("validation_failed");
		}
	});

	it("パスの ID の形式が違う場合は 404（存在しない ID と区別しない）", async () => {
		const { cookie } = await createLoggedInUser();
		for (const [method, path] of [
			["GET", "/api/v1/me/readings/not-a-uuid"],
			["DELETE", "/api/v1/me/readings/1%20OR%201=1"],
			["PATCH", "/api/v1/me/passkeys/123"],
			["DELETE", "/api/v1/me/sessions/abc"],
		] as const) {
			const body = method === "GET" ? undefined : { label: "x", status: "reading" };
			const response = await call(path, { method, body, cookie });
			expect(response.status, path).toBe(404);
			expect(await response.json(), path).toEqual({
				error: { code: "not_found", message: "見つかりません" },
			});
		}
	});

	it("エラー本文に request_id などリクエストごとに変わる値を入れない", async () => {
		const first = await call("/api/v1/public/nope");
		const second = await call("/api/v1/public/nope");
		expect(await first.text()).toBe(await second.text());
	});
});

describe("publicApp と privateApp の分離", () => {
	it("公開系のパスは、セッション Cookie の有無・有効無効で応答が変わらない", async () => {
		const { cookie } = await createLoggedInUser();
		for (const path of [
			"/api/v1/public/nope",
			"/api/v1/public",
			"/users/test_x/nope",
			"/embed/nope",
			...PUBLIC_ROUTES.map((route) => route.path),
		]) {
			const anonymous = await call(path);
			const loggedIn = await call(path, { cookie });
			const garbage = await call(path, { cookie: "__Host-libx_session=garbage" });
			expect(loggedIn.status, path).toBe(anonymous.status);
			expect(garbage.status, path).toBe(anonymous.status);
			const body = await anonymous.text();
			expect(await loggedIn.text(), path).toBe(body);
			expect(await garbage.text(), path).toBe(body);
			expect(anonymous.status, path).not.toBe(401);
		}
	});

	it("公開系の未定義パスは 404 で、privateApp の検査（Origin、セッション）に流れない", async () => {
		const get = await call("/api/v1/public/nope");
		expect(get.status).toBe(404);
		// privateApp に流れていれば 403 origin_mismatch になる
		const post = await call("/api/v1/public/users/test_x", {
			method: "POST",
			origin: "https://evil.example",
		});
		expect(post.status).toBe(404);
		expect(await errorCode(post)).toBe("not_found");
	});
});

describe("GET /auth/config", () => {
	it("公開の設定値（Turnstile のサイトキー、規約の版）だけを返す。シークレットは含まない", async () => {
		const response = await call("/api/v1/auth/config");
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(JSON.parse(text)).toEqual({
			turnstile_site_key: "1x00000000000000000000AA",
			terms_version: "1",
		});
		for (const secret of [
			"test-only-flow-signing-key",
			"test-only-ip-hash-key",
			"test-only-turnstile-secret",
		]) {
			expect(text).not.toContain(secret);
		}
		expect(response.headers.get("Cache-Control")).toBe("no-store");
	});
});
