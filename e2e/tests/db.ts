import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * E2E の前提状態を、ローカル D1（wrangler dev が e2e/.state に置く SQLite ファイル）に直接書いて作る。
 * アプリのコードにテスト用の分岐を入れないための手段（implementation-plan.md 0章の7）。
 */
const D1_DIRECTORY = path.resolve(
	import.meta.dirname,
	"../.state/v3/d1/miniflare-D1DatabaseObject",
);

function openDatabase(): DatabaseSync {
	const file = fs
		.readdirSync(D1_DIRECTORY)
		.find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
	if (!file) throw new Error(`ローカル D1 のファイルが見つかりません: ${D1_DIRECTORY}`);
	const database = new DatabaseSync(path.join(D1_DIRECTORY, file));
	database.exec("PRAGMA busy_timeout = 5000");
	return database;
}

/**
 * あるユーザーの全セッションの `authenticated_at` を11分前にする
 * （再認証が必要な状態を作る。再認証の有効期間は10分）。
 */
export function expireRecentAuthentication(username: string): number {
	const database = openDatabase();
	try {
		const past = new Date(Date.now() - 11 * 60 * 1000).toISOString();
		const result = database
			.prepare(
				"UPDATE sessions SET authenticated_at = ? WHERE user_id = (SELECT id FROM users WHERE username = ?)",
			)
			.run(past, username);
		return Number(result.changes);
	} finally {
		database.close();
	}
}

/** 表の行数（確認用）。 */
export function countRows(table: "users" | "readings" | "retired_usernames", where = "1"): number {
	const database = openDatabase();
	try {
		const row = database.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get() as {
			n: number;
		};
		return row.n;
	} finally {
		database.close();
	}
}

/**
 * 表示名と、そのユーザーの手入力本の題名を、文字の規則を通さずに直接書き換える
 * （規則が今より緩かった頃の値や、規則の範囲内で極端に長い値が D1 にある場合の、表示の確認用）。
 */
export function overwriteDisplayTexts(username: string, text: string): { books: number } {
	const database = openDatabase();
	try {
		const user = database
			.prepare("UPDATE users SET display_name = ? WHERE username = ?")
			.run(text, username);
		if (Number(user.changes) !== 1) throw new Error(`ユーザーが見つかりません: ${username}`);
		const books = database
			.prepare(
				"UPDATE books SET title = ?, authors = ? WHERE created_by = (SELECT id FROM users WHERE username = ?)",
			)
			.run(text, JSON.stringify([text]), username);
		return { books: Number(books.changes) };
	} finally {
		database.close();
	}
}
