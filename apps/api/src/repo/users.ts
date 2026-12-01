import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { readings, retiredUsernames, users } from "../db/schema";

export type UserRow = typeof users.$inferSelect;

export async function findUserById(db: Db, id: string): Promise<UserRow | null> {
	const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
	return rows[0] ?? null;
}

/** 使用中または削除済み（墓標）のユーザーネームか。読み取りのみ。 */
export async function isUsernameUnavailable(db: Db, username: string): Promise<boolean> {
	const [inUse, retired] = await db.batch([
		db.select({ one: sql<number>`1` }).from(users).where(eq(users.username, username)).limit(1),
		db
			.select({ one: sql<number>`1` })
			.from(retiredUsernames)
			.where(eq(retiredUsernames.username, username))
			.limit(1),
	]);
	return inUse.length > 0 || retired.length > 0;
}

export async function updateUserProfile(
	db: Db,
	id: string,
	changes: { displayName?: string; profileVisibility?: "public" | "private" },
	nowIso: string,
): Promise<void> {
	await db
		.update(users)
		.set({ ...changes, updatedAt: nowIso })
		.where(eq(users.id, id));
}

/** 本人用の件数（非公開を含む）。走査は本人の記録（最大3,000行）に限られる。 */
export async function countOwnReadings(
	db: Db,
	userId: string,
): Promise<{ reading: number; finished: number }> {
	const rows = await db
		.select({ status: readings.status, n: sql<number>`count(*)` })
		.from(readings)
		.where(eq(readings.userId, userId))
		.groupBy(readings.status);
	const counts = { reading: 0, finished: 0 };
	for (const row of rows) counts[row.status] = row.n;
	return counts;
}
