import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { users } from "../src/db/schema";
import { sha256Base64Url } from "../src/lib/hash";
import { randomToken } from "../src/lib/random";
import { addSeconds } from "../src/lib/time";
import { clearDatabase, countRows, db } from "./helpers/db";
import { createSession, createUser, sessionCookie } from "./helpers/fixtures";
import { PRIVATE_ROUTES } from "./helpers/routes";
import { call, errorCode } from "./helpers/worker";

beforeEach(clearDatabase);

const ME = "/api/v1/me";

async function errorCodeOrNone(response: Response): Promise<string | undefined> {
	if (response.status === 204 || response.ok) return undefined;
	return errorCode(response);
}
const protectedRoutes = PRIVATE_ROUTES.filter((route) => route.auth !== "none").map(
	(route) => [`${route.method} ${route.path}`, route] as const,
);
const fullOnlyRoutes = protectedRoutes.filter(([, route]) => route.auth === "session");
const recoveryRoutes = protectedRoutes.filter(([, route]) => route.auth === "session-or-recovery");

describe("セッションの検証（最小実装）", () => {
	it.each(protectedRoutes)("%s: Cookie が無ければ 401 unauthenticated", async (_name, route) => {
		const response = await call(route.path, { method: route.method, body: route.body });
		expect(response.status).toBe(401);
		expect(await errorCode(response)).toBe("unauthenticated");
	});

	it.each(protectedRoutes)("%s: 有効なセッションなら 401 にならない", async (_name, route) => {
		const user = await createUser();
		const { cookie } = await createSession(user.id);
		const response = await call(route.path, { method: route.method, body: route.body, cookie });
		// フロー Cookie が要るルートは 401 authentication_failed になる。セッションの検査は通っている
		expect(await errorCodeOrNone(response)).not.toBe("unauthenticated");
		expect(await errorCodeOrNone(response)).not.toBe("recovery_scope");
	});

	it("D1 にあるのはトークンのハッシュだけで、ハッシュそのものを Cookie に入れても通らない", async () => {
		const user = await createUser();
		const { token, row } = await createSession(user.id);
		expect(row.tokenHash).toBe(await sha256Base64Url(token));
		expect(row.tokenHash).not.toBe(token);
		const response = await call(ME, { cookie: sessionCookie(row.tokenHash) });
		expect(response.status).toBe(401);
	});

	it.each([
		["存在しないトークン", randomToken(32)],
		["短い", "abc"],
		["空", ""],
		["長すぎる", "a".repeat(500)],
		["記号入り", `${"a".repeat(42)}!`],
		["SQL 断片", "' OR 1=1 --"],
	])("トークンが%sなら 401", async (_label, token) => {
		const user = await createUser();
		await createSession(user.id);
		const response = await call(ME, { cookie: sessionCookie(token) });
		expect(response.status).toBe(401);
		expect(await errorCode(response)).toBe("unauthenticated");
	});

	it("__Host- 接頭辞の無い Cookie 名や別名の Cookie は読まない", async () => {
		const user = await createUser();
		const { token } = await createSession(user.id);
		for (const name of ["libx_session", "__Secure-libx_session", "session", "__Host-libx_flow"]) {
			const response = await call(ME, { cookie: `${name}=${token}` });
			expect(response.status, name).toBe(401);
		}
	});

	it("Authorization ヘッダや独自ヘッダではログイン扱いにならない", async () => {
		const user = await createUser();
		const { token } = await createSession(user.id);
		const response = await call(ME, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Session-Token": token,
				"X-Test-User": user.id,
				"X-User-Id": user.id,
			},
		});
		expect(response.status).toBe(401);
	});

	it("expires_at を過ぎたセッションは 401", async () => {
		const user = await createUser();
		const now = new Date();
		const expired = await createSession(user.id, {
			createdAt: addSeconds(now, -3600),
			expiresAt: addSeconds(now, -1),
			absoluteExpiresAt: addSeconds(now, 3600),
		});
		expect((await call(ME, { cookie: expired.cookie })).status).toBe(401);

		const valid = await createSession(user.id, { expiresAt: addSeconds(now, 60) });
		expect((await call(ME, { cookie: valid.cookie })).status).not.toBe(401);
	});

	it("absolute_expires_at を過ぎたセッションは、expires_at が先でも 401", async () => {
		const user = await createUser();
		const now = new Date();
		const { cookie } = await createSession(user.id, {
			createdAt: addSeconds(now, -91 * 24 * 3600),
			expiresAt: addSeconds(now, 3600),
			absoluteExpiresAt: addSeconds(now, -1),
		});
		expect((await call(ME, { cookie })).status).toBe(401);
	});

	it("ユーザー行が消えると、そのセッションは 401（CASCADE で行が消える）", async () => {
		const user = await createUser();
		const { cookie } = await createSession(user.id);
		expect((await call(ME, { cookie })).status).not.toBe(401);
		await db().delete(users).where(eq(users.id, user.id));
		expect((await countRows()).sessions).toBe(0);
		expect((await call(ME, { cookie })).status).toBe(401);
	});

	it("セッションの検証（GET）は D1 に書き込まない", async () => {
		const user = await createUser();
		const { cookie, row } = await createSession(user.id);
		const before = await countRows();
		await call(ME, { cookie });
		expect(await countRows()).toEqual(before);
		const after = await db().query.sessions.findFirst({ where: (s, { eq }) => eq(s.id, row.id) });
		expect(after).toEqual(row);
	});
});

describe("復旧セッション（scope=recovery）", () => {
	it("復旧セッションで呼べるルートは api.md 5.2 の5つだけ", () => {
		expect(recoveryRoutes.map(([name]) => name).sort()).toEqual([
			"GET /api/v1/me",
			"GET /api/v1/me/passkeys",
			"POST /api/v1/auth/logout",
			"POST /api/v1/me/passkeys/options",
			"POST /api/v1/me/passkeys/verify",
		]);
	});

	it.each(fullOnlyRoutes)("%s: 復旧セッションでは 403 recovery_scope", async (_name, route) => {
		const user = await createUser();
		const { cookie } = await createSession(user.id, { scope: "recovery" });
		const response = await call(route.path, { method: route.method, body: route.body, cookie });
		expect(response.status).toBe(403);
		expect(await errorCode(response)).toBe("recovery_scope");
	});

	it.each(recoveryRoutes)("%s: 復旧セッションでも呼べる", async (_name, route) => {
		const user = await createUser();
		const { cookie } = await createSession(user.id, { scope: "recovery" });
		const response = await call(route.path, { method: route.method, body: route.body, cookie });
		expect(await errorCodeOrNone(response)).not.toBe("unauthenticated");
		expect(await errorCodeOrNone(response)).not.toBe("recovery_scope");
	});

	it("期限（発行から15分）を過ぎた復旧セッションは、許可されたルートでも 401", async () => {
		const user = await createUser();
		const { cookie } = await createSession(user.id, {
			scope: "recovery",
			createdAt: addSeconds(new Date(), -15 * 60 - 1),
		});
		const response = await call(ME, { cookie });
		expect(response.status).toBe(401);
		expect(await errorCode(response)).toBe("unauthenticated");
	});
});
