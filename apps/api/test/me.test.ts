import { beforeEach, describe, expect, it } from "vitest";
import { addPasskey, register } from "./helpers/auth-flow";
import { clearDatabase, countRows, db } from "./helpers/db";
import {
	createCatalogBook,
	createLoggedInUser,
	createPasskey,
	createReading,
	createSession,
} from "./helpers/fixtures";
import { call, errorCode } from "./helpers/worker";

beforeEach(clearDatabase);

describe("GET / PATCH /me", () => {
	it("件数は本人用（非公開を含む）で、他人の記録を含まない", async () => {
		const { user, cookie } = await createLoggedInUser();
		const other = await createLoggedInUser();
		const book = await createCatalogBook();
		const book2 = await createCatalogBook();
		await createReading(user.id, book.id, { status: "reading", visibility: "private" });
		await createReading(user.id, book2.id, { status: "finished" });
		await createReading(user.id, book2.id, { status: "finished", visibility: "private" });
		await createReading(other.user.id, book.id);
		await createPasskey(user.id);
		const me = await (await call("/api/v1/me", { cookie })).json();
		expect(me).toMatchObject({
			username: user.username,
			passkey_count: 1,
			recovery_codes_remaining: 0,
			counts: { reading: 1, finished: 2, total: 0 },
		});
	});

	it("表示名と公開設定を変更できる。ユーザーネームは変更できない", async () => {
		const { user, cookie } = await createLoggedInUser();
		const response = await call("/api/v1/me", {
			method: "PATCH",
			cookie,
			body: { display_name: "  新しい名前 ", profile_visibility: "public", username: "test_other" },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			username: user.username,
			display_name: "新しい名前",
			profile_visibility: "public",
		});
		const row = await db().query.users.findFirst();
		expect(row?.username).toBe(user.username);
		expect(row?.profileVisibility).toBe("public");

		const onlyVisibility = await call("/api/v1/me", {
			method: "PATCH",
			cookie,
			body: { profile_visibility: "private" },
		});
		expect(await onlyVisibility.json()).toMatchObject({
			display_name: "新しい名前",
			profile_visibility: "private",
		});
		expect((await call("/api/v1/me", { method: "PATCH", cookie, body: {} })).status).toBe(422);
		expect(
			(
				await call("/api/v1/me", {
					method: "PATCH",
					cookie,
					body: { profile_visibility: "friends" },
				})
			).status,
		).toBe(422);
	});

	it("他人の表示名は変わらない", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		await call("/api/v1/me", {
			method: "PATCH",
			cookie: alice.cookie,
			body: { display_name: "変更後" },
		});
		const row = await db().query.users.findFirst({ where: (u, { eq }) => eq(u.id, bob.user.id) });
		expect(row?.displayName).toBe(bob.user.displayName);
	});
});

