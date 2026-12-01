import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { clearDatabase, countRows, expectDbError, TABLES } from "./helpers/db";
import {
	createCatalogBook,
	createManualBook,
	createPasskey,
	createReading,
	createSession,
	createUser,
} from "./helpers/fixtures";

beforeEach(clearDatabase);

const NOW = "2026-11-30T00:00:00.000Z";

async function run(sql: string, ...params: unknown[]): Promise<D1Result> {
	return env.DB.prepare(sql)
		.bind(...params)
		.run();
}

const expectConstraintError = expectDbError;

describe("マイグレーションの適用", () => {
	it("空の DB に全マイグレーションを適用でき、api.md 2.2 の表がそろう", async () => {
		const { results } = await env.DB.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name",
		).all<{ name: string }>();
		expect(results.map((row) => row.name)).toEqual([...TABLES].sort());
		expect(env.TEST_MIGRATIONS.map((migration) => migration.name)).toEqual(["0000_init.sql"]);
	});

	it("すべての表が STRICT で、墓標とカウンタは WITHOUT ROWID", async () => {
		const { results } = await env.DB.prepare(
			"SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN (" +
				TABLES.map(() => "?").join(",") +
				")",
		)
			.bind(...TABLES)
			.all<{ name: string; sql: string }>();
		expect(results).toHaveLength(TABLES.length);
		for (const row of results) {
			expect(row.sql, row.name).toMatch(/\)\s*STRICT(, WITHOUT ROWID)?$/);
			const withoutRowid = row.name === "retired_usernames" || row.name === "usage_counters";
			expect(row.sql.endsWith("WITHOUT ROWID"), row.name).toBe(withoutRowid);
		}
	});

	it("STRICT: 列の型に合わない値を拒否する", async () => {
		await expectConstraintError(
			run(
				`INSERT INTO users (id, username, display_name, webauthn_user_handle, terms_version, terms_agreed_at, readings_total, created_at, updated_at)
				 VALUES ('u1', 'test_a', 'A', 'h1', '1', ?, 'many', ?, ?)`,
				NOW,
				NOW,
				NOW,
			),
			/cannot store TEXT value in INTEGER column/i,
		);
	});

	it("墓標の表の列は username だけ", async () => {
		const { results } = await env.DB.prepare("PRAGMA table_info(retired_usernames)").all<{
			name: string;
			pk: number;
		}>();
		expect(results.map((column) => column.name)).toEqual(["username"]);
		expect(results[0]?.pk).toBe(1);
	});

	it("外部キー制約が有効", async () => {
		const row = await env.DB.prepare("PRAGMA foreign_keys").first<{ foreign_keys: number }>();
		expect(row?.foreign_keys).toBe(1);
	});
});

describe("users の制約", () => {
	it("username と webauthn_user_handle は一意", async () => {
		const user = await createUser({ username: "test_alice" });
		await expectConstraintError(
			createUser({ username: "test_alice" }),
			/UNIQUE constraint failed: users\.username/,
		);
		await expectConstraintError(
			createUser({ webauthnUserHandle: user.webauthnUserHandle }),
			/UNIQUE constraint failed: users\.webauthn_user_handle/,
		);
	});

	it("profile_visibility は public / private のみ。既定は private、件数の既定は 0", async () => {
		const user = await createUser();
		expect(user.profileVisibility).toBe("private");
		expect([user.publicReadingCount, user.publicFinishedCount, user.readingsTotal]).toEqual([
			0, 0, 0,
		]);
		await expectConstraintError(
			run("UPDATE users SET profile_visibility = 'friends' WHERE id = ?", user.id),
			/CHECK constraint failed/,
		);
	});
});

