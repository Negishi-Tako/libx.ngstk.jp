import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Bindings } from "../src/env";
import { resolveExternalServices } from "../src/external/resolve";
import { PRIVATE_ROUTES, PUBLIC_ROUTES } from "./helpers/routes";
import { call, errorCode, fakeAssets } from "./helpers/worker";

const html = fakeAssets(
	() =>
		new Response("<!doctype html><title>libx</title>", {
			headers: { "Content-Type": "text/html" },
		}),
);

describe("環境の検査", () => {
	it.each([
		["未設定", undefined],
		["空文字", ""],
		["staging", "staging"],
		["綴り違い", "prodution"],
		["大文字", "Production"],
		["前後に空白", " production"],
		["development", "development"],
		["test", "test"],
	])("[SEC-21] ENVIRONMENT が%s なら、すべてのリクエストが 500", async (_label, value) => {
		const overrides = { ENVIRONMENT: value, ASSETS: html } as unknown as Partial<Bindings>;
		const paths = [
			"/",
			"/settings",
			"/og/default.png",
			"/api/v1/nope",
			...PUBLIC_ROUTES.map((route) => route.path),
		];
		for (const path of paths) {
			const response = await call(path, { env: overrides });
			expect(response.status, path).toBe(500);
			expect(await errorCode(response), path).toBe("internal");
		}
		for (const route of PRIVATE_ROUTES) {
			const response = await call(route.path, {
				method: route.method,
				body: route.body,
				env: overrides,
			});
			expect(response.status, `${route.method} ${route.path}`).toBe(500);
		}
	});

	it.each([
		["FLOW_SIGNING_KEY が無い", { FLOW_SIGNING_KEY: undefined }],
		["FLOW_SIGNING_KEY が空", { FLOW_SIGNING_KEY: "" }],
		["FLOW_SIGNING_KEY が短い", { FLOW_SIGNING_KEY: "short" }],
		["IP_HASH_KEY が無い", { IP_HASH_KEY: undefined }],
		["2つの鍵が同じ値", { IP_HASH_KEY: env.FLOW_SIGNING_KEY }],
		["TURNSTILE_SECRET が空", { TURNSTILE_SECRET: "" }],
		["ALLOWED_ORIGIN が空", { ALLOWED_ORIGIN: "" }],
		["RP_ID が無い", { RP_ID: undefined }],
		["TURNSTILE_EXPECTED_HOSTNAME が空", { TURNSTILE_EXPECTED_HOSTNAME: "" }],
		// production では Workers Secret。登録し忘れ（未設定）のまま動かさない
		["TURNSTILE_SITE_KEY が無い", { TURNSTILE_SITE_KEY: undefined }],
		["TURNSTILE_SITE_KEY が空", { TURNSTILE_SITE_KEY: "" }],
	])("[SEC-21] %s なら、すべてのリクエストが 500", async (_label, overrides) => {
		for (const path of ["/", "/healthz", "/api/v1/me", "/api/v1/public/users/test_x"]) {
			const response = await call(path, { env: overrides as unknown as Partial<Bindings> });
			expect(response.status, path).toBe(500);
		}
		const post = await call("/api/v1/auth/passkey/login/options", {
			method: "POST",
			body: {},
			env: overrides as unknown as Partial<Bindings>,
		});
		expect(post.status).toBe(500);
		expect(post.headers.getSetCookie()).toEqual([]);
	});

	const PRODUCTION = {
		ENVIRONMENT: "production",
		ALLOWED_ORIGIN: "https://libx.ngstk.jp",
		RP_ID: "libx.ngstk.jp",
		TURNSTILE_EXPECTED_HOSTNAME: "libx.ngstk.jp",
		TURNSTILE_EXPECTED_ACTION: "register",
	};

	it("[SEC-21] ENVIRONMENT=local と、設定のそろった production なら動く", async () => {
		expect((await call("/healthz", { env: { ENVIRONMENT: "local" } })).status).toBe(200);
		expect((await call("/healthz", { env: PRODUCTION })).status).toBe(200);
	});

	// 実装レビュー I-13: production では、Turnstile の照合を弱める設定を実行時に検出する
	it.each([
		[
			"Turnstile の期待アクションが空（action の照合が省略される）",
			{ TURNSTILE_EXPECTED_ACTION: "" },
		],
		[
			"Turnstile の期待ホスト名がテスト用キーのもの",
			{ TURNSTILE_EXPECTED_HOSTNAME: "example.com" },
		],
		["許可オリジンが https でない", { ALLOWED_ORIGIN: "http://libx.ngstk.jp" }],
	])("[SEC-21] production で %s なら、すべてのリクエストが 500", async (_label, overrides) => {
		for (const path of ["/healthz", "/api/v1/auth/config", "/"]) {
			const response = await call(path, { env: { ...PRODUCTION, ...overrides } });
			expect(response.status, path).toBe(500);
		}
		const post = await call("/api/v1/auth/passkey/register/options", {
			method: "POST",
			origin: "https://libx.ngstk.jp",
			body: { username: "test_x1", display_name: "x", terms_version: "1", turnstile_token: "t" },
			env: { ...PRODUCTION, ...overrides },
		});
		expect(post.status).toBe(500);
		expect(post.headers.getSetCookie()).toEqual([]);
	});
});

describe("外部サービスのスタブ", () => {
	const base = env as unknown as Bindings;

	it("テストのビルドにはスタブが含まれている（下の検査が意味を持つための前提）", () => {
		expect(__LIBX_STUBS__).toBe(true);
	});

	it("[SEC-21] ENVIRONMENT=local かつ EXTERNAL_STUBS=1 のときだけスタブを使う", () => {
		expect(
			resolveExternalServices({ ...base, ENVIRONMENT: "local", EXTERNAL_STUBS: "1" }).kind,
		).toBe("stub");
	});

	it("[SEC-21] ENVIRONMENT=production では EXTERNAL_STUBS=1 でもスタブを使わない", () => {
		expect(
			resolveExternalServices({ ...base, ENVIRONMENT: "production", EXTERNAL_STUBS: "1" }).kind,
		).toBe("real");
	});

	it.each([
		["local", undefined],
		["local", ""],
		["local", "0"],
		["local", "true"],
		["local", "yes"],
		["local", " 1"],
		["production", undefined],
		["staging", "1"],
		["Local", "1"],
		["", "1"],
	])("[SEC-21] ENVIRONMENT=%j、EXTERNAL_STUBS=%j では本物の実装を使う", (environment, stubs) => {
		const overrides = { ...base, ENVIRONMENT: environment, EXTERNAL_STUBS: stubs } as Bindings;
		expect(resolveExternalServices(overrides).kind).toBe("real");
	});
});
