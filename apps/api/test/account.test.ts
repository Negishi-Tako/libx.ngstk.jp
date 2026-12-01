import { beforeEach, describe, expect, it } from "vitest";
import { sessions, usageCounters } from "../src/db/schema";
import { addPasskey, flowCookie, login, register, registerOptions } from "./helpers/auth-flow";
import { SoftAuthenticator } from "./helpers/authenticator";
import { clearDatabase, countRows, db } from "./helpers/db";
import { createCatalogBook, createLoggedInUser } from "./helpers/fixtures";
import { call, errorCode, indexAssets, setCookies } from "./helpers/worker";

beforeEach(clearDatabase);

const assets = () => ({ ASSETS: indexAssets() });

/** 記録・手入力本・パスキー2つ・カウンタを持つ、公開のアカウントを作る。 */
async function populated(username = "test_leaving") {
	const account = await register({ username, display_name: "去る人" });
	await call("/api/v1/me", {
		method: "PATCH",
		cookie: account.cookie,
		body: { profile_visibility: "public" },
	});
	await addPasskey(account.cookie);
	const catalog = await createCatalogBook({ title: "CATALOG-BOOK" });
	const manual = (await (
		await call("/api/v1/books", {
			method: "POST",
			cookie: account.cookie,
			body: { title: "MANUAL-BOOK", authors: ["手入力"] },
		})
	).json()) as { id: string };
	await call("/api/v1/books", {
		method: "POST",
		cookie: account.cookie,
		body: { title: "UNUSED-MANUAL-BOOK" },
	});
	for (const [bookId, visibility] of [
		[catalog.id, "public"],
		[manual.id, "private"],
	] as const) {
		await call("/api/v1/me/readings", {
			method: "POST",
			cookie: account.cookie,
			body: {
				book_id: bookId,
				status: "finished",
				started_on: "2020-01-01",
				finished_on: "2020-02-01",
				visibility,
			},
		});
	}
	return { account, catalog };
}

function remove(cookie: string, confirm: string) {
	return call("/api/v1/me", { method: "DELETE", cookie, body: { confirm_username: confirm } });
}

