import type { Db } from "../db/client";
import { log } from "../lib/log";
import { addSeconds, toIso, utcDate } from "../lib/time";
import { deleteConsumedChallengesBefore } from "../repo/auth-writes";
import { deleteExpiredSessions } from "../repo/sessions";
import { deleteCountersBefore } from "../repo/usage-counters";

/**
 * Cron（1日1回）: 期限切れ行の削除（api.md 2.2 の補足）。
 * - セッション: 期限（expires_at または absolute_expires_at）を過ぎたもの
 * - 日次カウンタ: 今日（UTC）より前の窓のもの
 * - 使用済みチャレンジ: `expires_at < now - 1日` のものだけ（時計のずれへの余裕）
 */
export async function cleanupExpiredRows(db: Db, now: Date): Promise<void> {
	const sessions = await deleteExpiredSessions(db, toIso(now));
	const counters = await deleteCountersBefore(db, utcDate(now));
	const challenges = await deleteConsumedChallengesBefore(
		db,
		toIso(addSeconds(now, -24 * 60 * 60)),
	);
	log.info("cleanup_done", { sessions, counters, challenges });
}
