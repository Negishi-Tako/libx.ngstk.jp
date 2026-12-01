import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { consumedChallenges, passkeys, recoveryCodes, sessions } from "../db/schema";
import { collectErrorMessages } from "./errors";
import { updatePasskeyUsageStatement } from "./passkeys";
import type { SessionInsert } from "./sessions";
import { insertSessionStatement, trimSessionsStatement } from "./sessions";

/**
 * 認証の成功時の書き込み（api.md 2.3）。
 * どれも1つの batch（= 1つのトランザクション）で、`consumed_challenges` への INSERT を必ず含める。
 * 同じチャレンジが再利用された場合は主キー衝突で batch 全体が失敗し、何も書かれない。
 */
export interface ConsumedChallenge {
	challengeHash: string;
	/** フロー Cookie の exp と同じ値 */
	expiresAt: string;
}

const CHALLENGE_REUSED = "consumed_challenges.challenge_hash";

function isChallengeReused(error: unknown): boolean {
	const message = collectErrorMessages(error);
	return message.includes("UNIQUE constraint failed") && message.includes(CHALLENGE_REUSED);
}

/** ログイン: 使用済みチャレンジ + 署名カウンタの更新 + セッション数の上限 + セッション発行。 */
export async function recordLogin(
	db: Db,
	input: {
		challenge: ConsumedChallenge;
		passkeyId: string;
		counter: number;
		session: SessionInsert;
		/** 残す既存セッションの数（上限 - 1） */
		keepSessions: number;
		nowIso: string;
	},
): Promise<"ok" | "challenge_reused"> {
	try {
		await db.batch([
			db.insert(consumedChallenges).values(input.challenge),
			updatePasskeyUsageStatement(db, input.passkeyId, input.counter, input.nowIso),
			trimSessionsStatement(db, input.session.userId, input.keepSessions),
			insertSessionStatement(db, input.session),
		]);
		return "ok";
	} catch (error) {
		if (isChallengeReused(error)) return "challenge_reused";
		throw error;
	}
}

/**
 * 再認証: 現在のセッションの `authenticated_at` だけを更新する。
 * セッションを発行し直さない。ユーザーを入れ替えない。
 */
export async function recordReauth(
	db: Db,
	input: {
		challenge: ConsumedChallenge;
		passkeyId: string;
		counter: number;
		sessionTokenHash: string;
		nowIso: string;
	},
): Promise<"ok" | "challenge_reused"> {
	try {
		await db.batch([
			db.insert(consumedChallenges).values(input.challenge),
			updatePasskeyUsageStatement(db, input.passkeyId, input.counter, input.nowIso),
			db
				.update(sessions)
				.set({ authenticatedAt: input.nowIso })
				.where(
					sql`${sessions.tokenHash} = ${input.sessionTokenHash} AND ${sessions.scope} = 'full'`,
				),
		]);
		return "ok";
	} catch (error) {
		if (isChallengeReused(error)) return "challenge_reused";
		throw error;
	}
}

/**
 * パスキーの追加。
 *
 * 上限（1ユーザー10個）は、`consumed_challenges` への INSERT の中で数える: 上限に達していると
 * `expires_at` が NULL になり、NOT NULL 制約で batch 全体が失敗する（何も書かれない）。
 * こうしておくと、同時に追加しても上限を超えず、上限で失敗したときにチャレンジの消費や
 * セッションの昇格だけが起きることも無い。
 *
 * `promote` を渡すと（復旧セッションからの追加）、同じ batch で復旧セッションを消し、
 * 通常セッションを新しく発行する。
 */
