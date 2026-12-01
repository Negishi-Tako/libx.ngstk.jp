import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { books, readings, users } from "../db/schema";

/**
 * 公開系が使うデータアクセス。**この2関数だけ**（api.md 4.2 V2）。
 *
 * 可視性の条件は SQL の WHERE 句に直接書く（取得後に JS でフィルタしない）:
 *   プロフィールが見える ⇔ users.profile_visibility = 'public'
 *   記録が見える         ⇔ users.profile_visibility = 'public' AND readings.visibility = 'public'
 *
 * 件数は非正規化した列（公開記録だけを数えたもの）を使い、COUNT を実行しない。
 * 一覧は `(user_id, visibility, status, sort_key, id)` のインデックスの順に `limit` 件だけ読む。
 */
export interface PublicProfile {
	username: string;
	displayName: string;
	readingCount: number;
	finishedCount: number;
}

/** 公開プロフィール。非公開・不存在はどちらも null（呼び出し側は区別できない）。 */
export async function getPublicProfile(
	d1: D1Database,
	username: string,
): Promise<PublicProfile | null> {
	const rows = await getDb(d1)
		.select({
			username: users.username,
			displayName: users.displayName,
			readingCount: users.publicReadingCount,
			finishedCount: users.publicFinishedCount,
		})
		.from(users)
		.where(and(eq(users.username, username), eq(users.profileVisibility, "public")))
		.limit(1);
	return rows[0] ?? null;
}

export interface PublicReadingRow {
	title: string;
	authors: string[];
	publisher: string;
	isbn13: string | null;
	coverUrl: string;
	status: "reading" | "finished";
	startedOn: string | null;
	finishedOn: string | null;
	/** カーソル用（応答には出さない） */
	sortKey: string;
}

/**
 * 公開記録の一覧（`sort_key` の新しい順）。`limit + 1` 件まで返す（続きの有無の判定用）。
 * プロフィールが非公開・不存在なら空。
 */
export async function listPublicReadings(
	d1: D1Database,
	username: string,
	options: {
		status: "reading" | "finished";
		/** 続きの位置: `sortKey` 以前の記録のうち、`sortKey` と同じ日付のものを `skip` 件読み飛ばす */
		cursor?: { sortKey: string; skip: number };
		limit: number;
	},
): Promise<PublicReadingRow[]> {
	const conditions = [
		eq(users.username, username),
		eq(users.profileVisibility, "public"),
		eq(readings.visibility, "public"),
		eq(readings.status, options.status),
	];
	if (options.cursor) {
		// 内部 ID をカーソルに入れない（api.md 4.2 V4）。日付と、その日付で返し済みの件数で位置を表す
		conditions.push(sql`${readings.sortKey} <= ${options.cursor.sortKey}`);
	}
	return getDb(d1)
		.select({
			title: books.title,
			authors: books.authors,
			publisher: books.publisher,
			isbn13: books.isbn13,
			coverUrl: books.coverUrl,
			status: readings.status,
			startedOn: readings.startedOn,
			finishedOn: readings.finishedOn,
			sortKey: readings.sortKey,
		})
		.from(users)
		.innerJoin(readings, eq(readings.userId, users.id))
		.innerJoin(books, eq(books.id, readings.bookId))
		.where(and(...conditions))
		.orderBy(desc(readings.sortKey), desc(readings.id))
		.limit(options.limit + 1)
		.offset(options.cursor?.skip ?? 0);
}
