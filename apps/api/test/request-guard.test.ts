import { beforeEach, describe, expect, it } from "vitest";
import { clearDatabase, countRows } from "./helpers/db";
import { createLoggedInUser } from "./helpers/fixtures";
import { STATE_CHANGING_ROUTES } from "./helpers/routes";
import { call, errorCode, ORIGIN } from "./helpers/worker";

beforeEach(clearDatabase);

const routes = STATE_CHANGING_ROUTES.map(
	(route) => [`${route.method} ${route.path}`, route] as const,
);

const BAD_ORIGINS: Array<[string, string]> = [
	["別サイト", "https://evil.example"],
	["兄弟サブドメイン", "https://other.ngstk.jp"],
	["親ドメイン", "https://ngstk.jp"],
	["本番のオリジン（local の設定値と違う）", "https://libx.ngstk.jp"],
	["スキーム違い", "https://localhost:8787"],
	["ポート違い", "http://localhost:8788"],
	["ポートなし", "http://localhost"],
	["前方一致するホスト", "http://localhost:8787.evil.example"],
	["末尾にスラッシュ", `${ORIGIN}/`],
	["パスつき", `${ORIGIN}/path`],
	["大文字", "HTTP://LOCALHOST:8787"],
	["null（サンドボックスや data: URL から）", "null"],
	["空文字", ""],
];