export async function recordPasskeyAddition(
	db: Db,
	input: {
		challenge: ConsumedChallenge;
		passkey: typeof passkeys.$inferInsert;
		limit: number;
		promote?: { recoveryTokenHash: string; session: SessionInsert; keepSessions: number };
	},
): Promise<"ok" | "challenge_reused" | "limit_reached" | "duplicate_credential"> {
	const userId = input.passkey.userId;
	const consume = db.insert(consumedChallenges).select(sql`
		SELECT
			${input.challenge.challengeHash},
			CASE WHEN (SELECT count(*) FROM ${passkeys} WHERE ${passkeys.userId} = ${userId}) < ${input.limit}
				THEN ${input.challenge.expiresAt} ELSE NULL END
	`);
	const insertPasskey = db.insert(passkeys).values(input.passkey);
	try {
		if (input.promote) {
			await db.batch([
				consume,
				insertPasskey,
				db.delete(sessions).where(eq(sessions.tokenHash, input.promote.recoveryTokenHash)),
				trimSessionsStatement(db, userId, input.promote.keepSessions),
				insertSessionStatement(db, input.promote.session),
			]);
		} else {
			await db.batch([consume, insertPasskey]);
		}
		return "ok";
	} catch (error) {
		const message = collectErrorMessages(error);
		if (message.includes("NOT NULL constraint failed: consumed_challenges.expires_at")) {
			return "limit_reached";
		}
		if (isChallengeReused(error)) return "challenge_reused";
		if (message.includes("UNIQUE constraint failed: passkeys.credential_id")) {
			return "duplicate_credential";
		}
		throw error;
	}
}

/**
 * 復旧コードの使用（1回だけ）。未使用のコードがあるときだけ、復旧セッションを発行して
 * コードを使用済みにする（1つの batch）。コードが無い・使用済みなら何も書かれず false。
 */
export async function redeemRecoveryCode(
	db: Db,
	input: {
		codeHash: string;
		session: Omit<SessionInsert, "userId" | "scope" | "authMethod">;
		keepSessions: number;
		nowIso: string;
	},
): Promise<boolean> {
	const owner = sql`(
		SELECT ${recoveryCodes.userId} FROM ${recoveryCodes}
		WHERE ${recoveryCodes.codeHash} = ${input.codeHash} AND ${recoveryCodes.usedAt} IS NULL
	)`;
	const { session } = input;
	const results = await db.batch([
		db.delete(sessions).where(
			sql`${sessions.userId} = ${owner} AND ${sessions.tokenHash} NOT IN (
				SELECT token_hash FROM sessions WHERE user_id = ${owner}
				ORDER BY created_at DESC, token_hash DESC LIMIT ${input.keepSessions}
			)`,
		),
		// 列は sessions の定義順（db/schema.ts）
		db.insert(sessions).select(sql`
			SELECT
				${session.tokenHash},          -- token_hash
				${session.id},                 -- id
				${recoveryCodes.userId},       -- user_id
				'recovery',                    -- scope
				'recovery_code',               -- auth_method
				${session.authenticatedAt},    -- authenticated_at
				${session.userAgentSummary ?? ""}, -- user_agent_summary
				${session.createdAt},          -- created_at
				${session.lastSeenAt},         -- last_seen_at
				${session.expiresAt},          -- expires_at
				${session.absoluteExpiresAt}   -- absolute_expires_at
			FROM ${recoveryCodes}
			WHERE ${recoveryCodes.codeHash} = ${input.codeHash} AND ${recoveryCodes.usedAt} IS NULL
		`),
		db
			.update(recoveryCodes)
			.set({ usedAt: input.nowIso })
			.where(
				sql`${recoveryCodes.codeHash} = ${input.codeHash} AND ${recoveryCodes.usedAt} IS NULL`,
			),
	]);
	return (results[1]?.meta.changes ?? 0) === 1;
}

/** Cron: 期限を1日以上過ぎた使用済みチャレンジを消す。 */
export async function deleteConsumedChallengesBefore(db: Db, threshold: string): Promise<number> {
	const result = await db
		.delete(consumedChallenges)
		.where(sql`${consumedChallenges.expiresAt} < ${threshold}`);
	return result.meta.changes;
}
