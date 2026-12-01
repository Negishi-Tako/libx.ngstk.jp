import { COOKIE_NAMES } from "@libx/shared";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Db } from "../db/client";
import { getDb } from "../db/client";
import type { AppEnv } from "../env";
import { sha256Base64Url } from "../lib/hash";
import { jsonError } from "../lib/http-error";
import { addSeconds, now, nowIso, toIso } from "../lib/time";
import type { SessionRow } from "../repo/sessions";
import { findActiveSession, touchSession } from "../repo/sessions";

/** 現在のセッション。`requireSession` を通ったルートでだけ `c.var.session` として読める。 */
export type SessionContext = SessionRow;

export type SessionEnv = {
	Bindings: AppEnv["Bindings"];
	Variables: AppEnv["Variables"] & { session: SessionContext };
};

/** セッショントークンは乱数32バイトの base64url（43文字）。形が違えば DB を引かずに拒否する。 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface RequireSessionOptions {
	/**
	 * 復旧セッション（scope=recovery）でも呼べるルートにだけ true を付ける（許可リスト方式）。
	 * 対象は api.md 5.2 の5つ: GET /me、GET /me/passkeys、POST /me/passkeys/options、
	 * POST /me/passkeys/verify、POST /auth/logout。
	 */
	allowRecovery?: boolean;
}

/** 通常セッション: 最終利用から30日（スライド）。発行から最長90日（absolute_expires_at） */
export const SESSION_IDLE_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_ABSOLUTE_SECONDS = 90 * 24 * 60 * 60;
/** 復旧セッション: 発行から15分固定。スライドしない */
export const RECOVERY_SESSION_SECONDS = 15 * 60;
/** last_seen_at と expires_at の更新は1時間に1回まで（D1 の書き込みを抑える） */
const TOUCH_INTERVAL_SECONDS = 60 * 60;

/**
 * 通常セッションのスライド。前回の更新から1時間以上たっていれば、`last_seen_at` を今にし、
 * `expires_at` を「今 + 30日」（ただし absolute_expires_at まで）に延ばす。
 * **復旧セッション（scope=recovery）は対象外**（発行から15分で必ず切れる）。
 */
async function slide(db: Db, session: SessionRow): Promise<SessionRow> {
	if (session.scope !== "full") return session;
	const current = now();
	if (session.lastSeenAt > toIso(addSeconds(current, -TOUCH_INTERVAL_SECONDS))) return session;
	const slid = toIso(addSeconds(current, SESSION_IDLE_SECONDS));
	// ISO 文字列（固定長）の小さいほう。absolute_expires_at を超えない
	let expiresAt = slid;
	if (session.absoluteExpiresAt < slid) expiresAt = session.absoluteExpiresAt;
	const lastSeenAt = toIso(current);
	await touchSession(db, session.tokenHash, lastSeenAt, expiresAt);
	return { ...session, lastSeenAt, expiresAt };
}

/**
 * セッションの検証。
 * Cookie のトークンの SHA-256 で `sessions` を引き、期限（expires_at、absolute_expires_at）と scope を見る。
 * テスト用にログイン状態を作る分岐は入れない。テストは D1 にセッション行を直接 INSERT する。
 */
export function requireSession(options: RequireSessionOptions = {}) {
	return createMiddleware<SessionEnv>(async (c, next) => {
		const token = getCookie(c, COOKIE_NAMES.session);
		if (token === undefined || !TOKEN_PATTERN.test(token)) {
			return jsonError(c, "unauthenticated");
		}
		const tokenHash = await sha256Base64Url(token);
		const session = await findActiveSession(getDb(c.env.DB), tokenHash, nowIso());
		if (session === null) {
			return jsonError(c, "unauthenticated");
		}
		if (session.scope === "recovery") {
			if (options.allowRecovery !== true) return jsonError(c, "recovery_scope");
		} else if (session.scope !== "full") {
			return jsonError(c, "unauthenticated");
		}
		c.set("session", await slide(getDb(c.env.DB), session));
		await next();
	});
}