describe("アカウント削除", () => {
	it("再認証（10分以内の認証）とユーザーネームの確認が必要", async () => {
		const { account } = await populated();
		const before = await countRows();

		// ユーザーネームが違う
		for (const confirm of ["test_other", "", "去る人"]) {
			const response = await remove(account.cookie, confirm);
			expect(response.status, confirm).toBe(422);
		}
		// 認証から10分を過ぎている
		await db()
			.update(sessions)
			.set({ authenticatedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() });
		const stale = await remove(account.cookie, "test_leaving");
		expect(stale.status).toBe(403);
		expect(await errorCode(stale)).toBe("reauth_required");
		expect(await countRows()).toEqual(before);
		// 未ログイン・復旧セッションでは削除できない
		expect(
			(await call("/api/v1/me", { method: "DELETE", body: { confirm_username: "test_leaving" } }))
				.status,
		).toBe(401);
	});

	it("[SEC-18] 削除後、削除前のセッション Cookie で /api/v1/me が 401（他の端末のセッションも）", async () => {
		const { account } = await populated();
		const otherDevice = await login(account.authenticator);
		expect((await call("/api/v1/me", { cookie: otherDevice.cookie })).status).toBe(200);

		const response = await remove(account.cookie, "test_leaving");
		expect(response.status).toBe(204);
		// 応答でセッション Cookie を消す
		expect(setCookies(response)["__Host-libx_session"]?.value).toBe("");

		for (const cookie of [account.cookie, otherDevice.cookie]) {
			for (const path of [
				"/api/v1/me",
				"/api/v1/me/readings",
				"/api/v1/me/export",
				"/api/v1/me/passkeys",
			]) {
				const after = await call(path, { cookie });
				expect(after.status, path).toBe(401);
				expect(await errorCode(after), path).toBe("unauthenticated");
			}
		}
		// 削除したアカウントのパスキー・復旧コードではログインできない
		expect((await login(account.authenticator)).response.status).toBe(401);
		const recovery = await call("/api/v1/auth/recovery", {
			method: "POST",
			body: { recovery_code: account.recoveryCodes[0] },
		});
		expect(recovery.status).toBe(401);
	});

	it("[SEC-11] 削除後、他の表に当該ユーザーの行が残らず、墓標にはユーザーネームだけが入る", async () => {
		const { account, catalog } = await populated();
		const survivor = await createLoggedInUser();
		await call("/api/v1/me/readings", {
			method: "POST",
			cookie: survivor.cookie,
			body: { book_id: catalog.id, status: "reading", started_on: "2020-01-01" },
		});
		const user = await db().query.users.findFirst({
			where: (u, { eq }) => eq(u.username, "test_leaving"),
		});
		const userId = user?.id ?? "";
		// 削除前: ユーザー別のカウンタがある
		expect(
			(await db().select().from(usageCounters)).some((row) => row.subject === `user:${userId}`),
		).toBe(true);

		expect((await remove(account.cookie, "test_leaving")).status).toBe(204);

		expect(await countRows()).toMatchObject({
			users: 1,
			passkeys: 0,
			recovery_codes: 0,
			sessions: 1,
			readings: 1, // 残った他人の記録
			books: 1, // 共有カタログの本だけ（手入力本は消える）
			retired_usernames: 1,
		});
		// どの表にも、削除したユーザーの ID・表示名・題名が残っていない
		const dump = JSON.stringify([
			await db().query.users.findMany(),
			await db().query.passkeys.findMany(),
			await db().query.sessions.findMany(),
			await db().query.recoveryCodes.findMany(),
			await db().query.readings.findMany(),
			await db().query.books.findMany(),
			await db().query.usageCounters.findMany(),
			await db().query.consumedChallenges.findMany(),
		]);
		for (const value of [
			userId,
			"去る人",
			"MANUAL-BOOK",
			"UNUSED-MANUAL-BOOK",
			user?.webauthnUserHandle ?? "x",
			account.authenticator.credentialId,
		]) {
			expect(dump, value).not.toContain(value);
		}
		// IP 別の登録カウンタ（日替わり HMAC。本人と結び付かない）以外に、カウンタも残らない
		const counters = await db().select().from(usageCounters);
		expect(counters.every((row) => !row.subject.includes(userId))).toBe(true);

		// 墓標: 列は username だけで、値はユーザーネーム文字列だけ
		const { env } = await import("cloudflare:workers");
		const retired = await env.DB.prepare("SELECT * FROM retired_usernames").all();
		expect(retired.results).toEqual([{ username: "test_leaving" }]);
	});

	it("[SEC-11] 削除後に同じ名前では登録できない（重複チェックも「使用できません」。大文字違いも不可）", async () => {
		const { account } = await populated();
		expect((await remove(account.cookie, "TEST_Leaving ")).status).toBe(204);

		const available = await (
			await call("/api/v1/auth/username-available?username=test_leaving")
		).json();
		expect(available).toEqual({ available: false, reason: "unavailable" });

		for (const username of ["test_leaving", "Test_Leaving"]) {
			const authenticator = await SoftAuthenticator.create();
			const started = await registerOptions({ username });
			const before = await countRows();
			const response = await call("/api/v1/auth/passkey/register/verify", {
				method: "POST",
				cookie: flowCookie(started.flow),
				body: { response: await authenticator.register(started.options) },
			});
			expect(response.status).toBe(409);
			expect(await errorCode(response)).toBe("username_unavailable");
			expect(await countRows()).toEqual(before);
		}
		// 別の名前なら登録できる
		await register({ username: "test_leaving2" });
	});

	it("[SEC-19] アカウント削除の直後のリクエストから、公開 JSON・埋め込み・OGP が 404 になる", async () => {
		const { account } = await populated();
		const paths = [
			"/api/v1/public/users/test_leaving",
			"/api/v1/public/users/test_leaving/readings",
			"/embed/users/test_leaving",
			"/users/test_leaving",
		];
		for (const path of paths) {
			const response = await call(path, { env: assets() });
			expect(response.status, path).toBe(200);
		}
		expect(await (await call(paths[1] ?? "")).text()).toContain("CATALOG-BOOK");

		expect((await remove(account.cookie, "test_leaving")).status).toBe(204);

		for (const path of paths) {
			const response = await call(path, { env: assets() });
			expect(response.status, path).toBe(404);
			const body = await response.text();
			expect(body, path).not.toContain("去る人");
			expect(body, path).not.toContain("CATALOG-BOOK");
			// 存在しないユーザーと同じ応答
			const missing = await call(path.replace("test_leaving", "test_neverwas"), { env: assets() });
			expect(body, path).toBe(await missing.text());
		}
	});

	it("他人のアカウントは消えない（確認に他人のユーザーネームを入れても消せない）", async () => {
		const { account } = await populated();
		const other = await register({ username: "test_staying" });
		expect((await remove(account.cookie, "test_staying")).status).toBe(422);
		expect((await remove(account.cookie, "test_leaving")).status).toBe(204);
		expect((await call("/api/v1/me", { cookie: other.cookie })).status).toBe(200);
		expect((await db().query.users.findMany()).map((user) => user.username)).toEqual([
			"test_staying",
		]);
	});
});

