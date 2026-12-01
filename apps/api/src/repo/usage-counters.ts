import { and, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { usageCounters } from "../db/schema";

/** 日次カウンタの種類（usage_counters.metric）。 */
export type UsageMetric = "signup" | "reading_write" | "book_search";

/** 加算して現在の値を返す文（batch に入れられる）。 */
export function incrementCounterStatement(
	db: Db,
	subject: string,
	metric: UsageMetric,
	windowStart: string,
) {
	return db
		.insert(usageCounters)
		.values({ subject, metric, windowStart, count: 1 })
		.onConflictDoUpdate({
			target: [usageCounters.subject, usageCounters.metric, usageCounters.windowStart],
			set: { count: sql`${usageCounters.count} + 1` },
		})
		.returning({ count: usageCounters.count });
}

/** 加算して現在の値を返す（api.md 2.3「日次カウンタ」）。上限の判定は呼び出し側。 */
export async function incrementCounter(
	db: Db,
	subject: string,
	metric: UsageMetric,
	windowStart: string,
): Promise<number> {
	const rows = await incrementCounterStatement(db, subject, metric, windowStart);
	return rows[0]?.count ?? 0;
}

export async function readCounter(
	db: Db,
	subject: string,
	metric: UsageMetric,
	windowStart: string,
): Promise<number> {
	const rows = await db
		.select({ count: usageCounters.count })
		.from(usageCounters)
		.where(
			and(
				eq(usageCounters.subject, subject),
				eq(usageCounters.metric, metric),
				eq(usageCounters.windowStart, windowStart),
			),
		)
		.limit(1);
	return rows[0]?.count ?? 0;
}

/** Cron: 過ぎた日の行を消す。 */
export async function deleteCountersBefore(db: Db, windowStart: string): Promise<number> {
	const result = await db.delete(usageCounters).where(lt(usageCounters.windowStart, windowStart));
	return result.meta.changes;
}
