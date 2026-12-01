import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { passkeys, recoveryCodes, users } from "../db/schema";

export type PasskeyRow = typeof passkeys.$inferSelect;

export async function listPasskeys(db: Db, userId: string): Promise<PasskeyRow[]> {
	return db
		.select()
		.from(passkeys)
		.where(eq(passkeys.userId, userId))
		.orderBy(asc(passkeys.createdAt), asc(passkeys.id));
}

export async function countPasskeys(db: Db, userId: string): Promise<number> {
	const rows = await db
		.select({ n: sql<number>`count(*)` })
		.from(passkeys)
		.where(eq(passkeys.userId, userId));
	return rows[0]?.n ?? 0;
}

/** ログイン用: credential ID からパスキーと所有者を引く。 */
export async function findPasskeyWithOwner(db: Db, credentialId: string) {
	const rows = await db
		.select({ passkey: passkeys, user: users })
		.from(passkeys)
		.innerJoin(users, eq(users.id, passkeys.userId))
		.where(eq(passkeys.credentialId, credentialId))
		.limit(1);
	return rows[0] ?? null;
}

/** 再認証用: 現在のユーザーのパスキーだけを引く（他人の credential は見つからない扱い）。 */
export async function findOwnPasskeyByCredentialId(
	db: Db,
	userId: string,
	credentialId: string,
): Promise<PasskeyRow | null> {
	const rows = await db
		.select()
		.from(passkeys)
		.where(and(eq(passkeys.credentialId, credentialId), eq(passkeys.userId, userId)))
		.limit(1);
	return rows[0] ?? null;
}

export async function findOwnPasskey(
	db: Db,
	userId: string,
	id: string,
): Promise<PasskeyRow | null> {
	const rows = await db
		.select()
		.from(passkeys)
		.where(and(eq(passkeys.id, id), eq(passkeys.userId, userId)))
		.limit(1);
	return rows[0] ?? null;
}

export async function renamePasskey(
	db: Db,
	userId: string,
	id: string,
	label: string,
): Promise<PasskeyRow | null> {
	const rows = await db
		.update(passkeys)
		.set({ label })
		.where(and(eq(passkeys.id, id), eq(passkeys.userId, userId)))
		.returning();
	return rows[0] ?? null;
}

/**
 * パスキーの削除。**最後の1つは消さない**（条件つきの単文。同時に2つ消そうとしても1つは残る）。
 * 戻り値は消した行数（0 なら「最後の1つ」か「自分のものではない」）。
 */
export async function deletePasskeyUnlessLast(db: Db, userId: string, id: string): Promise<number> {
	const result = await db.delete(passkeys).where(
		sql`${passkeys.id} = ${id} AND ${passkeys.userId} = ${userId}
			AND (SELECT count(*) FROM passkeys WHERE user_id = ${userId}) > 1`,
	);
	return result.meta.changes;
}

export function updatePasskeyUsageStatement(db: Db, id: string, counter: number, nowIso: string) {
	// 同じ credential のログインが並行しても、カウンタが小さい値に戻らないようにする
	return db
		.update(passkeys)
		.set({ counter: sql`max(${passkeys.counter}, ${counter})`, lastUsedAt: nowIso })
		.where(eq(passkeys.id, id));
}

export async function countUnusedRecoveryCodes(db: Db, userId: string): Promise<number> {
	const rows = await db
		.select({ n: sql<number>`count(*)` })
		.from(recoveryCodes)
		.where(sql`${recoveryCodes.userId} = ${userId} AND ${recoveryCodes.usedAt} IS NULL`);
	return rows[0]?.n ?? 0;
}

/** 復旧コードの再発行: 既存をすべて消して新しい8個を入れる（1つの batch）。 */
export async function replaceRecoveryCodes(
	db: Db,
	userId: string,
	codeHashes: string[],
	nowIso: string,
): Promise<void> {
	await db.batch([
		db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId)),
		db
			.insert(recoveryCodes)
			.values(codeHashes.map((codeHash) => ({ codeHash, userId, createdAt: nowIso }))),
	]);
}
