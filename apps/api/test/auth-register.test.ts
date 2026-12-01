import { env } from "cloudflare:workers";
import { COOKIE_NAMES } from "@libx/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { retiredUsernames, usageCounters } from "../src/db/schema";
import { rateLimitKeyForIp } from "../src/lib/client";
import { hmacSha256Base64Url } from "../src/lib/hmac";
import { utcDate } from "../src/lib/time";
import { flowCookie, login, register, registerOptions } from "./helpers/auth-flow";
import { SoftAuthenticator } from "./helpers/authenticator";
import { clearDatabase, countRows, db } from "./helpers/db";
import { createUser } from "./helpers/fixtures";
import { call, errorCode, nextIp, setCookies, untilRateLimited } from "./helpers/worker";

beforeEach(clearDatabase);

const VERIFY = "/api/v1/auth/passkey/register/verify";

describe("ユーザーネームの重複チェック", () => {
	it("形式・予約語・使用中・削除済みを返し、使用中と削除済みを区別しない", async () => {
		await createUser({ username: "test_taken" });
		await db().insert(retiredUsernames).values({ username: "test_retired" });
		const check = async (username: string) =>
			(
				await call(`/api/v1/auth/username-available?username=${encodeURIComponent(username)}`)
			).json();
		expect(await check("test_free")).toEqual({ available: true });
		expect(await check("TEST_Free")).toEqual({ available: true });
		expect(await check("test_taken")).toEqual({ available: false, reason: "unavailable" });
		expect(await check("TEST_TAKEN")).toEqual({ available: false, reason: "unavailable" });
		expect(await check("test_retired")).toEqual({ available: false, reason: "unavailable" });
		expect(await check("admin")).toEqual({ available: false, reason: "reserved" });
		expect(await check("a b")).toEqual({ available: false, reason: "invalid" });
		expect(await check("")).toEqual({ available: false, reason: "invalid" });
	});
});

