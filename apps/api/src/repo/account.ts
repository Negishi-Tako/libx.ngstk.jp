import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { books, passkeys, readings, retiredUsernames, usageCounters, users } from "../db/schema";

/**
 * アカウント削除（architecture.md 7.5、api.md 2.3）。1つの batch、順序固定:
 *   記録の削除 → 手入力本の削除 → ユーザー行の削除（パスキー・セッション・復旧コードは CASCADE）
 *   → カウンタの削除 → 墓標への INSERT
 * 墓標に入れるのはユーザーネーム文字列だけ。
 */
export async function deleteUserData(
	db: Db,
	user: { id: string; username: string },
): Promise<void> {
	await db.batch([
		db.delete(readings).where(eq(readings.userId, user.id)),
		db.delete(books).where(eq(books.createdBy, user.id)),
		db.delete(users).where(eq(users.id, user.id)),
		db.delete(usageCounters).where(eq(usageCounters.subject, `user:${user.id}`)),
		db.insert(retiredUsernames).values({ username: user.username }).onConflictDoNothing(),
	]);
}

/**
 * エクスポート用の読み出し。すべて `user_id = 本人` で絞る。
 *
 * 結合した SELECT は `db.batch()` に入れない: batch の結果は列名をキーにした行で返るため、
 * 2つの表に同じ名前の列（id、created_at など）があると値がずれる（drizzle-orm 0.45.4。
 * docs/design/verified-facts.md）。読み取りだけなので、個別に実行する。
 */
export async function loadExportData(db: Db, userId: string) {
	const [userRows, passkeyRows, readingRows, manualBookRows] = await Promise.all([
		db.select().from(users).where(eq(users.id, userId)).limit(1),
		db
			.select({
				label: passkeys.label,
				createdAt: passkeys.createdAt,
				lastUsedAt: passkeys.lastUsedAt,
			})
			.from(passkeys)
			.where(eq(passkeys.userId, userId))
			.orderBy(asc(passkeys.createdAt), asc(passkeys.id)),
		db
			.select({ reading: readings, book: books })
			.from(readings)
			.innerJoin(books, eq(books.id, readings.bookId))
			.where(eq(readings.userId, userId))
			.orderBy(asc(readings.createdAt), asc(readings.id)),
		db
			.select({ title: books.title, authors: books.authors, createdAt: books.createdAt })
			.from(books)
			.where(eq(books.createdBy, userId))
			.orderBy(asc(books.createdAt), asc(books.id)),
	]);
	return {
		user: userRows[0] ?? null,
		passkeys: passkeyRows,
		readings: readingRows,
		manualBooks: manualBookRows,
	};
}
