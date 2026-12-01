import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { signFlow, unixSeconds } from "../src/lib/flow-cookie";
import { flowCookie, loginOptions, register, registerOptions } from "./helpers/auth-flow";
import { SoftAuthenticator } from "./helpers/authenticator";
import { clearDatabase, countRows, db } from "./helpers/db";
import { PUBLIC_ROUTES } from "./helpers/routes";
import { call, indexAssets } from "./helpers/worker";

// HTML を返す経路は ASSETS の index.html を使う。本物のアセット（apps/web/dist）はビルド前には
// 無いので、差し替える（CI の test ジョブはビルドしない）
const page = (path: string) => call(path, { env: { ASSETS: indexAssets() } });

beforeEach(clearDatabase);

/**
 * 匿名で呼べる全ルート（quality.md 3.3 の SEC-10）。ルートを足したらここにも足す。
 * 認証器の署名（または有効な復旧コード）を確かめるまで、D1 に1行も書かないこと。
 */
type AnonymousCall = [name: string, run: () => Promise<Response>];

async function anonymousCalls(
	victim: Awaited<ReturnType<typeof register>>,
): Promise<AnonymousCall[]> {
	const stranger = await SoftAuthenticator.create();
	const exp = unixSeconds(new Date()) + 200;
	const loginFlow = await signFlow(
		{ v: 1, kind: "login", challenge: "Y2hhbGxlbmdl", exp },
		env.FLOW_SIGNING_KEY,
	);
	return [
		["GET /auth/config", () => call("/api/v1/auth/config")],
		[
			"GET /auth/username-available（空き）",
			() => call("/api/v1/auth/username-available?username=test_free"),
		],
		[
			"GET /auth/username-available（使用中）",
			() => call(`/api/v1/auth/username-available?username=${victim.username}`),
		],
		[
			"GET /auth/username-available（不正）",
			() => call("/api/v1/auth/username-available?username=!!"),
		],
		["POST /auth/passkey/register/options", async () => (await registerOptions()).response],
		[
			"POST /auth/passkey/register/options（使用中の名前）",
			async () => (await registerOptions({ username: victim.username })).response,
		],
		[
			"POST /auth/passkey/register/options（Turnstile 不合格）",
			async () => (await registerOptions({ turnstile_token: "stub:fail" })).response,
		],
		["POST /auth/passkey/login/options", async () => (await loginOptions()).response],
		[
			"POST /auth/passkey/register/verify（Cookie なし）",
			async () =>
				call("/api/v1/auth/passkey/register/verify", {
					method: "POST",
					body: { response: await stranger.register({ challenge: "eA", user: { id: "eA" } }) },
				}),
		],
		[
			"POST /auth/passkey/register/verify（オリジン違いの応答）",
			async () => {
				const started = await registerOptions();
				return call("/api/v1/auth/passkey/register/verify", {
					method: "POST",
					cookie: flowCookie(started.flow),
					body: {
						response: await stranger.register(started.options, { origin: "https://evil.example" }),
					},
				});
			},
		],
		[
			"POST /auth/passkey/login/verify（Cookie なし）",
			async () =>
				call("/api/v1/auth/passkey/login/verify", {
					method: "POST",
					body: { response: await victim.authenticator.authenticate({ challenge: "eA" }) },
				}),
		],
		[
			"POST /auth/passkey/login/verify（未登録の credential）",
			async () =>
				call("/api/v1/auth/passkey/login/verify", {
					method: "POST",
					cookie: flowCookie(loginFlow),
					body: { response: await stranger.authenticate({ challenge: "Y2hhbGxlbmdl" }) },
				}),
		],
		[
			"POST /auth/passkey/login/verify（署名が合わない）",
			async () => {
				const started = await loginOptions();
				const forged = await stranger.authenticate(started.options, {
					userHandle: victim.authenticator.userHandle,
				});
				return call("/api/v1/auth/passkey/login/verify", {
					method: "POST",
					cookie: flowCookie(started.flow),
					body: {
						response: {
							...forged,
							id: victim.authenticator.credentialId,
							rawId: victim.authenticator.credentialId,
						},
					},
				});
			},
		],
		[
			"POST /auth/recovery（存在しないコード）",
			() =>
				call("/api/v1/auth/recovery", {
					method: "POST",
					body: { recovery_code: "0000-0000-0000-0000-0000-0000-0000-0000" },
				}),
		],
		[
			"POST /auth/recovery（形式違い）",
			() => call("/api/v1/auth/recovery", { method: "POST", body: { recovery_code: "x" } }),
		],
		["POST /auth/logout（未ログイン）", () => call("/api/v1/auth/logout", { method: "POST" })],
		["GET /me（未ログイン）", () => call("/api/v1/me")],
		["GET /（静的ページ）", () => page("/")],
		["GET /api/v1/nope", () => call("/api/v1/nope")],
		// 公開系の全ルート（/healthz、/readyz、/api/v1/public/*、/users/*、/embed/*）
		...PUBLIC_ROUTES.map((route): AnonymousCall => [`GET ${route.path}`, () => page(route.path)]),
		[
			"GET /api/v1/public/users/{存在するユーザー}",
			() => call(`/api/v1/public/users/${victim.username}`),
		],
		[
			"GET /api/v1/public/users/{存在するユーザー}/readings",
			() => call(`/api/v1/public/users/${victim.username}/readings`),
		],
		["GET /users/{存在するユーザー}", () => page(`/users/${victim.username}`)],
		["GET /embed/users/{存在するユーザー}", () => call(`/embed/users/${victim.username}`)],
	];
}

describe("匿名リクエストは D1 に書かない", () => {
	it("[SEC-10] 匿名で呼べる全ルートを呼んだ前後で、全テーブルの行数と内容が変わらない", async () => {
		const victim = await register();
		const before = await countRows();
		const snapshot = async () =>
			JSON.stringify([
				await db().query.users.findMany(),
				await db().query.sessions.findMany(),
				await db().query.passkeys.findMany(),
				await db().query.recoveryCodes.findMany(),
			]);
		const contentBefore = await snapshot();

		const calls = await anonymousCalls(victim);
		expect(calls.length).toBeGreaterThan(20);
		for (const [name, run] of calls) {
			const response = await run();
			expect(response.status, name).not.toBe(500);
			expect(await countRows(), name).toEqual(before);
		}
		expect(await snapshot()).toBe(contentBefore);
	});

	it("[SEC-10] 対照: 認証器の署名を通過した登録・ログインは書き込む（検査が意味を持つことの確認）", async () => {
		const before = await countRows();
		await register();
		const after = await countRows();
		expect(after.users).toBe(before.users + 1);
		expect(after.consumed_challenges).toBe(before.consumed_challenges + 1);
	});
});
