import { COOKIE_NAMES } from "@libx/shared";
import { books, passkeys, readings, sessions, users } from "../../src/db/schema";
import { sha256Base64Url } from "../../src/lib/hash";
import { randomToken, uuidv7 } from "../../src/lib/random";
import { addSeconds, toIso } from "../../src/lib/time";
import { db } from "./db";

/**
 * テストの前提状態を、D1 に行を直接 INSERT して作る（implementation-plan.md 0章の規則7）。
 * アプリ側にテスト用の分岐は無い。ユーザーネームは `test_` で始める。
 */

let sequence = 0;
function next(): number {
	sequence += 1;
	return sequence;
}

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type BookRow = typeof books.$inferSelect;
export type ReadingRow = typeof readings.$inferSelect;
export type PasskeyRow = typeof passkeys.$inferSelect;

export async function createUser(
	overrides: Partial<typeof users.$inferInsert> = {},
): Promise<UserRow> {
	const n = next();
	const nowIso = toIso(new Date());
	const [row] = await db()
		.insert(users)
		.values({
			id: uuidv7(),
			username: `test_user_${n}`,
			displayName: `テストユーザー${n}`,
			profileVisibility: "private",
			webauthnUserHandle: randomToken(32),
			termsVersion: "1",
			termsAgreedAt: nowIso,
			createdAt: nowIso,
			updatedAt: nowIso,
			...overrides,
		})
		.returning();
	if (!row) throw new Error("failed to insert user");
	return row;
}

export interface CreatedSession {
	/** Cookie に入る生のトークン（DB にはハッシュだけが入る） */
	token: string;
	/** `call(path, { cookie })` に渡す値 */
	cookie: string;
	row: SessionRow;
}

export interface SessionOptions {
	scope?: "full" | "recovery";
	authMethod?: "passkey" | "recovery_code";
	/** 既定は現在。再認証の期限切れを作るときに過去にする */
	authenticatedAt?: Date;
	createdAt?: Date;
	/** 既定: 通常は 30日後、復旧は 15分後 */
	expiresAt?: Date;
	/** 既定: 通常は 90日後、復旧は expiresAt と同じ */
	absoluteExpiresAt?: Date;
}

/** ログイン済みの状態を作る。戻り値の `cookie` をリクエストに付ける。 */
export async function createSession(
	userId: string,
	options: SessionOptions = {},
): Promise<CreatedSession> {
	const scope = options.scope ?? "full";
	const now = new Date();
	const createdAt = options.createdAt ?? now;
	const expiresAt =
		options.expiresAt ?? addSeconds(createdAt, scope === "recovery" ? 15 * 60 : 30 * 24 * 60 * 60);
	const absoluteExpiresAt =
		options.absoluteExpiresAt ??
		(scope === "recovery" ? expiresAt : addSeconds(createdAt, 90 * 24 * 60 * 60));

	const token = randomToken(32);
	const [row] = await db()
		.insert(sessions)
		.values({
			tokenHash: await sha256Base64Url(token),
			id: uuidv7(),
			userId,
			scope,
			authMethod: options.authMethod ?? (scope === "recovery" ? "recovery_code" : "passkey"),
			authenticatedAt: toIso(options.authenticatedAt ?? now),
			userAgentSummary: "test",
			createdAt: toIso(createdAt),
			lastSeenAt: toIso(createdAt),
			expiresAt: toIso(expiresAt),
			absoluteExpiresAt: toIso(absoluteExpiresAt),
		})
		.returning();
	if (!row) throw new Error("failed to insert session");
	return { token, cookie: sessionCookie(token), row };
}

export function sessionCookie(token: string): string {
	return `${COOKIE_NAMES.session}=${token}`;
}

/** ユーザーと通常セッションをまとめて作る。 */
export async function createLoggedInUser(
	userOverrides: Partial<typeof users.$inferInsert> = {},
	sessionOptions: SessionOptions = {},
): Promise<{ user: UserRow; session: CreatedSession; cookie: string }> {
	const user = await createUser(userOverrides);
	const session = await createSession(user.id, sessionOptions);
	return { user, session, cookie: session.cookie };
}

export async function createPasskey(
	userId: string,
	overrides: Partial<typeof passkeys.$inferInsert> = {},
): Promise<PasskeyRow> {
	const n = next();
	const [row] = await db()
		.insert(passkeys)
		.values({
			id: uuidv7(),
			userId,
			credentialId: randomToken(32),
			publicKey: randomToken(77),
			counter: 0,
			transports: ["internal"],
			deviceType: "multiDevice",
			backedUp: true,
			label: `テスト用パスキー${n}`,
			createdAt: toIso(new Date()),
			...overrides,
		})
		.returning();
	if (!row) throw new Error("failed to insert passkey");
	return row;
}

/** 共有カタログの本（ISBN あり）。 */
export async function createCatalogBook(
	overrides: Partial<typeof books.$inferInsert> = {},
): Promise<BookRow> {
	const n = next();
	const [row] = await db()
		.insert(books)
		.values({
			id: uuidv7(),
			isbn13: `978${String(n).padStart(10, "0")}`,
			title: `テストの本${n}`,
			authors: ["著者 太郎"],
			publisher: "テスト出版",
			publishedOn: "2020-01",
			coverUrl: "",
			source: "openbd",
			fetchedAt: toIso(new Date()),
			createdAt: toIso(new Date()),
			...overrides,
		})
		.returning();
	if (!row) throw new Error("failed to insert book");
	return row;
}

/** 手入力の本（作成者だけが使える）。 */
export async function createManualBook(
	createdBy: string,
	overrides: Partial<typeof books.$inferInsert> = {},
): Promise<BookRow> {
	const n = next();
	const [row] = await db()
		.insert(books)
		.values({
			id: uuidv7(),
			title: `手入力の本${n}`,
			authors: [],
			source: "manual",
			createdBy,
			createdAt: toIso(new Date()),
			...overrides,
		})
		.returning();
	if (!row) throw new Error("failed to insert book");
	return row;
}

/**
 * 読書記録。`users` の非正規化した件数は更新しない（必要なら呼び出し側で合わせる）。
 * 既定は公開・読書中・開始日 2026-01-01。
 */
export async function createReading(
	userId: string,
	bookId: string,
	overrides: Partial<typeof readings.$inferInsert> = {},
): Promise<ReadingRow> {
	const nowIso = toIso(new Date());
	const status = overrides.status ?? "reading";
	const startedOn = "startedOn" in overrides ? overrides.startedOn : "2026-01-01";
	const finishedOn = overrides.finishedOn ?? (status === "finished" ? "2026-02-01" : null);
	const [row] = await db()
		.insert(readings)
		.values({
			id: uuidv7(),
			userId,
			bookId,
			visibility: "public",
			createdAt: nowIso,
			updatedAt: nowIso,
			...overrides,
			status,
			startedOn: startedOn ?? null,
			finishedOn,
			sortKey:
				overrides.sortKey ?? (status === "finished" ? finishedOn : startedOn) ?? "2026-01-01",
		})
		.returning();
	if (!row) throw new Error("failed to insert reading");
	return row;
}
