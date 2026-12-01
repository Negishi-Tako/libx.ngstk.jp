import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { books } from "../db/schema";

export type BookRow = typeof books.$inferSelect;

export async function findBookByIsbn(db: Db, isbn13: string): Promise<BookRow | null> {
	const rows = await db.select().from(books).where(eq(books.isbn13, isbn13)).limit(1);
	return rows[0] ?? null;
}

export interface CatalogBookValues {
	id: string;
	isbn13: string;
	title: string;
	authors: string[];
	publisher: string;
	publishedOn: string;
	coverUrl: string;
	source: "openbd" | "ndl";
	nowIso: string;
}

/**
 * 共有カタログの本を保存する。同じ ISBN が既にあれば書誌を更新する（30日ごとの再取得）。
 * 同時に取得しても ISBN の一意制約で1行になる。行の ID は最初のものを保つ。
 */
export async function upsertCatalogBook(
	db: Db,
	values: CatalogBookValues,
): Promise<BookRow | null> {
	const rows = await db
		.insert(books)
		.values({
			id: values.id,
			isbn13: values.isbn13,
			title: values.title,
			authors: values.authors,
			publisher: values.publisher,
			publishedOn: values.publishedOn,
			coverUrl: values.coverUrl,
			source: values.source,
			fetchedAt: values.nowIso,
			createdAt: values.nowIso,
		})
		.onConflictDoUpdate({
			target: books.isbn13,
			set: {
				title: values.title,
				authors: values.authors,
				publisher: values.publisher,
				publishedOn: values.publishedOn,
				coverUrl: values.coverUrl,
				source: values.source,
				fetchedAt: values.nowIso,
			},
		})
		.returning();
	return rows[0] ?? null;
}

/** 再取得に失敗した・収録が無くなった場合に、次の再取得を30日後に送る。 */
export async function markBookFetched(db: Db, id: string, nowIso: string): Promise<void> {
	await db.update(books).set({ fetchedAt: nowIso }).where(eq(books.id, id));
}

/**
 * 手入力本の作成（api.md 2.3）。1ユーザー最大 `limit` 件を、条件つきの INSERT で数える
 * （`books_created_by` の部分インデックスで数える。同時に作っても上限を超えない）。
 * 戻り値は作成できたかどうか（false なら上限）。
 */
export async function insertManualBook(
	db: Db,
	values: { id: string; title: string; authors: string[]; createdBy: string; nowIso: string },
	limit: number,
): Promise<boolean> {
	// 列は books の定義順（db/schema.ts）。authors は JSON 文字列で渡す
	const result = await db.insert(books).select(sql`
		SELECT
			${values.id},                       -- id
			NULL,                               -- isbn13
			${values.title},                    -- title
			${JSON.stringify(values.authors)},  -- authors
			'',                                 -- publisher
			'',                                 -- published_on
			'',                                 -- cover_url
			'manual',                           -- source
			${values.createdBy},                -- created_by
			NULL,                               -- fetched_at
			${values.nowIso}                    -- created_at
		WHERE (SELECT count(*) FROM ${books} WHERE ${books.createdBy} = ${values.createdBy}) < ${limit}
	`);
	return result.meta.changes === 1;
}
