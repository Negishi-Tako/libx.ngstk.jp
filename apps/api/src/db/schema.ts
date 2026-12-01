import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

/**
 * D1 のスキーマの正本（api.md 2.2）。
 *
 * - バイナリ値（ハッシュ、credential ID、公開鍵、user handle）は base64url の TEXT
 * - タイムスタンプは RFC 3339 UTC の TEXT（lib/time.ts の toIso。固定長なので文字列で比較できる）
 * - `STRICT` と `WITHOUT ROWID` は drizzle-kit が出力しないので、マイグレーション SQL に手で
 *   追記している（migrations/0000_init.sql の冒頭のコメント、docs/design/verified-facts.md）。
 *   表を追加するときも同じ手順を踏む
 */

export const users = sqliteTable(
	"users",
	{
		id: text("id").primaryKey(),
		/** 正規化済み（小文字） */
		username: text("username").notNull().unique(),
		displayName: text("display_name").notNull(),
		profileVisibility: text("profile_visibility", { enum: ["public", "private"] })
			.notNull()
			.default("private"),
		/** 乱数32バイトの base64url */
		webauthnUserHandle: text("webauthn_user_handle").notNull().unique(),
		termsVersion: text("terms_version").notNull(),
		termsAgreedAt: text("terms_agreed_at").notNull(),
		// 非正規化した件数（api.md 2.3 の「件数の再計算」で更新する）
		/** 公開 かつ reading */
		publicReadingCount: integer("public_reading_count").notNull().default(0),
		/** 公開 かつ finished */
		publicFinishedCount: integer("public_finished_count").notNull().default(0),
		/** 上限判定用（非公開含む） */
		readingsTotal: integer("readings_total").notNull().default(0),
		createdAt: text("created_at").notNull(),
		updatedAt: text("updated_at").notNull(),
	},
	(table) => [
		check(
			"users_profile_visibility_check",
			sql`${table.profileVisibility} IN ('public','private')`,
		),
	],
);

export const passkeys = sqliteTable(
	"passkeys",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** base64url */
		credentialId: text("credential_id").notNull().unique(),
		/** COSE 公開鍵の base64url */
		publicKey: text("public_key").notNull(),
		counter: integer("counter").notNull().default(0),
		/** JSON 配列 */
		transports: text("transports", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
		deviceType: text("device_type", { enum: ["singleDevice", "multiDevice"] }).notNull(),
		backedUp: integer("backed_up", { mode: "boolean" }).notNull().default(sql`0`),
		label: text("label").notNull(),
		createdAt: text("created_at").notNull(),
		lastUsedAt: text("last_used_at"),
	},
	(table) => [index("passkeys_user").on(table.userId)],
);

export const recoveryCodes = sqliteTable(
	"recovery_codes",
	{
		/** SHA-256 の base64url */
		codeHash: text("code_hash").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		usedAt: text("used_at"),
		createdAt: text("created_at").notNull(),
	},
	(table) => [index("recovery_codes_user").on(table.userId)],
);

