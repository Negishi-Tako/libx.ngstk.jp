import { COOKIE_NAMES } from "@libx/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { sessions } from "../src/db/schema";
import { addPasskey, flowCookie, reauth, register } from "./helpers/auth-flow";
import { clearDatabase, countRows, db } from "./helpers/db";
import { createSession } from "./helpers/fixtures";
import { call, errorCode, setCookies } from "./helpers/worker";

beforeEach(clearDatabase);

const ELEVEN_MINUTES_AGO = () => new Date(Date.now() - 11 * 60 * 1000).toISOString();

async function ageAuthentication(): Promise<void> {
	await db().update(sessions).set({ authenticatedAt: ELEVEN_MINUTES_AGO() });
}

/** 「要(再)」の3つのルート。 */
async function sensitiveCalls(cookie: string, username: string) {
	const passkey = await db().query.passkeys.findFirst();
	return [
		[
			"DELETE /me",
			() =>
				call("/api/v1/me", {
					method: "DELETE",
					cookie,
					body: { confirm_username: `${username}_x` },
				}),
		],
		[
			"DELETE /me/passkeys/{id}",
			() => call(`/api/v1/me/passkeys/${passkey?.id}`, { method: "DELETE", cookie }),
		],
		[
			"POST /me/recovery-codes",
			() => call("/api/v1/me/recovery-codes", { method: "POST", cookie, body: {} }),
		],
	] as const;
}

