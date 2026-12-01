import { COOKIE_NAMES } from "@libx/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { passkeys, sessions } from "../src/db/schema";
import { addPasskey, flowCookie, login, loginOptions, register } from "./helpers/auth-flow";
import { SoftAuthenticator } from "./helpers/authenticator";
import { clearDatabase, countRows, db } from "./helpers/db";
import { createSession } from "./helpers/fixtures";
import { call, errorCode, nextIp, setCookies, untilRateLimited } from "./helpers/worker";

beforeEach(clearDatabase);

const LOGIN_VERIFY = "/api/v1/auth/passkey/login/verify";

async function expectLoginRejected(response: Response): Promise<void> {
	expect(response.status).toBe(401);
	expect(await errorCode(response)).toBe("authentication_failed");
	expect(setCookies(response)[COOKIE_NAMES.session]).toBeUndefined();
}

describe("ログイン", () => {
	it("パスキーでログインでき、新しいセッションが発行される（登録時とは別のトークン）", async () => {
		const account = await register();
		const before = await countRows();
		const started = await loginOptions();
		expect(started.response.status).toBe(200);
		const options = (await started.response.json()) as Record<string, unknown>;
		expect(options.allowCredentials).toEqual([]);
		expect(options.rpId).toBe("localhost");
		// options は D1 に触れない
		expect(await countRows()).toEqual(before);

		const loggedIn = await login(account.authenticator);
		expect(loggedIn.response.status).toBe(200);
		expect(await loggedIn.response.json()).toEqual({
			user: {
				username: account.username,
				display_name: "テスト",
				profile_visibility: "private",
				session_scope: "full",
			},
		});
		expect(loggedIn.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(loggedIn.sessionToken).not.toBe(account.sessionToken);
		expect((await call("/api/v1/me", { cookie: loggedIn.cookie })).status).toBe(200);
		// 署名カウンタと最終利用時刻が更新される
		const passkey = await db().query.passkeys.findFirst();
		expect(passkey?.counter).toBe(1);
		expect(passkey?.lastUsedAt).not.toBeNull();
	});

	it("ログアウトするとセッションが失効し、Cookie が消される", async () => {
		const account = await register();
		const response = await call("/api/v1/auth/logout", { method: "POST", cookie: account.cookie });
		expect(response.status).toBe(204);
		expect(setCookies(response)[COOKIE_NAMES.session]?.value).toBe("");
		expect((await countRows()).sessions).toBe(0);
		expect((await call("/api/v1/me", { cookie: account.cookie })).status).toBe(401);
	});

	it("[SEC-04] 同じ認証器の応答を再送しても2回目は 401（チャレンジの再利用拒否）", async () => {
		const account = await register();
		const started = await loginOptions();
		const body = { response: await account.authenticator.authenticate(started.options) };
		const first = await call(LOGIN_VERIFY, {
			method: "POST",
			cookie: flowCookie(started.flow),
			body,
		});
		expect(first.status).toBe(200);
		const before = await countRows();
		const replay = await call(LOGIN_VERIFY, {
			method: "POST",
			cookie: flowCookie(started.flow),
			body,
		});
		await expectLoginRejected(replay);
		expect(await countRows()).toEqual(before);
	});

	it("[SEC-04] 同じチャレンジへの応答を同時に送ると片方だけ成功する", async () => {
		const account = await register();
		const started = await loginOptions();
		// 署名カウンタを使わない認証器（常に 0）として、同じチャレンジに2つの有効な応答を作る
		const first = await account.authenticator.authenticate(started.options, { counter: 0 });
		const second = await account.authenticator.authenticate(started.options, { counter: 0 });
		const before = await countRows();
		const responses = await Promise.all(
			[first, second].map((response) =>
				call(LOGIN_VERIFY, {
					method: "POST",
					cookie: flowCookie(started.flow),
					body: { response },
				}),
			),
		);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
		const after = await countRows();
		expect(after.sessions).toBe(before.sessions + 1);
		expect(after.consumed_challenges).toBe(before.consumed_challenges + 1);
	});

	it("[SEC-04] オリジンや RP ID が違う応答、別のチャレンジへの応答は 401", async () => {
		const account = await register();
		const cases = [
			{ origin: "https://evil.example" },
			{ origin: "https://libx.ngstk.jp" },
			{ origin: "http://localhost:8788" },
			{ rpId: "evil.example" },
			{ rpId: "ngstk.jp" },
		];
		for (const overrides of cases) {
			const started = await loginOptions();
			const response = await call(LOGIN_VERIFY, {
				method: "POST",
				cookie: flowCookie(started.flow),
				body: { response: await account.authenticator.authenticate(started.options, overrides) },
			});
			await expectLoginRejected(response);
		}
		const started = await loginOptions();
		const other = await loginOptions();
		await expectLoginRejected(
			await call(LOGIN_VERIFY, {
				method: "POST",
				cookie: flowCookie(started.flow),
				body: { response: await account.authenticator.authenticate(other.options) },
			}),
		);
	});

	it("[SEC-04] Host を偽装しても、オリジンと RP ID は設定値と比べる", async () => {
		const account = await register();
		const authenticator = account.authenticator;
		const started = await loginOptions();
		const response = await call(`https://evil.example${LOGIN_VERIFY}`, {
			method: "POST",
			cookie: flowCookie(started.flow),
			origin: "http://localhost:8787",
			body: {
				response: await authenticator.authenticate(started.options, {
					origin: "https://evil.example",
					rpId: "evil.example",
				}),
			},
		});
		await expectLoginRejected(response);
	});

	it("[SEC-04] 他人の user handle・user handle なしの応答は 401", async () => {
		const alice = await register();
		const bob = await register();
		for (const userHandle of [bob.authenticator.userHandle, null, "AAAA"]) {
			const started = await loginOptions();
			const response = await call(LOGIN_VERIFY, {
				method: "POST",
				cookie: flowCookie(started.flow),
				body: { response: await alice.authenticator.authenticate(started.options, { userHandle }) },
			});
			await expectLoginRejected(response);
		}
	});

	it("[SEC-04] 登録されていない credential、他人の鍵で作った署名は 401", async () => {
		const alice = await register();
		const stranger = await SoftAuthenticator.create();
		stranger.userHandle = alice.authenticator.userHandle;

		const unknown = await loginOptions();
		await expectLoginRejected(
			await call(LOGIN_VERIFY, {
				method: "POST",
				cookie: flowCookie(unknown.flow),
				body: { response: await stranger.authenticate(unknown.options) },
			}),
		);

		// credential ID だけ被害者のものに差し替える（署名は攻撃者の鍵）
		const forged = await loginOptions();
		const assertion = await stranger.authenticate(forged.options);
		await expectLoginRejected(
			await call(LOGIN_VERIFY, {
				method: "POST",
				cookie: flowCookie(forged.flow),
				body: {
					response: {
						...assertion,
						id: alice.authenticator.credentialId,
						rawId: alice.authenticator.credentialId,
					},
				},
			}),
		);
	});

	it("[SEC-04] 失敗したログインは D1 に何も書かない", async () => {
		const account = await register();
		const before = await countRows();
		const started = await loginOptions();
		await call(LOGIN_VERIFY, {
			method: "POST",
			cookie: flowCookie(started.flow),
			body: {
				response: await account.authenticator.authenticate(started.options, {
					origin: "https://evil.example",
				}),
			},
		});
		expect(await countRows()).toEqual(before);
		expect((await db().query.passkeys.findFirst())?.lastUsedAt).toBeNull();
	});

	it("[SEC-04] セッションが失効した後は 401（ログアウト、個別失効、行の削除）", async () => {
		const account = await register();
		const second = await login(account.authenticator);
		const third = await login(account.authenticator);

		// 個別失効
		const list = (await (await call("/api/v1/me/sessions", { cookie: account.cookie })).json()) as {
			items: Array<{ id: string; current: boolean }>;
		};
		expect(list.items).toHaveLength(3);
		expect(list.items.filter((item) => item.current)).toHaveLength(1);
		const secondRow = await db().query.sessions.findMany();
		const target = list.items.find((item) => !item.current);
		const revoked = await call(`/api/v1/me/sessions/${target?.id}`, {
			method: "DELETE",
			cookie: account.cookie,
		});
		expect(revoked.status).toBe(204);
		expect(secondRow).toHaveLength(3);

		// 他の全端末のログアウト
		const others = await call("/api/v1/me/sessions", { method: "DELETE", cookie: account.cookie });
		expect(others.status).toBe(204);
		expect((await call("/api/v1/me", { cookie: second.cookie })).status).toBe(401);
		expect((await call("/api/v1/me", { cookie: third.cookie })).status).toBe(401);
		expect((await call("/api/v1/me", { cookie: account.cookie })).status).toBe(200);

		// ログアウト
		await call("/api/v1/auth/logout", { method: "POST", cookie: account.cookie });
		expect((await call("/api/v1/me", { cookie: account.cookie })).status).toBe(401);
		expect((await countRows()).sessions).toBe(0);
	});

	it("[SEC-04] 最後のパスキーは削除できない", async () => {
		const account = await register();
		const first = await db().query.passkeys.findFirst();
		const response = await call(`/api/v1/me/passkeys/${first?.id}`, {
			method: "DELETE",
			cookie: account.cookie,
		});
		expect(response.status).toBe(409);
		expect(await errorCode(response)).toBe("last_credential");
		expect((await countRows()).passkeys).toBe(1);

		// 2つあれば1つは消せる。残った1つは消せない
		const added = await addPasskey(account.cookie);
		expect(added.response.status).toBe(201);
		const ok = await call(`/api/v1/me/passkeys/${first?.id}`, {
			method: "DELETE",
			cookie: account.cookie,
		});
		expect(ok.status).toBe(204);
		const remaining = await db().query.passkeys.findFirst();
		const last = await call(`/api/v1/me/passkeys/${remaining?.id}`, {
			method: "DELETE",
			cookie: account.cookie,
		});
		expect(last.status).toBe(409);
		expect((await countRows()).passkeys).toBe(1);
		// 消したパスキーではログインできず、残したパスキーではできる
		expect((await login(account.authenticator)).response.status).toBe(401);
		expect((await login(added.authenticator)).response.status).toBe(200);
	});

	it("[SEC-04] 2つのパスキーを同時に削除しても、1つは必ず残る", async () => {
		const account = await register();
		await addPasskey(account.cookie);
		const rows = await db().query.passkeys.findMany();
		expect(rows).toHaveLength(2);
		const responses = await Promise.all(
			rows.map((row) =>
				call(`/api/v1/me/passkeys/${row.id}`, { method: "DELETE", cookie: account.cookie }),
			),
		);
		expect(responses.map((response) => response.status).sort()).toEqual([204, 409]);
		expect((await countRows()).passkeys).toBe(1);
	});

	it("[SEC-04] add フローは、開始したのと別のセッションでは完了できない", async () => {
		const alice = await register();
		const bob = await register();
		const aliceOther = await login(alice.authenticator);

		const started = await call("/api/v1/me/passkeys/options", {
			method: "POST",
			body: {},
			cookie: alice.cookie,
		});
		const flow = setCookies(started)[COOKIE_NAMES.flow]?.value;
		const options = (await started.json()) as { challenge: string; user: { id: string } };

		const before = await countRows();
		// 別人のセッション、同じ人の別のセッションのどちらでも完了できない
		for (const cookie of [bob.cookie, aliceOther.cookie]) {
			const authenticator = await SoftAuthenticator.create();
			const response = await call("/api/v1/me/passkeys/verify", {
				method: "POST",
				cookie: `${cookie}; ${flowCookie(flow)}`,
				body: { label: "攻撃者の鍵", response: await authenticator.register(options) },
			});
			expect(response.status).toBe(401);
			expect(await errorCode(response)).toBe("authentication_failed");
		}
		expect(await countRows()).toEqual(before);

		// 開始したセッションなら完了できる
		const authenticator = await SoftAuthenticator.create();
		const ok = await call("/api/v1/me/passkeys/verify", {
			method: "POST",
			cookie: `${alice.cookie}; ${flowCookie(flow)}`,
			body: { label: "2つ目", response: await authenticator.register(options) },
		});
		expect(ok.status).toBe(201);
	});
});

describe("セッション数の上限", () => {
	it("[SEC-09] 有効なセッションは最大20。ログインで超えると最も古いものが失効する", async () => {
		const account = await register();
		const user = await db().query.users.findFirst();
		const userId = user?.id ?? "";
		// 登録時の1件に加えて、古い順に19件を直接作る（合計20件）
		const base = Date.now() - 60 * 60 * 1000;
		const created = [];
		for (let i = 0; i < 19; i += 1) {
			created.push(await createSession(userId, { createdAt: new Date(base + i * 1000) }));
		}
		expect((await countRows()).sessions).toBe(20);
		const oldest = created[0];
		const secondOldest = created[1];
		if (!oldest || !secondOldest) throw new Error("fixtures");

		const loggedIn = await login(account.authenticator);
		expect(loggedIn.response.status).toBe(200);
		expect((await countRows()).sessions).toBe(20);
		expect((await call("/api/v1/me", { cookie: oldest.cookie })).status).toBe(401);
		expect((await call("/api/v1/me", { cookie: secondOldest.cookie })).status).toBe(200);
		expect((await call("/api/v1/me", { cookie: account.cookie })).status).toBe(200);
		expect((await call("/api/v1/me", { cookie: loggedIn.cookie })).status).toBe(200);

		// もう1回ログインすると、次に古いものが失効する
		await login(account.authenticator);
		expect((await countRows()).sessions).toBe(20);
		expect((await call("/api/v1/me", { cookie: secondOldest.cookie })).status).toBe(401);
	});

	it("[SEC-09] 上限は他のユーザーのセッションに影響しない", async () => {
		const alice = await register();
		const bob = await register();
		const aliceId =
			(await db().query.users.findFirst({ where: (u, { eq }) => eq(u.username, alice.username) }))
				?.id ?? "";
		for (let i = 0; i < 25; i += 1) {
			await createSession(aliceId, { createdAt: new Date(Date.now() - 3600_000 + i * 1000) });
		}
		await login(alice.authenticator);
		const rows = await db().select().from(sessions).where(eq(sessions.userId, aliceId));
		expect(rows).toHaveLength(20);
		expect((await call("/api/v1/me", { cookie: bob.cookie })).status).toBe(200);
	});
});

describe("ログインのレート制限", () => {
	it("[SEC-17] login/options と login/verify は IP あたり 20回/分を超えると 429 と Retry-After", async () => {
		const ip = nextIp();
		const { limited, allowed } = await untilRateLimited(
			20,
			async (index) =>
				(await loginOptions({ ip, headers: { "X-Forwarded-For": `198.51.100.${index}` } }))
					.response,
		);
		expect(allowed).toBeGreaterThanOrEqual(1);
		expect(limited.headers.get("Retry-After")).toBe("60");
		expect(limited.headers.getSetCookie()).toEqual([]);
		// verify も同じ制限に数えられる
		const assertion = await (await SoftAuthenticator.create()).authenticate({ challenge: "eA" });
		const verify = await untilRateLimited(20, () =>
			call(LOGIN_VERIFY, { method: "POST", ip, body: { response: assertion } }),
		);
		expect(verify.limited.status).toBe(429);
		expect((await loginOptions({ ip: nextIp() })).response.status).toBe(200);
	});
});

describe("パスキーの上限", () => {
	it("1ユーザー最大10個。11個目は 409 passkey_limit_reached で、チャレンジも消費されない", async () => {
		const account = await register();
		const userId = (await db().query.users.findFirst())?.id ?? "";
		for (let i = 0; i < 9; i += 1) {
			await db()
				.insert(passkeys)
				.values({
					id: crypto.randomUUID(),
					userId,
					credentialId: `cred-${i}`,
					publicKey: "pk",
					deviceType: "singleDevice",
					label: `p${i}`,
					createdAt: new Date().toISOString(),
				});
		}
		expect((await countRows()).passkeys).toBe(10);
		const before = await countRows();
		const added = await addPasskey(account.cookie);
		expect(added.response.status).toBe(409);
		expect(await errorCode(added.response)).toBe("passkey_limit_reached");
		expect(await countRows()).toEqual(before);
	});
});