export const sessions = sqliteTable(
	"sessions",
	{
		/** SHA-256(トークン) の base64url */
		tokenHash: text("token_hash").primaryKey(),
		/** 一覧・失効用の公開 ID */
		id: text("id").notNull().unique(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		scope: text("scope", { enum: ["full", "recovery"] })
			.notNull()
			.default("full"),
		authMethod: text("auth_method", { enum: ["passkey", "recovery_code"] }).notNull(),
		/** 再認証の判定に使う */
		authenticatedAt: text("authenticated_at").notNull(),
		userAgentSummary: text("user_agent_summary").notNull().default(""),
		createdAt: text("created_at").notNull(),
		lastSeenAt: text("last_seen_at").notNull(),
		/** 通常: 最終利用+30日（スライド）。復旧: 発行+15分で固定 */
		expiresAt: text("expires_at").notNull(),
		/** 通常: 発行+90日。復旧: expires_at と同じ */
		absoluteExpiresAt: text("absolute_expires_at").notNull(),
	},
	(table) => [
		index("sessions_user").on(table.userId),
		index("sessions_expires").on(table.expiresAt),
		check("sessions_scope_check", sql`${table.scope} IN ('full','recovery')`),
		check("sessions_auth_method_check", sql`${table.authMethod} IN ('passkey','recovery_code')`),
	],
);

/** 検証に成功した WebAuthn チャレンジ（再利用の拒否用）。成功時にのみ書く */
export const consumedChallenges = sqliteTable("consumed_challenges", {
	challengeHash: text("challenge_hash").primaryKey(),
	/** フロー Cookie の exp と同じ値 */
	expiresAt: text("expires_at").notNull(),
});

export const books = sqliteTable(
	"books",
	{
		id: text("id").primaryKey(),
		/** 手入力の本は NULL */
		isbn13: text("isbn13").unique(),
		/** 最大200文字 */
		title: text("title").notNull(),
		/** JSON 配列（最大10件、各100文字） */
		authors: text("authors", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
		publisher: text("publisher").notNull().default(""),
		publishedOn: text("published_on").notNull().default(""),
		/** 許可ホストの https のみ */
		coverUrl: text("cover_url").notNull().default(""),
		source: text("source", { enum: ["openbd", "ndl", "manual"] }).notNull(),
		/** manual のときのみ */
		createdBy: text("created_by").references(() => users.id, { onDelete: "cascade" }),
		fetchedAt: text("fetched_at"),
		createdAt: text("created_at").notNull(),
	},
	(table) => [
		index("books_created_by").on(table.createdBy).where(sql`${table.createdBy} IS NOT NULL`),
		check("books_source_check", sql`${table.source} IN ('openbd','ndl','manual')`),
		check(
			"books_manual_created_by_check",
			sql`(${table.source} = 'manual') = (${table.createdBy} IS NOT NULL)`,
		),
		check("books_manual_isbn_check", sql`(${table.source} = 'manual') = (${table.isbn13} IS NULL)`),
	],
);

export const readings = sqliteTable(
	"readings",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		bookId: text("book_id")
			.notNull()
			.references(() => books.id, { onDelete: "restrict" }),
		status: text("status", { enum: ["reading", "finished"] }).notNull(),
		visibility: text("visibility", { enum: ["public", "private"] })
			.notNull()
			.default("public"),
		/** YYYY-MM-DD。読了を後から登録する場合は NULL 可 */
		startedOn: text("started_on"),
		finishedOn: text("finished_on"),
		/** finished なら finished_on、reading なら started_on */
		sortKey: text("sort_key").notNull(),
		createdAt: text("created_at").notNull(),
		updatedAt: text("updated_at").notNull(),
	},
	(table) => [
		// 同じ本の reading 状態は1ユーザー1つまで
		uniqueIndex("readings_one_active")
			.on(table.userId, table.bookId)
			.where(sql`${table.status} = 'reading'`),
		// 公開系の一覧: 走査行数を limit 件に抑える
		index("readings_public").on(
			table.userId,
			table.visibility,
			table.status,
			sql`${table.sortKey} DESC`,
			sql`${table.id} DESC`,
		),
		// 本人用の一覧
		index("readings_mine").on(
			table.userId,
			table.status,
			sql`${table.sortKey} DESC`,
			sql`${table.id} DESC`,
		),
		index("readings_book").on(table.bookId),
		check("readings_status_check", sql`${table.status} IN ('reading','finished')`),
		check("readings_visibility_check", sql`${table.visibility} IN ('public','private')`),
		check(
			"readings_finished_on_check",
			sql`(${table.status} = 'finished') = (${table.finishedOn} IS NOT NULL)`,
		),
		check(
			"readings_started_on_check",
			sql`${table.status} = 'finished' OR ${table.startedOn} IS NOT NULL`,
		),
		check(
			"readings_date_order_check",
			sql`${table.startedOn} IS NULL OR ${table.finishedOn} IS NULL OR ${table.finishedOn} >= ${table.startedOn}`,
		),
	],
);

/** 削除済みユーザーネームの墓標。列はこれだけ（ID・日時・理由を持たない） */
export const retiredUsernames = sqliteTable("retired_usernames", {
	username: text("username").primaryKey(),
});

/** 件数の上限（日次） */
export const usageCounters = sqliteTable(
	"usage_counters",
	{
		/** 'user:{id}' / 'ip:{日替わりHMAC}' */
		subject: text("subject").notNull(),
		/** 'signup' / 'reading_write' / 'book_search' */
		metric: text("metric").notNull(),
		/** YYYY-MM-DD（UTC） */
		windowStart: text("window_start").notNull(),
		count: integer("count").notNull(),
	},
	(table) => [primaryKey({ columns: [table.subject, table.metric, table.windowStart] })],
);