describe("sessions / passkeys / recovery_codes の制約", () => {
	it("scope と auth_method の CHECK", async () => {
		const user = await createUser();
		const { row } = await createSession(user.id);
		await expectConstraintError(
			run("UPDATE sessions SET scope = 'admin' WHERE id = ?", row.id),
			/CHECK constraint failed/,
		);
		await expectConstraintError(
			run("UPDATE sessions SET auth_method = 'x_oauth' WHERE id = ?", row.id),
			/CHECK constraint failed/,
		);
	});

	it("credential_id は全体で一意", async () => {
		const alice = await createUser();
		const bob = await createUser();
		const passkey = await createPasskey(alice.id);
		await expectConstraintError(
			createPasskey(bob.id, { credentialId: passkey.credentialId }),
			/UNIQUE constraint failed: passkeys\.credential_id/,
		);
	});

	it("存在しないユーザーの行は作れない（外部キー）", async () => {
		await expectConstraintError(createSession("no-such-user"), /FOREIGN KEY constraint failed/);
		await expectConstraintError(createPasskey("no-such-user"), /FOREIGN KEY constraint failed/);
		await expectConstraintError(
			run(
				"INSERT INTO recovery_codes (code_hash, user_id, created_at) VALUES ('h', 'no-such-user', ?)",
				NOW,
			),
			/FOREIGN KEY constraint failed/,
		);
	});

	it("ユーザーを消すと、パスキー・セッション・復旧コード・記録・手入力本が CASCADE で消える", async () => {
		const user = await createUser();
		const other = await createUser();
		await createPasskey(user.id);
		await createSession(user.id);
		await run(
			"INSERT INTO recovery_codes (code_hash, user_id, created_at) VALUES ('h1', ?, ?)",
			user.id,
			NOW,
		);
		const manual = await createManualBook(user.id);
		const catalog = await createCatalogBook();
		await createReading(user.id, catalog.id);
		await createReading(other.id, catalog.id);
		await createPasskey(other.id);

		// アカウント削除の順序（api.md 2.3）: 記録 → 手入力本 → ユーザー
		await env.DB.batch([
			env.DB.prepare("DELETE FROM readings WHERE user_id = ?").bind(user.id),
			env.DB.prepare("DELETE FROM books WHERE created_by = ?").bind(user.id),
			env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
		]);

		expect(await countRows()).toMatchObject({
			users: 1,
			passkeys: 1,
			sessions: 0,
			recovery_codes: 0,
			readings: 1,
			books: 1, // 共有カタログの本は残る
		});
		const left = await env.DB.prepare("SELECT id FROM books").first<{ id: string }>();
		expect(left?.id).toBe(catalog.id);
		expect(left?.id).not.toBe(manual.id);
	});
});

describe("books の制約", () => {
	it("isbn13 は一意", async () => {
		const book = await createCatalogBook();
		await expectConstraintError(
			createCatalogBook({ isbn13: book.isbn13 }),
			/UNIQUE constraint failed: books\.isbn13/,
		);
	});

	it("source は openbd / ndl / manual のみ", async () => {
		await expectConstraintError(
			createCatalogBook({ source: "google" as never }),
			/CHECK constraint failed/,
		);
	});

	it("manual の本は created_by が必須で ISBN を持てない。カタログの本はその逆", async () => {
		const user = await createUser();
		// manual なのに created_by が無い
		await expectConstraintError(
			createCatalogBook({ source: "manual", isbn13: null }),
			/CHECK constraint failed/,
		);
		// manual なのに ISBN がある
		await expectConstraintError(
			createManualBook(user.id, { isbn13: "9784101010014" }),
			/CHECK constraint failed/,
		);
		// カタログなのに created_by がある
		await expectConstraintError(
			createCatalogBook({ createdBy: user.id }),
			/CHECK constraint failed/,
		);
		// カタログなのに ISBN が無い
		await expectConstraintError(createCatalogBook({ isbn13: null }), /CHECK constraint failed/);
	});

	it("books_created_by は部分インデックス（手入力本の件数をインデックスで数える）", async () => {
		const index = await env.DB.prepare(
			"SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'books_created_by'",
		).first<{ sql: string }>();
		expect(index?.sql).toMatch(/WHERE .*created_by.* IS NOT NULL/);

		const { results } = await env.DB.prepare(
			"EXPLAIN QUERY PLAN SELECT count(*) FROM books WHERE created_by = ?",
		)
			.bind("u1")
			.all<{ detail: string }>();
		expect(results.map((row) => row.detail).join("\n")).toContain("books_created_by");
	});
});

