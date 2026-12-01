import { COOKIE_NAMES, LIMITS } from "@libx/shared";
import type { Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { sha256Base64Url } from "../lib/hash";
import { randomToken, uuidv7 } from "../lib/random";
import { addSeconds, toIso } from "../lib/time";
import {
	RECOVERY_SESSION_SECONDS,
	SESSION_ABSOLUTE_SECONDS,
	SESSION_IDLE_SECONDS,
} from "../middleware/session";

/**
 * セッションの発行（architecture.md 7.3）。
 * トークンは乱数256ビット。D1 には SHA-256 だけを入れ、生の値は Cookie にだけ入れる。
 * 登録・ログイン・復旧コードでのログイン・昇格のたびに新しいトークンを作る。
 */
export interface NewSession {
	/** Cookie に入れる生のトークン */
	token: string;
	scope: "full" | "recovery";
	values: {
		tokenHash: string;
		id: string;
		authenticatedAt: string;
		userAgentSummary: string;
		createdAt: string;
		lastSeenAt: string;
		expiresAt: string;
		absoluteExpiresAt: string;
	};
}

export async function newSession(
	scope: "full" | "recovery",
	userAgentSummary: string,
	now: Date,
): Promise<NewSession> {
	const token = randomToken(32);
	const nowIso = toIso(now);
	// 復旧セッションは発行から15分固定（expires_at と absolute_expires_at が同じ。スライドしない）
	const expiresAt = toIso(
		addSeconds(now, scope === "recovery" ? RECOVERY_SESSION_SECONDS : SESSION_IDLE_SECONDS),
	);
	const absoluteExpiresAt =
		scope === "recovery" ? expiresAt : toIso(addSeconds(now, SESSION_ABSOLUTE_SECONDS));
	return {
		token,
		scope,
		values: {
			tokenHash: await sha256Base64Url(token),
			id: uuidv7(now.getTime()),
			authenticatedAt: nowIso,
			userAgentSummary,
			createdAt: nowIso,
			lastSeenAt: nowIso,
			expiresAt,
			absoluteExpiresAt,
		},
	};
}

/** `__Host-libx_session; HttpOnly; Secure; SameSite=Lax; Path=/`（Domain なし）。 */
export function setSessionCookie(c: Context, session: NewSession): void {
	setCookie(c, COOKIE_NAMES.session, session.token, {
		httpOnly: true,
		secure: true,
		sameSite: "Lax",
		path: "/",
		maxAge: session.scope === "recovery" ? RECOVERY_SESSION_SECONDS : SESSION_ABSOLUTE_SECONDS,
	});
}

export function clearSessionCookie(c: Context): void {
	deleteCookie(c, COOKIE_NAMES.session, {
		path: "/",
		secure: true,
		httpOnly: true,
		sameSite: "Lax",
	});
}

/** 新しいセッションを足す前に残す既存セッションの数。 */
export const KEEP_SESSIONS = LIMITS.sessionsPerUser - 1;