describe("再認証", () => {
	it("[SEC-05] 認証から10分を過ぎると、アカウント削除・パスキー削除・復旧コード再発行は 403 reauth_required", async () => {
		const account = await register();
		// 10分以内は再認証なしで通る（403 にならない）
		for (const [name, run] of await sensitiveCalls(account.cookie, account.username)) {
			expect((await run()).status, name).not.toBe(403);
		}

		await ageAuthentication();
		const before = await countRows();
		for (const [name, run] of await sensitiveCalls(account.cookie, account.username)) {
			const response = await run();
			expect(response.status, name).toBe(403);
			expect(await errorCode(response), name).toBe("reauth_required");
		}
		expect(await countRows()).toEqual(before);
		// 再認証が要らない操作は通る
		expect((await call("/api/v1/me", { cookie: account.cookie })).status).toBe(200);
	});

	it("[SEC-05] 境界: 9分59秒前は通り、10分1秒前は 403", async () => {
		const account = await register();
		const set = (secondsAgo: number) =>
			db()
				.update(sessions)
				.set({ authenticatedAt: new Date(Date.now() - secondsAgo * 1000).toISOString() });
		await set(9 * 60 + 50);
		expect(
			(
				await call("/api/v1/me/recovery-codes", {
					method: "POST",
					cookie: account.cookie,
					body: {},
				})
			).status,
		).toBe(200);
		await set(10 * 60 + 5);
		expect(
			(
				await call("/api/v1/me/recovery-codes", {
					method: "POST",
					cookie: account.cookie,
					body: {},
				})
			).status,
		).toBe(403);
	});

	it("[SEC-05] 再認証すると通るようになり、セッションのユーザーとトークンは変わらない", async () => {
		const account = await register();
		await ageAuthentication();
		const beforeRow = await db().query.sessions.findFirst();

		const response = await reauth(account.cookie, account.authenticator);
		expect(response.status).toBe(204);
		// 新しいセッション Cookie は発行されない
		expect(setCookies(response)[COOKIE_NAMES.session]).toBeUndefined();
		expect(setCookies(response)[COOKIE_NAMES.flow]?.value).toBe("");

		const afterRow = await db().query.sessions.findFirst();
		expect((await countRows()).sessions).toBe(1);
		expect(afterRow?.tokenHash).toBe(beforeRow?.tokenHash);
		expect(afterRow?.id).toBe(beforeRow?.id);
		expect(afterRow?.userId).toBe(beforeRow?.userId);
		expect(afterRow?.createdAt).toBe(beforeRow?.createdAt);
		expect((afterRow?.authenticatedAt ?? "") > (beforeRow?.authenticatedAt ?? "")).toBe(true);

		const reissued = await call("/api/v1/me/recovery-codes", {
			method: "POST",
			cookie: account.cookie,
			body: {},
		});
		expect(reissued.status).toBe(200);
	});

	it("[SEC-05] reauth/options は userVerification: required で、allowCredentials は現在のユーザーのパスキーだけ", async () => {
		const alice = await register();
		const bob = await register();
		const added = await addPasskey(alice.cookie);
		const response = await call("/api/v1/auth/reauth/options", {
			method: "POST",
			body: {},
			cookie: alice.cookie,
		});
		const options = (await response.json()) as {
			userVerification: string;
			allowCredentials: Array<{ id: string }>;
		};
		expect(options.userVerification).toBe("required");
		expect(options.allowCredentials.map((credential) => credential.id).sort()).toEqual(
			[alice.authenticator.credentialId, added.authenticator.credentialId].sort(),
		);
		expect(options.allowCredentials.map((credential) => credential.id)).not.toContain(
			bob.authenticator.credentialId,
		);
	});

	it("[SEC-05] 別人のパスキーでは再認証できない（セッションのユーザーも入れ替わらない）", async () => {
		const alice = await register();
		const bob = await register();
		await ageAuthentication();
		const before = await db().query.sessions.findMany();

		// アリスのセッションで開始し、ボブの認証器で応答する
		const response = await reauth(alice.cookie, bob.authenticator);
		expect(response.status).toBe(401);
		expect(await errorCode(response)).toBe("authentication_failed");
		expect(await db().query.sessions.findMany()).toEqual(before);

		const stillRequired = await call("/api/v1/me/recovery-codes", {
			method: "POST",
			cookie: alice.cookie,
			body: {},
		});
		expect(stillRequired.status).toBe(403);
		const me = (await (await call("/api/v1/me", { cookie: alice.cookie })).json()) as {
			username: string;
		};
		expect(me.username).toBe(alice.username);
	});

	it("[SEC-05] User Verification なしの応答では再認証できない", async () => {
		const account = await register();
		await ageAuthentication();
		const before = await db().query.sessions.findFirst();
		const response = await reauth(account.cookie, account.authenticator, { userVerified: false });
		expect(response.status).toBe(401);
		expect((await db().query.sessions.findFirst())?.authenticatedAt).toBe(before?.authenticatedAt);
		// 対照: UV ありなら通る。ログインは UV なしでも通る（preferred）
		expect((await reauth(account.cookie, account.authenticator)).status).toBe(204);
	});

	it("[SEC-05] 再認証のフローは、開始したのと別のセッションでは完了できない", async () => {
		const account = await register();
		const userId = (await db().query.users.findFirst())?.id ?? "";
		const other = await createSession(userId, { authenticatedAt: new Date(Date.now() - 3600_000) });

		const started = await call("/api/v1/auth/reauth/options", {
			method: "POST",
			body: {},
			cookie: account.cookie,
		});
		const flow = setCookies(started)[COOKIE_NAMES.flow]?.value;
		const options = (await started.json()) as { challenge: string };
		const response = await call("/api/v1/auth/reauth/verify", {
			method: "POST",
			cookie: `${other.cookie}; ${flowCookie(flow)}`,
			body: { response: await account.authenticator.authenticate(options) },
		});
		expect(response.status).toBe(401);
		const row = await db().query.sessions.findFirst({
			where: (s, { eq }) => eq(s.id, other.row.id),
		});
		expect(row?.authenticatedAt).toBe(other.row.authenticatedAt);
	});

	it("[SEC-05] 同じ応答の再送では再認証できない", async () => {
		const account = await register();
		const started = await call("/api/v1/auth/reauth/options", {
			method: "POST",
			body: {},
			cookie: account.cookie,
		});
		const flow = setCookies(started)[COOKIE_NAMES.flow]?.value;
		const options = (await started.json()) as { challenge: string };
		const body = { response: await account.authenticator.authenticate(options) };
		const cookie = `${account.cookie}; ${flowCookie(flow)}`;
		expect(
			(await call("/api/v1/auth/reauth/verify", { method: "POST", cookie, body })).status,
		).toBe(204);
		await ageAuthentication();
		expect(
			(await call("/api/v1/auth/reauth/verify", { method: "POST", cookie, body })).status,
		).toBe(401);
		expect(
			(
				await call("/api/v1/me/recovery-codes", {
					method: "POST",
					cookie: account.cookie,
					body: {},
				})
			).status,
		).toBe(403);
	});

	it("[SEC-05] 復旧セッションは再認証できない", async () => {
		const account = await register();
		const userId = (await db().query.users.findFirst())?.id ?? "";
		const recovery = await createSession(userId, { scope: "recovery" });
		for (const path of ["/api/v1/auth/reauth/options", "/api/v1/auth/reauth/verify"]) {
			const response = await call(path, {
				method: "POST",
				cookie: recovery.cookie,
				body: path.endsWith("options")
					? {}
					: { response: await account.authenticator.authenticate({ challenge: "eA" }) },
			});
			expect(response.status, path).toBe(403);
			expect(await errorCode(response), path).toBe("recovery_scope");
			// フロー Cookie は発行されない（verify は、弾かれた場合でも削除の指定だけを返す）
			expect(setCookies(response)[COOKIE_NAMES.flow]?.value ?? "").toBe("");
		}
	});
});
