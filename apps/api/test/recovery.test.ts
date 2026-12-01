import { COOKIE_NAMES } from "@libx/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { recoveryCodes, sessions } from "../src/db/schema";
import { addPasskey, login, register } from "./helpers/auth-flow";
import { clearDatabase, countRows, db } from "./helpers/db";
import { PRIVATE_ROUTES } from "./helpers/routes";
import {
	call,
	cookieHeader,
	errorCode,
	nextIp,
	setCookies,
	untilRateLimited,
} from "./helpers/worker";

beforeEach(clearDatabase);

const RECOVERY = "/api/v1/auth/recovery";

async function recover(code: string, options: { ip?: string } = {}) {
	const response = await call(RECOVERY, {
		method: "POST",
		body: { recovery_code: code },
		...options,
	});
	const token = setCookies(response)[COOKIE_NAMES.session]?.value;
	return { response, token, cookie: cookieHeader({ [COOKIE_NAMES.session]: token }) };
}

describe("復旧コード", () => {
	it("復旧コードだけでログインでき（ユーザーネーム不要）、scope=recovery のセッションになる", async () => {
		const account = await register();
		const code = account.recoveryCodes[0] ?? "";
		const recovered = await recover(code);
		expect(recovered.response.status).toBe(200);
		expect(await recovered.response.json()).toEqual({
			user: {
				username: account.username,
				display_name: "テスト",
				profile_visibility: "private",
				session_scope: "recovery",
			},
		});
		const row = await db().query.sessions.findFirst({
			where: (s, { eq }) => eq(s.scope, "recovery"),
		});
		expect(row?.authMethod).toBe("recovery_code");
		// 発行から15分固定（expires_at と absolute_expires_at が同じ）
		expect(row?.expiresAt).toBe(row?.absoluteExpiresAt);
		const lifetime = Date.parse(row?.expiresAt ?? "") - Date.parse(row?.createdAt ?? "");
		expect(lifetime).toBe(15 * 60 * 1000);

		const me = (await (await call("/api/v1/me", { cookie: recovered.cookie })).json()) as Record<
			string,
			unknown
		>;
		expect(me.session_scope).toBe("recovery");
		expect(me.recovery_codes_remaining).toBe(7);
	});

	it("表記のゆれ（大文字、空白、ハイフンなし）を受け付ける", async () => {
		const account = await register();
		const [a = "", b = "", c = ""] = account.recoveryCodes;
		expect((await recover(a.toUpperCase())).response.status).toBe(200);
		expect((await recover(` ${b.replaceAll("-", " ")} `)).response.status).toBe(200);
		expect((await recover(c.replaceAll("-", ""))).response.status).toBe(200);
	});

	it("[SEC-06] コードは1回だけ使える（再利用、同時送信）", async () => {
		const account = await register();
		const [first = "", second = ""] = account.recoveryCodes;
		expect((await recover(first)).response.status).toBe(200);
		const before = await countRows();
		const reused = await recover(first);
		expect(reused.response.status).toBe(401);
		expect(await errorCode(reused.response)).toBe("authentication_failed");
		expect(reused.token).toBeUndefined();
		expect(await countRows()).toEqual(before);

		// 同時に送っても片方だけ
		const results = await Promise.all([recover(second), recover(second), recover(second)]);
		expect(results.map((result) => result.response.status).sort()).toEqual([200, 401, 401]);
		expect((await countRows()).sessions).toBe(before.sessions + 1);
	});

	it("[SEC-06] 失敗の応答は理由によらず同一（存在しない、使用済み、形式違い）で、D1 に書かない", async () => {
		const account = await register();
		const used = account.recoveryCodes[0] ?? "";
		await recover(used);
		const before = await countRows();
		const bodies = new Set<string>();
		for (const code of [
			used,
			"0000-0000-0000-0000-0000-0000-0000-0000",
			"not-a-code",
			"zzzz-zzzz-zzzz-zzzz-zzzz-zzzz-zzzz-zzzz",
			account.username,
			"' OR 1=1 --",
		]) {
			const result = await recover(code);
			expect(result.response.status, code).toBe(401);
			expect(result.token, code).toBeUndefined();
			bodies.add(await result.response.text());
		}
		expect(bodies.size).toBe(1);
		expect(await countRows()).toEqual(before);
	});

	it("[SEC-06] 復旧セッションで呼べるのは5つの API だけ", async () => {
		const account = await register();
		const allowed: string[] = [];
		for (const [index, route] of PRIVATE_ROUTES.filter(
			(route) => route.auth !== "none",
		).entries()) {
			// ルートごとに新しい復旧セッションを使う（ログアウトでセッションが消えるため）
			const recovered = await recover(account.recoveryCodes[index % 8] ?? "");
			if (index % 8 === 7) {
				await db().update(recoveryCodes).set({ usedAt: null });
			}
			expect(recovered.response.status).toBe(200);
			const response = await call(route.path, {
				method: route.method,
				body: route.body,
				cookie: recovered.cookie,
			});
			const code = response.ok || response.status === 204 ? undefined : await errorCode(response);
			expect(code, `${route.method} ${route.path}`).not.toBe("unauthenticated");
			if (code === "recovery_scope") {
				expect(response.status).toBe(403);
				continue;
			}
			allowed.push(`${route.method} ${route.path}`);
		}
		expect(allowed.sort()).toEqual([
			"GET /api/v1/me",
			"GET /api/v1/me/passkeys",
			"POST /api/v1/auth/logout",
			"POST /api/v1/me/passkeys/options",
			"POST /api/v1/me/passkeys/verify",
		]);
	});

	it("[SEC-06] 発行から15分を過ぎると 401。途中で API を呼んでも延びない", async () => {
		const account = await register();
		const recovered = await recover(account.recoveryCodes[0] ?? "");
		const issued = await db().query.sessions.findFirst({
			where: (s, { eq }) => eq(s.scope, "recovery"),
		});

		// 14分経過した状態にする（発行時刻・最終利用・期限を14分前にずらす）。
		// last_seen_at を2時間前にして、通常セッションならスライドが起きる条件にしておく
		const shift = (iso: string, ms: number) => new Date(Date.parse(iso) - ms).toISOString();
		const fourteen = 14 * 60 * 1000;
		await db()
			.update(sessions)
			.set({
				createdAt: shift(issued?.createdAt ?? "", fourteen),
				lastSeenAt: shift(issued?.createdAt ?? "", 2 * 60 * 60 * 1000),
				expiresAt: shift(issued?.expiresAt ?? "", fourteen),
				absoluteExpiresAt: shift(issued?.absoluteExpiresAt ?? "", fourteen),
			})
			.where(eq(sessions.scope, "recovery"));
		const beforeCalls = await db().query.sessions.findFirst({
			where: (s, { eq }) => eq(s.scope, "recovery"),
		});

		// まだ有効。何度呼んでも期限は延びない
		for (let i = 0; i < 3; i += 1) {
			expect((await call("/api/v1/me", { cookie: recovered.cookie })).status).toBe(200);
			expect((await call("/api/v1/me/passkeys", { cookie: recovered.cookie })).status).toBe(200);
		}
		const afterCalls = await db().query.sessions.findFirst({
			where: (s, { eq }) => eq(s.scope, "recovery"),
		});
		expect(afterCalls).toEqual(beforeCalls);

		// さらに2分進める（発行から16分）→ 401
		const two = 2 * 60 * 1000;
		await db()
			.update(sessions)
			.set({
				expiresAt: shift(afterCalls?.expiresAt ?? "", two),
				absoluteExpiresAt: shift(afterCalls?.absoluteExpiresAt ?? "", two),
			})
			.where(eq(sessions.scope, "recovery"));
		for (const path of ["/api/v1/me", "/api/v1/me/passkeys"]) {
			const response = await call(path, { cookie: recovered.cookie });
			expect(response.status).toBe(401);
			expect(await errorCode(response)).toBe("unauthenticated");
		}
		// 使ったコードは使用済みのまま
		expect((await recover(account.recoveryCodes[0] ?? "")).response.status).toBe(401);
	});

	it("[SEC-06] パスキーを追加すると昇格し、セッションが発行し直され、旧トークンは 401", async () => {
		const account = await register();
		const recovered = await recover(account.recoveryCodes[0] ?? "");
		const added = await addPasskey(recovered.cookie, "新しい端末");
		expect(added.response.status).toBe(201);
		expect(added.newSessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(added.newSessionToken).not.toBe(recovered.token);

		// 旧（復旧）トークンは使えない
		expect((await call("/api/v1/me", { cookie: recovered.cookie })).status).toBe(401);
		// 新しいセッションは通常セッション
		const cookie = cookieHeader({ [COOKIE_NAMES.session]: added.newSessionToken });
		const me = (await (await call("/api/v1/me", { cookie })).json()) as Record<string, unknown>;
		expect(me.session_scope).toBe("full");
		expect(me.passkey_count).toBe(2);
		expect((await call("/api/v1/me/sessions", { cookie })).status).toBe(200);
		expect(
			await db().query.sessions.findFirst({ where: (s, { eq }) => eq(s.scope, "recovery") }),
		).toBeUndefined();
		const promoted = await db().query.sessions.findFirst({
			where: (s, { eq }) => eq(s.authMethod, "passkey"),
			orderBy: (s, { desc }) => desc(s.createdAt),
		});
		expect(
			Date.parse(promoted?.absoluteExpiresAt ?? "") - Date.parse(promoted?.createdAt ?? ""),
		).toBe(90 * 24 * 3600 * 1000);
		// 追加したパスキーでログインできる
		expect((await login(added.authenticator)).response.status).toBe(200);
	});

	it("[SEC-06] 通常セッションでのパスキー追加では、セッションは発行し直されない", async () => {
		const account = await register();
		const added = await addPasskey(account.cookie);
		expect(added.response.status).toBe(201);
		expect(added.newSessionToken).toBeUndefined();
		expect((await call("/api/v1/me", { cookie: account.cookie })).status).toBe(200);
	});

	it("復旧コードを再発行すると、古いコードは使えなくなる", async () => {
		const account = await register();
		const response = await call("/api/v1/me/recovery-codes", {
			method: "POST",
			cookie: account.cookie,
			body: {},
		});
		const fresh = ((await response.json()) as { recovery_codes: string[] }).recovery_codes;
		expect(fresh).toHaveLength(8);
		expect((await countRows()).recovery_codes).toBe(8);
		expect((await recover(account.recoveryCodes[1] ?? "")).response.status).toBe(401);
		expect((await recover(fresh[0] ?? "")).response.status).toBe(200);
	});

	it("[SEC-17] 復旧コードの試行は IP あたり 10回/分を超えると 429。制限は IP 単位だけ", async () => {
		const account = await register();
		const ip = nextIp();
		const { limited, allowed } = await untilRateLimited(10, async (index) =>
			call(RECOVERY, {
				method: "POST",
				ip,
				headers: { "X-Forwarded-For": `198.51.100.${index}` },
				body: { recovery_code: "0000-0000-0000-0000-0000-0000-0000-0000" },
			}),
		);
		expect(allowed).toBeGreaterThanOrEqual(1);
		expect(limited.headers.get("Retry-After")).toBe("60");
		// 制限中は、正しいコードでも通らない（コードは消費されない）
		const blocked = await untilRateLimited(10, () =>
			call(RECOVERY, {
				method: "POST",
				ip,
				body: { recovery_code: "ffff-0000-0000-0000-0000-0000-0000-0000" },
			}),
		);
		expect(blocked.limited.status).toBe(429);
		// 他人が失敗を重ねても、本人（別の IP）の復旧は妨げられない
		expect((await recover(account.recoveryCodes[0] ?? "", { ip: nextIp() })).response.status).toBe(
			200,
		);
	});
});