describe("状態変更リクエストの検査（privateApp 全体）", () => {
	it("検査の対象になるルートがある", () => {
		expect(routes.length).toBeGreaterThan(15);
	});

	it.each(routes)("[SEC-07] %s: Origin が無いと 403 origin_mismatch", async (_name, route) => {
		const { cookie } = await createLoggedInUser();
		const response = await call(route.path, {
			method: route.method,
			body: route.body,
			cookie,
			origin: null,
		});
		expect(response.status).toBe(403);
		expect(await errorCode(response)).toBe("origin_mismatch");
	});

	it.each(routes)("[SEC-07] %s: Origin が違うと 403 origin_mismatch", async (_name, route) => {
		const { cookie } = await createLoggedInUser();
		const response = await call(route.path, {
			method: route.method,
			body: route.body,
			cookie,
			origin: "https://evil.example",
		});
		expect(response.status).toBe(403);
		expect(await errorCode(response)).toBe("origin_mismatch");
	});

	it.each(BAD_ORIGINS)("[SEC-07] Origin が%s（%j）なら 403", async (_label, origin) => {
		const { cookie } = await createLoggedInUser();
		for (const path of [
			"/api/v1/auth/logout",
			"/api/v1/me/readings",
			"/api/v1/auth/passkey/login/options",
		]) {
			const response = await call(path, { method: "POST", body: {}, cookie, origin });
			expect(response.status, path).toBe(403);
			expect(await errorCode(response), path).toBe("origin_mismatch");
		}
	});

	it("[SEC-07] Referer が正しくても Origin が無ければ 403（Referer では代用しない）", async () => {
		const response = await call("/api/v1/auth/logout", {
			method: "POST",
			origin: null,
			headers: { Referer: `${ORIGIN}/settings` },
		});
		expect(response.status).toBe(403);
	});

	it("[SEC-07] 設定値と違う Host 宛てでも、Origin は設定値とだけ比べる（Host から導出しない）", async () => {
		// Host と Origin をそろえて偽装しても通らない
		const response = await call("https://evil.example/api/v1/auth/logout", {
			method: "POST",
			origin: "https://evil.example",
		});
		expect(response.status).toBe(403);
		expect(await errorCode(response)).toBe("origin_mismatch");
	});

	it.each(routes)(
		"[SEC-07] %s: Content-Type が application/json でないと 415",
		async (_name, route) => {
			const { cookie } = await createLoggedInUser();
			const response = await call(route.path, {
				method: route.method,
				body: route.body,
				cookie,
				contentType: "text/plain",
			});
			expect(response.status).toBe(415);
			expect(await errorCode(response)).toBe("unsupported_media_type");
		},
	);

	it.each([
		["無し", null],
		["text/plain", "text/plain"],
		["フォーム", "application/x-www-form-urlencoded"],
		["multipart", "multipart/form-data; boundary=x"],
		["text/json", "text/json"],
		["application/jsonx", "application/jsonx"],
		["application/json-patch+json", "application/json-patch+json"],
		["パラメータに json を入れただけ", "text/plain; application/json"],
	])(
		"[SEC-07] Content-Type が%sなら 415（本文の無い POST も同じ）",
		async (_label, contentType) => {
			const { cookie } = await createLoggedInUser();
			const withBody = await call("/api/v1/me/readings", {
				method: "POST",
				cookie,
				contentType,
				body: JSON.stringify({ book_id: "x" }),
			});
			expect(withBody.status).toBe(415);
			const withoutBody = await call("/api/v1/auth/logout", {
				method: "POST",
				cookie,
				contentType,
			});
			expect(withoutBody.status).toBe(415);
		},
	);

	it.each([
		["application/json"],
		["application/json; charset=utf-8"],
		["Application/JSON"],
		["application/json ;charset=UTF-8"],
	])("[SEC-07] Content-Type %j と正しい Origin なら検査を通る", async (contentType) => {
		const { cookie } = await createLoggedInUser();
		const response = await call("/api/v1/auth/logout", { method: "POST", cookie, contentType });
		expect([403, 413, 415]).not.toContain(response.status);
	});

	it("[SEC-07] Origin の検査は Content-Type・セッション・入力の検証より先に行う", async () => {
		const response = await call("/api/v1/me/readings", {
			method: "POST",
			origin: "https://evil.example",
			contentType: "text/plain",
			body: "not json",
		});
		expect(response.status).toBe(403);
	});

	it.each(routes)("[SEC-07] %s: 16KB を超える本文は 413", async (_name, route) => {
		const { cookie } = await createLoggedInUser();
		const body = JSON.stringify({
			...(route.body as object | undefined),
			padding: "x".repeat(16 * 1024),
		});
		const response = await call(route.path, { method: route.method, body, cookie });
		expect(response.status).toBe(413);
		expect(await errorCode(response)).toBe("payload_too_large");
	});

	it("[SEC-07] ちょうど 16KB の本文は通り、1バイト超えると 413", async () => {
		const { cookie } = await createLoggedInUser();
		const overhead = JSON.stringify({ recovery_code: "x", padding: "" }).length;
		const atLimit = JSON.stringify({
			recovery_code: "x",
			padding: "x".repeat(16 * 1024 - overhead),
		});
		expect(new TextEncoder().encode(atLimit).length).toBe(16 * 1024);

		const ok = await call("/api/v1/auth/recovery", { method: "POST", body: atLimit, cookie });
		expect(ok.status).not.toBe(413);

		const over = await call("/api/v1/auth/recovery", {
			method: "POST",
			body: `${atLimit} `,
			cookie,
		});
		expect(over.status).toBe(413);
	});

	it("[SEC-07] Content-Length の無い（ストリームの）本文でも 16KB を超えると 413", async () => {
		const chunk = new TextEncoder().encode("x".repeat(1024));
		let sent = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent >= 64) {
					controller.close();
					return;
				}
				sent += 1;
				controller.enqueue(chunk);
			},
		});
		const response = await call("/api/v1/auth/recovery", { method: "POST", body: stream });
		expect(response.status).toBe(413);
		expect(await errorCode(response)).toBe("payload_too_large");
	});

	it("[SEC-07] 拒否されたリクエストは D1 に何も書かない", async () => {
		const { cookie } = await createLoggedInUser();
		const before = await countRows();
		for (const route of STATE_CHANGING_ROUTES) {
			await call(route.path, {
				method: route.method,
				body: route.body,
				cookie,
				origin: "https://evil.example",
			});
			await call(route.path, {
				method: route.method,
				body: route.body,
				cookie,
				contentType: "text/plain",
			});
		}
		expect(await countRows()).toEqual(before);
	});

	it("GET は Origin と Content-Type を要求しない", async () => {
		const { cookie } = await createLoggedInUser();
		const response = await call("/api/v1/me", { cookie });
		expect([403, 415]).not.toContain(response.status);
	});
});
