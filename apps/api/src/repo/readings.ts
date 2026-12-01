import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { books, readings, users } from "../db/schema";
import type { BookRow } from "./books";
import { collectErrorMessages } from "./errors";

export type ReadingRow = typeof readings.$inferSelect;
export interface ReadingWithBook {
	reading: ReadingRow;
	book: BookRow;
}

/**
 * 件数の再計算（api.md 2.3）。差分加算ではなく毎回数え直すので、競合や失敗があってもずれない。
 * 記録の作成・更新・削除と**同じ batch** に入れる。走査は本人の記録（最大3,000行）に限られる。
 */
export function recountStatement(db: Db, userId: string) {
	return db
		.update(users)
		.set({
			publicReadingCount: sql`(SELECT count(*) FROM readings WHERE user_id = ${userId} AND visibility = 'public' AND status = 'reading')`,
			publicFinishedCount: sql`(SELECT count(*) FROM readings WHERE user_id = ${userId} AND visibility = 'public' AND status = 'finished')`,
			readingsTotal: sql`(SELECT count(*) FROM readings WHERE user_id = ${userId})`,
		})
		.where(eq(users.id, userId));
}

function isAlreadyReading(error: unknown): boolean {
	return collectErrorMessages(error).includes(
		"UNIQUE constraint failed: readings.user_id, readings.book_id",
	);
}

export interface NewReading {
	id: string;
	userId: string;
	bookId: string;
	status: "reading" | "finished";
	visibility: "public" | "private";
	startedOn: string | null;
	finishedOn: string | null;
	sortKey: string;
	nowIso: string;
}

/**
 * 記録の作成（api.md 2.3、4.2 V9）。1つの batch:
 *   (1) 条件つき INSERT: 本が「共有カタログの本（created_by IS NULL）か、自分の手入力本」で、
 *       かつ本人の記録が上限未満のときだけ1行入る
 *   (2) 件数の再計算
 */
export async function insertReading(
	db: Db,
	values: NewReading,
	limit: number,
): Promise<"created" | "not_inserted" | "already_reading"> {
	// 列は readings の定義順（db/schema.ts）
	const insert = db.insert(readings).select(sql`
		SELECT
			${values.id},          -- id
			${values.userId},      -- user_id
			${books.id},           -- book_id
			${values.status},      -- status
			${values.visibility},  -- visibility
			${values.startedOn},   -- started_on
			${values.finishedOn},  -- finished_on
			${values.sortKey},     -- sort_key
			${values.nowIso},      -- created_at
			${values.nowIso}       -- updated_at
		FROM ${books}
		WHERE ${books.id} = ${values.bookId}
		  AND (${books.createdBy} IS NULL OR ${books.createdBy} = ${values.userId})
		  AND (SELECT ${users.readingsTotal} FROM ${users} WHERE ${users.id} = ${values.userId}) < ${limit}
	`);
	try {
		const results = await db.batch([insert, recountStatement(db, values.userId)]);
		return results[0].meta.changes === 1 ? "created" : "not_inserted";
	} catch (error) {
		if (isAlreadyReading(error)) return "already_reading";
		throw error;
	}
}

/** 記録に指定できる本か（共有カタログの本か、自分の手入力本）。他人の手入力本は「無い」扱い。 */
export async function isBookUsableBy(db: Db, bookId: string, userId: string): Promise<boolean> {
	const rows = await db
		.select({ one: sql<number>`1` })
		.from(books)
		.where(
			sql`${books.id} = ${bookId} AND (${books.createdBy} IS NULL OR ${books.createdBy} = ${userId})`,
		)
		.limit(1);
	return rows.length > 0;
}

/** 自分の記録を1件（他人の ID は null）。 */
export async function findOwnReading(
	db: Db,
	userId: string,
	id: string,
): Promise<ReadingWithBook | null> {
	const rows = await db
		.select({ reading: readings, book: books })
		.from(readings)
		.innerJoin(books, eq(books.id, readings.bookId))
		.where(and(eq(readings.id, id), eq(readings.userId, userId)))
		.limit(1);
	return rows[0] ?? null;
}

/** 自分の記録の一覧（非公開含む）。`sort_key` の新しい順。`limit + 1` 件まで返す（続きの有無の判定用）。 */
export async function listOwnReadings(
	db: Db,
	userId: string,
	options: {
		status?: "reading" | "finished";
		cursor?: { sortKey: string; id: string };
		limit: number;
	},
): Promise<ReadingWithBook[]> {
	const conditions = [eq(readings.userId, userId)];
	if (options.status) conditions.push(eq(readings.status, options.status));
	if (options.cursor) {
		conditions.push(
			sql`(${readings.sortKey}, ${readings.id}) < (${options.cursor.sortKey}, ${options.cursor.id})`,
		);
	}
	return db
		.select({ reading: readings, book: books })
		.from(readings)
		.innerJoin(books, eq(books.id, readings.bookId))
		.where(and(...conditions))
		.orderBy(desc(readings.sortKey), desc(readings.id))
		.limit(options.limit + 1);
}

export interface ReadingChanges {
	status: "reading" | "finished";
	visibility: "public" | "private";
	startedOn: string | null;
	finishedOn: string | null;
	sortKey: string;
	nowIso: string;
}

/** 記録の更新 + 件数の再計算（1つの batch）。`WHERE id = ? AND user_id = ?` を必ず付ける。 */
export async function updateOwnReading(
	db: Db,
	userId: string,
	id: string,
	changes: ReadingChanges,
): Promise<"updated" | "not_found" | "already_reading"> {
	try {
		const results = await db.batch([
			db
				.update(readings)
				.set({
					status: changes.status,
					visibility: changes.visibility,
					startedOn: changes.startedOn,
					finishedOn: changes.finishedOn,
					sortKey: changes.sortKey,
					updatedAt: changes.nowIso,
				})
				.where(and(eq(readings.id, id), eq(readings.userId, userId))),
			recountStatement(db, userId),
		]);
		return results[0].meta.changes === 1 ? "updated" : "not_found";
	} catch (error) {
		if (isAlreadyReading(error)) return "already_reading";
		throw error;
	}
}

/** 記録の削除 + 件数の再計算（1つの batch）。 */
export async function deleteOwnReading(db: Db, userId: string, id: string): Promise<boolean> {
	const results = await db.batch([
		db.delete(readings).where(and(eq(readings.id, id), eq(readings.userId, userId))),
		recountStatement(db, userId),
	]);
	return results[0].meta.changes === 1;
}