describe("readings の制約", () => {
	it("同じ本の reading 状態は1ユーザー1つまで（部分一意インデックス）", async () => {
		const alice = await createUser();
		const bob = await createUser();
		const book = await createCatalogBook();
		await createReading(alice.id, book.id, { status: "reading" });
		await expectConstraintError(
			createReading(alice.id, book.id, { status: "reading" }),
			/UNIQUE constraint failed: readings\.user_id, readings\.book_id/,
		);
		// 読了済みは何回でも（再読）。別のユーザーは同じ本を読書中にできる
		await createReading(alice.id, book.id, { status: "finished" });
		await createReading(alice.id, book.id, { status: "finished" });
		await createReading(bob.id, book.id, { status: "reading" });
		expect((await countRows()).readings).toBe(4);
	});

	it("同時に2つ reading を作っても片方だけ成功する", async () => {
		const user = await createUser();
		const book = await createCatalogBook();
		const results = await Promise.allSettled([
			createReading(user.id, book.id),
			createReading(user.id, book.id),
			createReading(user.id, book.id),
		]);
		expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect((await countRows()).readings).toBe(1);
	});

	it("status と visibility の CHECK", async () => {
		const user = await createUser();
		const book = await createCatalogBook();
		const reading = await createReading(user.id, book.id);
		await expectConstraintError(
			run("UPDATE readings SET status = 'paused' WHERE id = ?", reading.id),
			/CHECK constraint failed/,
		);
		await expectConstraintError(
			run("UPDATE readings SET visibility = 'friends' WHERE id = ?", reading.id),
			/CHECK constraint failed/,
		);
	});

	it("finished なら finished_on が必須、reading なら finished_on を持てない", async () => {
		const user = await createUser();
		const book = await createCatalogBook();
		const reading = await createReading(user.id, book.id);
		await expectConstraintError(
			run("UPDATE readings SET status = 'finished' WHERE id = ?", reading.id),
			/CHECK constraint failed/,
		);
		await expectConstraintError(
			run("UPDATE readings SET finished_on = '2026-02-01' WHERE id = ?", reading.id),
			/CHECK constraint failed/,
		);
		await run(
			"UPDATE readings SET status = 'finished', finished_on = '2026-02-01' WHERE id = ?",
			reading.id,
		);
	});

	it("reading なら started_on が必須。finished は started_on なしで登録できる", async () => {
		const user = await createUser();
		const book = await createCatalogBook();
		await expectConstraintError(
			createReading(user.id, book.id, { status: "reading", startedOn: null }),
			/CHECK constraint failed/,
		);
		const finished = await createReading(user.id, book.id, {
			status: "finished",
			startedOn: null,
			finishedOn: "2026-02-01",
		});
		expect(finished.startedOn).toBeNull();
	});

	it("finished_on は started_on 以降", async () => {
		const user = await createUser();
		const book = await createCatalogBook();
		await expectConstraintError(
			createReading(user.id, book.id, {
				status: "finished",
				startedOn: "2026-02-02",
				finishedOn: "2026-02-01",
			}),
			/CHECK constraint failed/,
		);
		await createReading(user.id, book.id, {
			status: "finished",
			startedOn: "2026-02-01",
			finishedOn: "2026-02-01",
		});
	});

	it("記録に使われている本は消せない（RESTRICT）。存在しない本の記録は作れない", async () => {
		const user = await createUser();
		const book = await createCatalogBook();
		await createReading(user.id, book.id);
		await expectConstraintError(
			run("DELETE FROM books WHERE id = ?", book.id),
			/FOREIGN KEY constraint failed/,
		);
		await expectConstraintError(
			createReading(user.id, "no-such-book"),
			/FOREIGN KEY constraint failed/,
		);
	});

	it("公開系の一覧と本人用の一覧がインデックスで引ける（走査が limit 件に収まる）", async () => {
		const publicPlan = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT id FROM readings
			 WHERE user_id = ? AND visibility = 'public' AND status = ? AND (sort_key, id) < (?, ?)
			 ORDER BY sort_key DESC, id DESC LIMIT ?`,
		)
			.bind("u1", "finished", "2026-01-01", "x", 20)
			.all<{ detail: string }>();
		const publicDetail = publicPlan.results.map((row) => row.detail).join("\n");
		expect(publicDetail).toContain("readings_public");
		expect(publicDetail).not.toContain("TEMP B-TREE");

		const minePlan = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT id FROM readings WHERE user_id = ? AND status = ?
			 ORDER BY sort_key DESC, id DESC LIMIT ?`,
		)
			.bind("u1", "reading", 20)
			.all<{ detail: string }>();
		const mineDetail = minePlan.results.map((row) => row.detail).join("\n");
		expect(mineDetail).toContain("readings_mine");
		expect(mineDetail).not.toContain("TEMP B-TREE");
	});

	it("インデックスつきの一覧は、読む行数が記録の総数に比例しない", async () => {
		const user = await createUser();
		const book = await createCatalogBook();
		const statements = Array.from({ length: 200 }, (_, index) =>
			env.DB.prepare(
				`INSERT INTO readings (id, user_id, book_id, status, visibility, started_on, finished_on, sort_key, created_at, updated_at)
				 VALUES (?, ?, ?, 'finished', ?, NULL, ?, ?, ?, ?)`,
			).bind(
				`r-${String(index).padStart(4, "0")}`,
				user.id,
				book.id,
				index % 2 === 0 ? "public" : "private",
				"2026-01-01",
				"2026-01-01",
				NOW,
				NOW,
			),
		);
		await env.DB.batch(statements);
		const result = await env.DB.prepare(
			`SELECT id FROM readings
			 WHERE user_id = ? AND visibility = 'public' AND status = 'finished'
			 ORDER BY sort_key DESC, id DESC LIMIT 10`,
		)
			.bind(user.id)
			.all<{ id: string }>();
		expect(result.results).toHaveLength(10);
		expect(result.meta.rows_read).toBeLessThanOrEqual(20);
	});
});