describe("登録", () => {
	it("パスキーで登録でき、セッションと復旧コード8個が発行される", async () => {
		const before = await countRows();
		const authenticator = await SoftAuthenticator.create();
		const started = await registerOptions({ username: "Test_Alice", display_name: "  アリス " });
		expect(started.response.status).toBe(200);
		// options は D1 に書かない
		expect(await countRows()).toEqual(before);

		const response = await call(VERIFY, {
			method: "POST",
			cookie: flowCookie(started.flow),
			headers: {
				"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0 Safari/537.36",
			},
			body: { response: await authenticator.register(started.options) },
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as { user: unknown; recovery_codes: string[] };
		expect(body.user).toEqual({
			username: "test_alice",
			display_name: "アリス",
			profile_visibility: "private",
			session_scope: "full",
		});
		expect(body.recovery_codes).toHaveLength(8);
		expect(new Set(body.recovery_codes).size).toBe(8);
		for (const code of body.recovery_codes) expect(code).toMatch(/^([0-9a-f]{4}-){7}[0-9a-f]{4}$/);

		expect(await countRows()).toMatchObject({
			users: 1,
			passkeys: 1,
			recovery_codes: 8,
			sessions: 1,
			consumed_challenges: 1,
			usage_counters: 1,
		});

		// セッション Cookie の属性
		const cookies = setCookies(response);
		const session = cookies[COOKIE_NAMES.session];
		expect(session?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(session?.attributes).toContain("HttpOnly");
		expect(session?.attributes).toContain("Secure");
		expect(session?.attributes).toContain("SameSite=Lax");
		expect(session?.attributes).toContain("Path=/");
		expect(session?.attributes).not.toMatch(/Domain=/i);
		// フロー Cookie は消される
		expect(cookies[COOKIE_NAMES.flow]?.value).toBe("");

		// D1 にはトークンも復旧コードも生の値では入っていない
		const stored = JSON.stringify([
			await db().query.sessions.findMany(),
			await db().query.recoveryCodes.findMany(),
		]);
		expect(stored).not.toContain(session?.value ?? "x");
		for (const code of body.recovery_codes) {
			expect(stored).not.toContain(code);
			expect(stored).not.toContain(code.replaceAll("-", ""));
		}
		const row = await db().query.sessions.findFirst();
		expect(row?.userAgentSummary).toBe("Chrome / macOS");

		const me = await call("/api/v1/me", { cookie: `${COOKIE_NAMES.session}=${session?.value}` });
		expect(await me.json()).toEqual({
			username: "test_alice",
			display_name: "アリス",
			profile_visibility: "private",
			session_scope: "full",
			passkey_count: 1,
			recovery_codes_remaining: 8,
			counts: { reading: 0, finished: 0, total: 0 },
		});

		// 登録したパスキーでログインできる
		const loggedIn = await login(authenticator);
		expect(loggedIn.response.status).toBe(200);
	});

	it("verify は Cookie の中のユーザーネームと表示名を使い、本文の値を使わない", async () => {
		const authenticator = await SoftAuthenticator.create();
		const started = await registerOptions({ username: "test_alice", display_name: "アリス" });
		const response = await call(VERIFY, {
			method: "POST",
			cookie: flowCookie(started.flow),
			body: {
				response: await authenticator.register(started.options),
				username: "test_mallory",
				display_name: "公式",
			},
		});
		expect(response.status).toBe(201);
		const user = await db().query.users.findFirst();
		expect(user?.username).toBe("test_alice");
		expect(user?.displayName).toBe("アリス");
	});

	it("規約の版が違う、入力が規則に合わない場合は 422 でフロー Cookie を発行しない", async () => {
		for (const body of [
			{ terms_version: "0" },
			{ username: "admin" },
			{ username: "ab" },
			{ display_name: "libx 公式" },
			{ display_name: "a\u202Eb" },
			{ turnstile_token: "" },
		]) {
			const started = await registerOptions(body);
			expect(started.response.status, JSON.stringify(body)).toBe(422);
			expect(started.flow, JSON.stringify(body)).toBeUndefined();
		}
	});

	it("オリジンや RP ID が違う認証器の応答は 401 で、何も書かれない", async () => {
		for (const overrides of [{ origin: "https://evil.example" }, { rpId: "evil.example" }]) {
			const authenticator = await SoftAuthenticator.create();
			const started = await registerOptions();
			const before = await countRows();
			const response = await call(VERIFY, {
				method: "POST",
				cookie: flowCookie(started.flow),
				body: { response: await authenticator.register(started.options, overrides) },
			});
			expect(response.status).toBe(401);
			expect(await errorCode(response)).toBe("authentication_failed");
			expect(await countRows()).toEqual(before);
		}
	});
});

describe("登録とユーザーネームの一意性（API 経由）", () => {
	it("[SEC-11] 予約語・不正な形式のユーザーネームでは登録を始められない", async () => {
		for (const username of ["admin", "libx", "support", "ab", "_abc", "123", "あいう", "a-b"]) {
			const started = await registerOptions({ username });
			expect(started.response.status, username).toBe(422);
			expect(started.flow, username).toBeUndefined();
		}
	});

	it("[SEC-11] ユーザーネームは小文字に正規化され、大文字違いは同じ名前として扱われる", async () => {
		await register({ username: "Test_Alice" });
		const user = await db().query.users.findFirst();
		expect(user?.username).toBe("test_alice");

		const authenticator = await SoftAuthenticator.create();
		const started = await registerOptions({ username: "TEST_ALICE" });
		const before = await countRows();
		const response = await call(VERIFY, {
			method: "POST",
			cookie: flowCookie(started.flow),
			body: { response: await authenticator.register(started.options) },
		});
		expect(response.status).toBe(409);
		expect(await errorCode(response)).toBe("username_unavailable");
		expect(await countRows()).toEqual(before);
	});

	it("[SEC-11] 墓標にある名前では登録が 409 になり、使用中の名前と同じ応答で、何も残らない", async () => {
		await db().insert(retiredUsernames).values({ username: "test_retired" });
		await createUser({ username: "test_taken" });
		const before = await countRows();
		const bodies: string[] = [];
		for (const username of ["test_retired", "test_taken"]) {
			const authenticator = await SoftAuthenticator.create();
			const started = await registerOptions({ username });
			expect(started.response.status).toBe(200);
			const response = await call(VERIFY, {
				method: "POST",
				cookie: flowCookie(started.flow),
				body: { response: await authenticator.register(started.options) },
			});
			expect(response.status).toBe(409);
			expect(setCookies(response)[COOKIE_NAMES.session]).toBeUndefined();
			bodies.push(await response.text());
		}
		expect(bodies[0]).toBe(bodies[1]);
		expect(await countRows()).toEqual(before);
	});

	it("[SEC-11] 同じ名前の同時登録は片方だけ成功する", async () => {
		const attempts = await Promise.all(
			Array.from({ length: 4 }, async () => {
				const authenticator = await SoftAuthenticator.create();
				const started = await registerOptions({ username: "test_race" });
				return { authenticator, started };
			}),
		);
		const responses = await Promise.all(
			attempts.map(async ({ authenticator, started }) =>
				call(VERIFY, {
					method: "POST",
					cookie: flowCookie(started.flow),
					body: { response: await authenticator.register(started.options) },
				}),
			),
		);
		expect(responses.map((response) => response.status).sort()).toEqual([201, 409, 409, 409]);
		expect(await countRows()).toMatchObject({
			users: 1,
			passkeys: 1,
			sessions: 1,
			recovery_codes: 8,
		});
	});
});

describe("Turnstile", () => {
	it.each([
		["不合格", "stub:fail"],
		["hostname 違い", "stub:hostname=evil.example"],
		["hostname が本番のもの（local の期待値と違う）", "stub:hostname=libx.ngstk.jp"],
		["siteverify の 500", "stub:http-error"],
		["タイムアウト", "stub:timeout"],
		["internal-error（再試行しても同じ）", "stub:internal-error"],
		["未知の指定", "stub:unknown"],
	])(
		"[SEC-15] %s なら register/options が拒否され、フロー Cookie が発行されない",
		async (_label, token) => {
			const before = await countRows();
			const started = await registerOptions({ turnstile_token: token });
			expect(started.response.status).toBe(422);
			expect(await started.response.json()).toEqual({
				error: {
					code: "validation_failed",
					message: "入力内容に誤りがあります",
					fields: [{ path: "turnstile_token", code: "turnstile_failed" }],
				},
			});
			expect(started.flow).toBeUndefined();
			expect(started.response.headers.getSetCookie()).toEqual([]);
			expect(await countRows()).toEqual(before);
		},
	);

	it("[SEC-15] トークンが無ければ拒否され、フロー Cookie が発行されない", async () => {
		for (const body of [
			{ turnstile_token: "" },
			{ turnstile_token: undefined },
			{ turnstile_token: 1 },
		]) {
			const started = await registerOptions(body);
			expect(started.response.status).toBe(422);
			expect(started.flow).toBeUndefined();
		}
	});

	it("[SEC-15] action の期待値が設定されていれば、action が違う・無い応答は拒否される", async () => {
		const env = { TURNSTILE_EXPECTED_ACTION: "register" };
		const wrong = await registerOptions({ turnstile_token: "stub:action=login" }, { env });
		expect(wrong.response.status).toBe(422);
		expect(wrong.flow).toBeUndefined();
		// テスト用キーと同じ「action なし」の応答も、期待値があれば拒否される
		const missing = await registerOptions({ turnstile_token: "token" }, { env });
		expect(missing.response.status).toBe(422);
		expect(missing.flow).toBeUndefined();

		const right = await registerOptions({ turnstile_token: "stub:action=register" }, { env });
		expect(right.response.status).toBe(200);
		expect(right.flow).toBeDefined();
	});

	it("[SEC-15] hostname の期待値は設定値から読む（production の値にすると、テスト用の応答は拒否される）", async () => {
		const env = { TURNSTILE_EXPECTED_HOSTNAME: "libx.ngstk.jp" };
		const rejected = await registerOptions({ turnstile_token: "token" }, { env });
		expect(rejected.response.status).toBe(422);
		expect(rejected.flow).toBeUndefined();
		const accepted = await registerOptions(
			{ turnstile_token: "stub:hostname=libx.ngstk.jp" },
			{ env },
		);
		expect(accepted.response.status).toBe(200);
	});

	it("[SEC-15] 通信失敗は同じ idempotency_key で1回だけ再試行し、2回目が合格なら通る", async () => {
		const started = await registerOptions({ turnstile_token: "stub:flaky" });
		expect(started.response.status).toBe(200);
		expect(started.flow).toBeDefined();
	});
});

describe("登録のレート制限", () => {
	it("[SEC-17] register/options は IP あたり 10回/分を超えると 429 と Retry-After", async () => {
		const ip = nextIp();
		const { limited, allowed } = await untilRateLimited(
			10,
			async () => (await registerOptions({}, { ip })).response,
		);
		expect(allowed).toBeGreaterThanOrEqual(1);
		expect(allowed).toBeLessThanOrEqual(20);
		expect(await errorCode(limited)).toBe("rate_limited");
		expect(limited.headers.get("Retry-After")).toBe("60");
		expect(limited.headers.getSetCookie()).toEqual([]);
		// 別の IP は制限されない
		expect((await registerOptions({}, { ip: nextIp() })).response.status).toBe(200);
	});

	it("[SEC-17] キーは CF-Connecting-IP。X-Forwarded-For を変えても回避できない", async () => {
		const ip = nextIp();
		const { limited } = await untilRateLimited(
			10,
			async (index) =>
				(
					await registerOptions(
						{},
						{
							ip,
							headers: {
								"X-Forwarded-For": `198.51.100.${index}`,
								"X-Real-IP": `203.0.113.${index}`,
							},
						},
					)
				).response,
		);
		expect(limited.status).toBe(429);
	});

	it("[SEC-17] 登録の成立は IP あたり 5件/日。6件目は 429 で、何も残らない", async () => {
		const ip = nextIp();
		// 2件は API 経由で登録し、カウンタが IP ごとに加算されることを確かめる
		await register({}, { ip });
		await register({}, { ip });
		const subject = (await db().query.usageCounters.findFirst())?.subject ?? "";
		expect(subject).toBe(
			`ip:${await hmacSha256Base64Url(
				env.IP_HASH_KEY,
				`${utcDate(new Date())}|${rateLimitKeyForIp(ip)}`,
			)}`,
		);
		// 残りは行を直接書き換えて上限に達した状態を作る（短期のレート制限 10回/分に掛からないように）
		await db().update(usageCounters).set({ count: 5 });
		const before = await countRows();

		const authenticator = await SoftAuthenticator.create();
		const started = await registerOptions({}, { ip });
		expect(started.response.status).toBe(200);
		const response = await call(VERIFY, {
			method: "POST",
			ip,
			cookie: flowCookie(started.flow),
			body: { response: await authenticator.register(started.options) },
		});
		expect(response.status).toBe(429);
		expect(await errorCode(response)).toBe("rate_limited");
		expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
		expect(setCookies(response)[COOKIE_NAMES.session]).toBeUndefined();
		expect(await countRows()).toEqual(before);

		// IP の生の値は D1 に入っていない（日替わりの HMAC だけ）
		const counters = await db().query.usageCounters.findMany();
		expect(counters).toHaveLength(1);
		expect(counters[0]?.count).toBe(5);
		expect(counters[0]?.subject).toMatch(/^ip:[A-Za-z0-9_-]{43}$/);
		expect(JSON.stringify(counters)).not.toContain(ip);

		// 別の IP からは登録できる
		await register({}, { ip: nextIp() });
	});
});
