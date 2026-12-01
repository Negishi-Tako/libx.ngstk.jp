import { createMiddleware } from "hono/factory";
import type { PublicEnv } from "../env";
import { clientRateLimitKey } from "../lib/client";
import { jsonError } from "../lib/http-error";
import type { SessionEnv } from "./session";

/**
 * 短期のレート制限（api.md 7章の層2。Rate Limiting binding）。
 * 上限と期間は wrangler.jsonc の `ratelimits`。期間はすべて60秒。拠点ごとの近似で、厳密ではない
 * （件数の上限は D1 のカウンタで厳密に数える）。
 */
export type RateLimitName =
	| "RL_REGISTER"
	| "RL_LOGIN"
	| "RL_RECOVERY"
	| "RL_USERNAME"
	| "RL_BOOKS"
	| "RL_WRITE"
	| "RL_PUBLIC";

const PERIOD_SECONDS = 60;

function tooManyRequests(c: Parameters<typeof jsonError>[0]) {
	const response = jsonError(c, "rate_limited");
	response.headers.set("Retry-After", String(PERIOD_SECONDS));
	return response;
}

/** IP 単位。キーは `CF-Connecting-IP`（IPv6 は /64 に丸める。lib/client.ts）。 */
export function rateLimitByIp(name: RateLimitName) {
	return createMiddleware<PublicEnv>(async (c, next) => {
		const { success } = await c.env[name].limit({ key: `ip:${clientRateLimitKey(c)}` });
		if (!success) return tooManyRequests(c);
		await next();
	});
}

/** ユーザー単位。`requireSession` の後ろに置く。 */
export function rateLimitByUser(name: RateLimitName) {
	return createMiddleware<SessionEnv>(async (c, next) => {
		const { success } = await c.env[name].limit({ key: `user:${c.var.session.userId}` });
		if (!success) return tooManyRequests(c);
		await next();
	});
}