describe("usage_counters / consumed_challenges", () => {
	it("日次カウンタは ON CONFLICT で加算し、RETURNING で現在の値が取れる", async () => {
		const increment = () =>
			env.DB.prepare(
				`INSERT INTO usage_counters (subject, metric, window_start, count) VALUES (?, ?, ?, 1)
				 ON CONFLICT (subject, metric, window_start) DO UPDATE SET count = count + 1
				 RETURNING count`,
			)
				.bind("user:u1", "reading_write", "2026-11-30")
				.first<{ count: number }>();
		expect((await increment())?.count).toBe(1);
		expect((await increment())?.count).toBe(2);
		const concurrent = await Promise.all([increment(), increment(), increment()]);
		expect(concurrent.map((row) => row?.count).sort()).toEqual([3, 4, 5]);
		expect((await countRows()).usage_counters).toBe(1);
	});

	it("同じチャレンジは2回記録できない（主キー）", async () => {
		await run("INSERT INTO consumed_challenges (challenge_hash, expires_at) VALUES ('c1', ?)", NOW);
		await expectConstraintError(
			run("INSERT INTO consumed_challenges (challenge_hash, expires_at) VALUES ('c1', ?)", NOW),
			/UNIQUE constraint failed: consumed_challenges\.challenge_hash/,
		);
	});
});
