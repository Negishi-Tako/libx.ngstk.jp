import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { passkeys, retiredUsernames, users } from "../src/db/schema";
import { randomToken, uuidv7 } from "../src/lib/random";
import type { RegistrationInput } from "../src/repo/registration";
import { insertRegistration } from "../src/repo/registration";
import { clearDatabase, countRows, db } from "./helpers/db";
import { createUser } from "./helpers/fixtures";

beforeEach(clearDatabase);

const NOW = "2026-11-30T00:00:00.000Z";
const LATER = "2026-12-30T00:00:00.000Z";

function registration(
	username: string,
	overrides: Partial<RegistrationInput> = {},
): RegistrationInput {
	return {
		user: {
			id: uuidv7(),
			username,
			displayName: "テスト",
			webauthnUserHandle: randomToken(32),
			termsVersion: "1",
			termsAgreedAt: NOW,
		},
		passkey: {
			id: uuidv7(),
			credentialId: randomToken(32),
			publicKey: randomToken(77),
			counter: 0,
			transports: ["internal", "hybrid"],
			deviceType: "multiDevice",
			backedUp: true,
			label: "最初のパスキー",
		},
		recoveryCodeHashes: Array.from({ length: 8 }, () => randomToken(32)),
		session: {
			tokenHash: randomToken(32),
			id: uuidv7(),
			userAgentSummary: "test",
			expiresAt: LATER,
			absoluteExpiresAt: LATER,
		},
		challenge: { challengeHash: randomToken(32), expiresAt: NOW },
		nowIso: NOW,
		...overrides,
	};
}

const EMPTY = {
	users: 0,
	passkeys: 0,
	recovery_codes: 0,
	sessions: 0,
	consumed_challenges: 0,
};

describe("ユーザー登録の書き込み（DB の制約）", () => {
	it("成功すると、ユーザー・パスキー・復旧コード8行・セッション・使用済みチャレンジが1つの batch で入る", async () => {
		const input = registration("test_alice");
		expect(await insertRegistration(db(), input)).toEqual({ ok: true });
		expect(await countRows()).toMatchObject({
			users: 1,
			passkeys: 1,
			recovery_codes: 8,
			sessions: 1,
			consumed_challenges: 1,
		});
		const user = await db().query.users.findFirst();
		expect(user).toMatchObject({
			id: input.user.id,
			username: "test_alice",
			profileVisibility: "private",
			readingsTotal: 0,
		});
		const passkey = await db().query.passkeys.findFirst();
		expect(passkey).toMatchObject({
			userId: input.user.id,
			transports: ["internal", "hybrid"],
			backedUp: true,
		});
		const session = await db().query.sessions.findFirst();
		expect(session).toMatchObject({ userId: input.user.id, scope: "full", authMethod: "passkey" });
	});

	it("[SEC-11] 墓標にある名前では登録できず、ユーザー・パスキー・セッションが1行も残らない", async () => {
		await db().insert(retiredUsernames).values({ username: "test_retired" });
		const result = await insertRegistration(db(), registration("test_retired"));
		expect(result).toEqual({ ok: false, reason: "username_unavailable" });
		expect(await countRows()).toMatchObject({ ...EMPTY, retired_usernames: 1 });
	});

	it("[SEC-11] 使用中の名前では登録できず、既存ユーザー以外の行が1行も残らない", async () => {
		expect(await insertRegistration(db(), registration("test_alice"))).toEqual({ ok: true });
		const before = await countRows();

		const result = await insertRegistration(db(), registration("test_alice"));
		expect(result).toEqual({ ok: false, reason: "username_unavailable" });
		expect(await countRows()).toEqual(before);
		expect(before).toMatchObject({ users: 1, passkeys: 1, sessions: 1, recovery_codes: 8 });
	});

	it("[SEC-11] 同じ名前の同時登録は片方だけ成功し、失敗した側の行は1行も残らない", async () => {
		const inputs = Array.from({ length: 5 }, () => registration("test_race"));
		const results = await Promise.all(inputs.map((input) => insertRegistration(db(), input)));

		const succeeded = results.filter((result) => result.ok);
		expect(succeeded).toHaveLength(1);
		for (const result of results.filter((result) => !result.ok)) {
			expect(result).toEqual({ ok: false, reason: "username_unavailable" });
		}
		expect(await countRows()).toMatchObject({
			users: 1,
			passkeys: 1,
			recovery_codes: 8,
			sessions: 1,
			consumed_challenges: 1,
		});
		// 残っている行は、成功した1件のものだけ
		const winner = inputs[results.findIndex((result) => result.ok)];
		const passkey = await db().query.passkeys.findFirst();
		const session = await db().query.sessions.findFirst();
		expect(passkey?.userId).toBe(winner?.user.id);
		expect(session?.userId).toBe(winner?.user.id);
	});

	it("[SEC-11] 墓標にある名前と使用中の名前は、同じ結果（username_unavailable）になり区別できない", async () => {
		await createUser({ username: "test_taken" });
		await db().insert(retiredUsernames).values({ username: "test_retired" });
		const taken = await insertRegistration(db(), registration("test_taken"));
		const retired = await insertRegistration(db(), registration("test_retired"));
		expect(taken).toEqual(retired);
	});

	it("[SEC-11] 墓標に入っているのは別の名前なら登録できる（完全一致で判定する）", async () => {
		await db().insert(retiredUsernames).values({ username: "test_alice2" });
		expect(await insertRegistration(db(), registration("test_alice"))).toEqual({ ok: true });
	});

	it("使用済みのチャレンジでは登録できず、何も残らない", async () => {
		const first = registration("test_alice");
		expect(await insertRegistration(db(), first)).toEqual({ ok: true });
		const before = await countRows();

		const replay = registration("test_bob", { challenge: first.challenge });
		expect(await insertRegistration(db(), replay)).toEqual({
			ok: false,
			reason: "challenge_reused",
		});
		expect(await countRows()).toEqual(before);
	});

	it("既に登録されている credential ID では登録できず（duplicate_credential）、何も残らない", async () => {
		const first = registration("test_alice");
		expect(await insertRegistration(db(), first)).toEqual({ ok: true });
		const before = await countRows();
		const second = registration("test_bob");
		second.passkey.credentialId = first.passkey.credentialId;
		expect(await insertRegistration(db(), second)).toEqual({
			ok: false,
			reason: "duplicate_credential",
		});
		expect(await countRows()).toEqual(before);
	});

	it("想定外の制約違反（user handle の重複）は握りつぶさずに投げ、何も残らない", async () => {
		const first = registration("test_alice");
		expect(await insertRegistration(db(), first)).toEqual({ ok: true });
		const before = await countRows();
		const second = registration("test_bob");
		second.user.webauthnUserHandle = first.user.webauthnUserHandle;
		await expect(insertRegistration(db(), second)).rejects.toThrow();
		expect(await countRows()).toEqual(before);
	});
});