describe("エクスポート", () => {
	it("本人が入力した値と表示用の値だけを返し、ハッシュ・公開鍵・credential ID・トークン・内部 ID を含まない", async () => {
		const { account } = await populated();
		const stranger = await createLoggedInUser({ displayName: "無関係な人" });
		const strangerBook = await createCatalogBook({ title: "STRANGER-BOOK" });
		await call("/api/v1/me/readings", {
			method: "POST",
			cookie: stranger.cookie,
			body: { book_id: strangerBook.id, status: "reading" },
		});

		const response = await call("/api/v1/me/export", { cookie: account.cookie });
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		const text = await response.text();
		const data = JSON.parse(text) as Record<string, unknown>;
		expect(Object.keys(data).sort()).toEqual([
			"exported_at",
			"manual_books",
			"passkeys",
			"readings",
			"user",
		]);
		expect(data.user).toEqual({
			username: "test_leaving",
			display_name: "去る人",
			profile_visibility: "public",
			terms_version: "1",
			terms_agreed_at: expect.any(String),
			created_at: expect.any(String),
		});
		expect(data.passkeys).toHaveLength(2);
		expect(Object.keys((data.passkeys as object[])[0] ?? {}).sort()).toEqual([
			"created_at",
			"label",
			"last_used_at",
		]);
		expect(data.readings).toEqual([
			{
				book: {
					isbn13: expect.any(String),
					title: "CATALOG-BOOK",
					authors: ["著者 太郎"],
					publisher: "テスト出版",
					published_on: "2020-01",
					source: "openbd",
				},
				status: "finished",
				visibility: "public",
				started_on: "2020-01-01",
				finished_on: "2020-02-01",
				created_at: expect.any(String),
				updated_at: expect.any(String),
			},
			{
				book: {
					title: "MANUAL-BOOK",
					authors: ["手入力"],
					publisher: "",
					published_on: "",
					source: "manual",
				},
				status: "finished",
				visibility: "private",
				started_on: "2020-01-01",
				finished_on: "2020-02-01",
				created_at: expect.any(String),
				updated_at: expect.any(String),
			},
		]);
		expect((data.manual_books as Array<{ title: string }>).map((book) => book.title)).toEqual([
			"MANUAL-BOOK",
			"UNUSED-MANUAL-BOOK",
		]);

		// 秘密・内部の値が入っていない
		const user = await db().query.users.findFirst({
			where: (u, { eq }) => eq(u.username, "test_leaving"),
		});
		const passkeyRows = await db().query.passkeys.findMany();
		const sessionRows = await db().query.sessions.findMany();
		const codeRows = await db().query.recoveryCodes.findMany();
		const forbidden = [
			user?.id,
			user?.webauthnUserHandle,
			account.sessionToken,
			...passkeyRows.flatMap((row) => [row.id, row.credentialId, row.publicKey]),
			...sessionRows.flatMap((row) => [row.id, row.tokenHash]),
			...codeRows.map((row) => row.codeHash),
			...account.recoveryCodes,
			"STRANGER-BOOK",
			"無関係な人",
		];
		for (const value of forbidden) {
			expect(text, String(value)).not.toContain(String(value));
		}
		for (const key of [
			"credential",
			"public_key",
			"token",
			"hash",
			"user_handle",
			'"id"',
			"counter",
		]) {
			expect(text, key).not.toContain(key);
		}
	});

	it("未ログイン・復旧セッションではエクスポートできない", async () => {
		expect((await call("/api/v1/me/export")).status).toBe(401);
	});
});
