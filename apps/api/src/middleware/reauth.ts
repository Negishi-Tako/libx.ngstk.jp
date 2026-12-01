import { LIMITS } from "@libx/shared";
import { createMiddleware } from "hono/factory";
import { jsonError } from "../lib/http-error";
import { addSeconds, now, toIso } from "../lib/time";
import type { SessionEnv } from "./session";

/**
 * 「要(再)」のルート用（architecture.md 7.3）。`requireSession()` の後ろに置く。
 * 現在のセッションの `authenticated_at` が10分以内でなければ `403 reauth_required`。
 */
export const requireRecentAuth = createMiddleware<SessionEnv>(async (c, next) => {
	const threshold = toIso(addSeconds(now(), -LIMITS.reauthWindowSeconds));
	if (c.var.session.authenticatedAt < threshold) {
		return jsonError(c, "reauth_required");
	}
	await next();
});

/**
 * パスキーの追加用（api.md 5.2）。`requireSession({ allowRecovery: true })` の後ろに置く。
 *
 * - 通常セッション: 「要(再)」。ログインしたままのブラウザを使える第三者が、再認証なしに自分の
 *   パスキーを追加して持続的に乗っ取ることを防ぐ
 * - 復旧セッション: そのまま通す。パスキーを失った人の復旧の経路で、再認証の手段（パスキー）が無い。
 *   復旧セッションは発行から15分で必ず切れる
 */
export const requireRecentAuthUnlessRecovery = createMiddleware<SessionEnv>(async (c, next) => {
	if (c.var.session.scope === "recovery") {
		await next();
		return;
	}
	const threshold = toIso(addSeconds(now(), -LIMITS.reauthWindowSeconds));
	if (c.var.session.authenticatedAt < threshold) {
		return jsonError(c, "reauth_required");
	}
	await next();
});
