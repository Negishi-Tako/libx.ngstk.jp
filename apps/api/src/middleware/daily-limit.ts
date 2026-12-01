import { createMiddleware } from "hono/factory";
import { getDb } from "../db/client";
import { jsonError } from "../lib/http-error";
import { now, utcDate } from "../lib/time";
import type { UsageMetric } from "../repo/usage-counters";
import { incrementCounter } from "../repo/usage-counters";
import type { SessionEnv } from "./session";

/**
 * ユーザー別の日次の上限（api.md 7章の層3。D1 の usage_counters で厳密に数える）。
 * `requireSession` の後ろに置く。数えるのは認証済みの操作だけ（匿名リクエストでは書かない）。
 * 入力の検証より前に置くと不正な入力でも数えてしまうので、validate の後ろに置く。
 */
export function dailyLimit(metric: UsageMetric, limit: number) {
	return createMiddleware<SessionEnv>(async (c, next) => {
		const current = now();
		const count = await incrementCounter(
			getDb(c.env.DB),
			`user:${c.var.session.userId}`,
			metric,
			utcDate(current),
		);
		if (count > limit) {
			const nextDay = Date.UTC(
				current.getUTCFullYear(),
				current.getUTCMonth(),
				current.getUTCDate() + 1,
			);
			const response = jsonError(c, "rate_limited");
			response.headers.set(
				"Retry-After",
				String(Math.max(1, Math.ceil((nextDay - current.getTime()) / 1000))),
			);
			return response;
		}
		await next();
	});
}
