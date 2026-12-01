import { and, desc, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { sessions } from "../db/schema";

export type SessionRow = typeof sessions.$inferSelect;
export type SessionInsert = typeof sessions.$inferInsert;

/**
 * トークンのハッシュで有効なセッションを引く。期限（スライド分と絶対期限の両方）を過ぎたものは返さない。
 * ユーザー行が消えていればセッション行も CASCADE で消えているので、ユーザーの存在は別に確かめない。
 */
export async function findActiveSession(
	db: Db,
	tokenHash: string,
	nowIso: string,
): Promise<SessionRow | null> {
	const rows = await db
		.select()
		.from(sessions)
		.where(
			and(
				eq(sessions.tokenHash, tokenHash),
				gt(sessions.expiresAt, nowIso),
				gt(sessions.absoluteExpiresAt, nowIso),
			),
		)
		.limit(1);
	return rows[0] ?? null;
}

/** スライド（通常セッションのみ。呼び出し側が scope を確かめる）。 */
export async function touchSession(
	db: Db,
	tokenHash: string,
	lastSeenAt: string,
	expiresAt: string,
): Promise<void> {
	await db
		.update(sessions)
		.set({ lastSeenAt, expiresAt })
		.where(and(eq(sessions.tokenHash, tokenHash), eq(sessions.scope, "full")));
}

export function insertSessionStatement(db: Db, values: SessionInsert) {
	return db.insert(sessions).values(values);
}

/**
 * セッション数の上限（api.md 2.3）。新しいセッションを足す batch の中で、その前に実行する。
 * そのユーザーの新しい順に `keep` 件を残して消す（1件足して最大 keep + 1）。
 */
export function trimSessionsStatement(db: Db, userId: string, keep: number) {
	return db.delete(sessions).where(
		sql`${sessions.userId} = ${userId} AND ${sessions.tokenHash} NOT IN (
			SELECT token_hash FROM sessions WHERE user_id = ${userId}
			ORDER BY created_at DESC, token_hash DESC LIMIT ${keep}
		)`,
	);
}

export async function listActiveSessions(
	db: Db,
	userId: string,
	nowIso: string,
): Promise<SessionRow[]> {
	return db
		.select()
		.from(sessions)
		.where(
			and(
				eq(sessions.userId, userId),
				gt(sessions.expiresAt, nowIso),
				gt(sessions.absoluteExpiresAt, nowIso),
			),
		)
		.orderBy(desc(sessions.lastSeenAt), desc(sessions.id));
}

export async function deleteSessionByTokenHash(db: Db, tokenHash: string): Promise<void> {
	await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

/** 個別失効。自分のセッションだけ（他人の ID は 0 行）。 */
export async function deleteSessionById(db: Db, userId: string, id: string): Promise<number> {
	const result = await db
		.delete(sessions)
		.where(and(eq(sessions.id, id), eq(sessions.userId, userId)));
	return result.meta.changes;
}

/** 現在のセッション以外をすべて失効。 */
export async function deleteOtherSessions(
	db: Db,
	userId: string,
	currentTokenHash: string,
): Promise<number> {
	const result = await db
		.delete(sessions)
		.where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, currentTokenHash)));
	return result.meta.changes;
}

/** Cron: 期限切れのセッションを消す。 */
export async function deleteExpiredSessions(db: Db, nowIso: string): Promise<number> {
	const result = await db
		.delete(sessions)
		.where(or(lt(sessions.expiresAt, nowIso), lt(sessions.absoluteExpiresAt, nowIso)));
	return result.meta.changes;
}
