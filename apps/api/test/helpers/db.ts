import { env } from "cloudflare:workers";
import { getDb } from "../../src/db/client";

export function db() {
	return getDb(env.DB);
}

/** 外部キーの向きに合わせた削除順（子 → 親）。表を追加したらここにも足す。 */
export const TABLES = [
	"readings",
	"books",
	"passkeys",
	"recovery_codes",
	"sessions",
	"consumed_challenges",
	"usage_counters",
	"retired_usernames",
	"users",
] as const;

export type TableName = (typeof TABLES)[number];

/**
 * 全テーブルを空にする。同じテストファイルの中では D1 の内容がテスト間で残るので、
 * `beforeEach(clearDatabase)` で呼ぶ（テストファイル同士は分離されている）。
 */
export async function clearDatabase(): Promise<void> {
	await env.DB.batch(TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
}

/** 全テーブルの行数。「匿名リクエストは D1 に書かない」（SEC-10）などの前後比較に使う。 */
export async function countRows(): Promise<Record<TableName, number>> {
	const results = await env.DB.batch<{ n: number }>(
		TABLES.map((table) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`)),
	);
	const counts = {} as Record<TableName, number>;
	TABLES.forEach((table, index) => {
		counts[table] = results[index]?.results[0]?.n ?? 0;
	});
	return counts;
}

/** 例外のメッセージを cause をたどって連結する（Drizzle は D1 のエラーを cause に入れて包む）。 */
export function errorMessages(error: unknown): string {
	const parts: string[] = [];
	let current: unknown = error;
	for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
		parts.push(current.message);
		current = current.cause;
	}
	return parts.join("\n");
}

/** DB の制約違反で失敗することを確かめる。 */
export async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
	let caught: unknown;
	try {
		await promise;
	} catch (error) {
		caught = error;
	}
	if (caught === undefined)
		throw new Error(`expected a database error matching ${pattern}, but it succeeded`);
	const messages = errorMessages(caught);
	if (!pattern.test(messages)) {
		throw new Error(`expected a database error matching ${pattern}, got: ${messages}`);
	}
}

/**
 * 上限のテスト用に、手入力本をまとめて作る（1文で `count` 行）。
 */
export async function bulkInsertManualBooks(userId: string, count: number): Promise<void> {
	await env.DB.prepare(
		`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
		 INSERT INTO books (id, isbn13, title, authors, publisher, published_on, cover_url, source, created_by, fetched_at, created_at)
		 SELECT 'bulk-' || ?2 || '-' || i, NULL, 'まとめて作った本 ' || i, '[]', '', '', '', 'manual', ?2, NULL, '2026-01-01T00:00:00.000Z' FROM n`,
	)
		.bind(count, userId)
		.run();
}

/**
 * 上限のテスト用に、読了済みの記録をまとめて作る（1文で `count` 行）。users の件数は更新しない。
 */
export async function bulkInsertReadings(
	userId: string,
	bookId: string,
	count: number,
	visibility: "public" | "private" = "public",
): Promise<void> {
	await env.DB.prepare(
		`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
		 INSERT INTO readings (id, user_id, book_id, status, visibility, started_on, finished_on, sort_key, created_at, updated_at)
		 SELECT 'bulk-' || ?2 || '-' || i, ?2, ?3, 'finished', ?4, NULL, '2025-01-01', '2025-01-01',
		        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM n`,
	)
		.bind(count, userId, bookId, visibility)
		.run();
}