describe("Drizzle の batch について確かめたこと（implementation-plan.md M1）", () => {
	it("条件つき INSERT（INSERT ... SELECT ... WHERE）と sql タグを埋め込んだ文を batch に入れられ、各文の影響行数が取れる", async () => {
		await db().insert(retiredUsernames).values({ username: "test_retired" });
		const conditionalInsert = (username: string) =>
			db()
				.insert(retiredUsernames)
				.select(
					sql`SELECT ${`${username}_copy`} WHERE NOT EXISTS (SELECT 1 FROM ${retiredUsernames} WHERE ${retiredUsernames.username} = ${username})`,
				);

		const results = await db().batch([
			conditionalInsert("test_new"), // 1行
			conditionalInsert("test_retired"), // 条件に合わず 0行
			db()
				.update(retiredUsernames)
				.set({ username: sql`${retiredUsernames.username} || '_x'` })
				.where(sql`${retiredUsernames.username} LIKE ${"test_new%"}`),
			db().delete(passkeys).where(sql`(SELECT count(*) FROM ${passkeys}) > ${1}`),
			db().run(sql`DELETE FROM ${users}`), // 引数の無い生 SQL は入れられる
		]);

		expect(results.map((result) => result.meta.changes)).toEqual([1, 0, 1, 0, 0]);
		const rows = await db().select().from(retiredUsernames);
		expect(rows.map((row) => row.username).sort()).toEqual(["test_new_copy_x", "test_retired"]);
	});

	it("引数つきの db.run(sql) を batch に入れると失敗する（drizzle-orm 0.45.4 の制限。直ったらこのテストを消す）", async () => {
		await expect(
			db().batch([
				db().run(
					sql`DELETE FROM ${retiredUsernames} WHERE ${retiredUsernames.username} = ${"test_a"}`,
				),
			]),
		).rejects.toThrow(TypeError);
		// batch の外では使える
		const result = await db().run(
			sql`DELETE FROM ${retiredUsernames} WHERE ${retiredUsernames.username} = ${"test_a"}`,
		);
		expect(result.meta.changes).toBe(0);
	});

	it("batch は1文でも失敗すると全体が巻き戻る", async () => {
		await expect(
			db().batch([
				db().insert(retiredUsernames).values({ username: "test_a" }),
				db().insert(retiredUsernames).values({ username: "test_a" }),
			]),
		).rejects.toThrow();
		expect((await countRows()).retired_usernames).toBe(0);
	});

	it("条件つきの単文（最後のパスキーを消させない DELETE）の影響行数が取れる", async () => {
		const user = await createUser();
		const insert = (id: string) =>
			env.DB.prepare(
				`INSERT INTO passkeys (id, user_id, credential_id, public_key, device_type, label, created_at)
				 VALUES (?, ?, ?, 'pk', 'singleDevice', 'x', ?)`,
			)
				.bind(id, user.id, `cred-${id}`, NOW)
				.run();
		await insert("p1");
		await insert("p2");
		const remove = (id: string) =>
			db().run(sql`
				DELETE FROM ${passkeys}
				WHERE id = ${id} AND user_id = ${user.id}
				  AND (SELECT count(*) FROM ${passkeys} WHERE user_id = ${user.id}) > 1
			`);
		expect((await remove("p1")).meta.changes).toBe(1);
		expect((await remove("p2")).meta.changes).toBe(0);
		expect((await countRows()).passkeys).toBe(1);
	});
});