describe("パスキーとセッションの所有者確認", () => {
	it("[SEC-08] 他人のパスキーの ID に対する PATCH / DELETE は 404 で、何も変わらない", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		await createPasskey(alice.user.id);
		await createPasskey(alice.user.id);
		const bobFirst = await createPasskey(bob.user.id, { label: "ボブの鍵" });
		await createPasskey(bob.user.id);
		const before = await db().query.passkeys.findMany();

		const patch = await call(`/api/v1/me/passkeys/${bobFirst.id}`, {
			method: "PATCH",
			cookie: alice.cookie,
			body: { label: "乗っ取り" },
		});
		expect(patch.status).toBe(404);
		expect(await errorCode(patch)).toBe("not_found");
		const remove = await call(`/api/v1/me/passkeys/${bobFirst.id}`, {
			method: "DELETE",
			cookie: alice.cookie,
		});
		expect(remove.status).toBe(404);
		expect(await errorCode(remove)).toBe("not_found");
		expect(await db().query.passkeys.findMany()).toEqual(before);

		// 存在しない ID と同じ応答
		const missing = await call("/api/v1/me/passkeys/0193a5b0-7c3e-7d4a-9b1c-2f3e4d5c6b7a", {
			method: "DELETE",
			cookie: alice.cookie,
		});
		expect(await missing.text()).toBe(await remove.text());
	});

	it("[SEC-08] パスキーの一覧には自分のものだけが出て、credential ID や公開鍵を含まない", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		const mine = await createPasskey(alice.user.id, { label: "アリスの鍵" });
		const theirs = await createPasskey(bob.user.id, { label: "ボブの鍵" });
		const response = await call("/api/v1/me/passkeys", { cookie: alice.cookie });
		const text = await response.text();
		expect(JSON.parse(text)).toEqual({
			items: [
				{
					id: mine.id,
					label: "アリスの鍵",
					created_at: mine.createdAt,
					last_used_at: null,
					backed_up: true,
				},
			],
		});
		expect(text).not.toContain(theirs.id);
		expect(text).not.toContain(mine.credentialId);
		expect(text).not.toContain(mine.publicKey);
	});

	it("[SEC-08] 他人のセッションの ID に対する DELETE は 404 で、失効しない", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		const response = await call(`/api/v1/me/sessions/${bob.session.row.id}`, {
			method: "DELETE",
			cookie: alice.cookie,
		});
		expect(response.status).toBe(404);
		expect((await call("/api/v1/me", { cookie: bob.cookie })).status).toBe(200);

		// 「他の全端末のログアウト」も他人のセッションには及ばない
		const aliceOther = await createSession(alice.user.id);
		await call("/api/v1/me/sessions", { method: "DELETE", cookie: alice.cookie });
		expect((await call("/api/v1/me", { cookie: aliceOther.cookie })).status).toBe(401);
		expect((await call("/api/v1/me", { cookie: bob.cookie })).status).toBe(200);
	});

	it("[SEC-08] セッションの一覧には自分の有効なものだけが出て、トークンやハッシュを含まない", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		const expired = await createSession(alice.user.id, {
			createdAt: new Date(Date.now() - 7200_000),
			expiresAt: new Date(Date.now() - 1000),
		});
		const response = await call("/api/v1/me/sessions", { cookie: alice.cookie });
		const text = await response.text();
		const body = JSON.parse(text) as { items: Array<Record<string, unknown>> };
		expect(body.items).toHaveLength(1);
		expect(body.items[0]).toEqual({
			id: alice.session.row.id,
			current: true,
			auth_method: "passkey",
			user_agent_summary: "test",
			created_at: alice.session.row.createdAt,
			last_seen_at: alice.session.row.lastSeenAt,
		});
		expect(text).not.toContain(bob.session.row.id);
		expect(text).not.toContain(expired.row.id);
		expect(text).not.toContain(alice.session.row.tokenHash);
		expect(text).not.toContain(alice.session.token);
	});
});

describe("パスキーのラベル", () => {
	it("ラベルを変更できる（NFC に正規化、前後の空白を除く）", async () => {
		const { user, cookie } = await createLoggedInUser();
		const passkey = await createPasskey(user.id);
		const response = await call(`/api/v1/me/passkeys/${passkey.id}`, {
			method: "PATCH",
			cookie,
			body: { label: "  仕事用の Macが " },
		});
		expect(response.status).toBe(200);
		expect(((await response.json()) as { label: string }).label).toBe("仕事用の Macが");
	});

	it.each([
		["改行", "a\nb"],
		["制御文字", "a\u0007b"],
		["Bidi 制御", "a\u202Eb"],
		["ゼロ幅スペース", "a\u200Bb"],
		["空", "   "],
		["51文字", "あ".repeat(51)],
	])("[SEC-20] ラベルに%sを含む変更は 422 で、ラベルは変わらない", async (_label, label) => {
		const { user, cookie } = await createLoggedInUser();
		const passkey = await createPasskey(user.id, { label: "元のラベル" });
		const response = await call(`/api/v1/me/passkeys/${passkey.id}`, {
			method: "PATCH",
			cookie,
			body: { label },
		});
		expect(response.status).toBe(422);
		expect((await db().query.passkeys.findFirst())?.label).toBe("元のラベル");
	});

	it("[SEC-20] パスキー追加時のラベルにも同じ規則を適用する（禁止語は適用しない）", async () => {
		const account = await register();
		for (const label of ["a\u202Eb", "a\nb", "\u200B", "あ".repeat(51)]) {
			const before = await countRows();
			const added = await addPasskey(account.cookie, label);
			expect(added.response.status, JSON.stringify(label)).toBe(422);
			expect(await countRows()).toEqual(before);
		}
		const ok = await addPasskey(account.cookie, "公式の iPhone");
		expect(ok.response.status).toBe(201);
		expect(((await ok.response.json()) as { passkey: { label: string } }).passkey.label).toBe(
			"公式の iPhone",
		);
	});
});
