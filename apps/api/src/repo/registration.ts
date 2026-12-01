import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
	consumedChallenges,
	passkeys,
	recoveryCodes,
	retiredUsernames,
	sessions,
	usageCounters,
	users,
} from "../db/schema";
import { collectErrorMessages } from "./errors";
import { incrementCounterStatement, readCounter } from "./usage-counters";

/**
 * ユーザー登録の書き込み（api.md 2.3「ユーザー登録」）。
 *
 * 1つの batch（= 1つの SQL トランザクション）で次を行う。
 *   (1) users への条件つき INSERT（墓標に名前があれば 0 行）。使用中の名前は UNIQUE 制約で失敗する
 *   (2) パスキー  (3) 復旧コード  (4) セッション  (5) consumed_challenges
 * (1) が 0 行だった場合は (2) の外部キー違反で batch 全体が失敗し、何も残らない。
 * この仕組みは間接的なので、SEC-11 のテスト（test/registration-constraints.test.ts）で
 * 「墓標にある名前」「使用中の名前」「同じ名前の同時登録」を確かめている。
 *
 * 呼び出し側（M2 の services/auth）が、検証済みの値だけを渡すこと。ここでは値の規則を見ない。
 */
export interface RegistrationInput {
	user: {
		id: string;
		username: string;
		displayName: string;
		webauthnUserHandle: string;
		termsVersion: string;
		termsAgreedAt: string;
	};
	passkey: {
		id: string;
		credentialId: string;
		publicKey: string;
		counter: number;
		transports: string[];
		deviceType: "singleDevice" | "multiDevice";
		backedUp: boolean;
		label: string;
	};
	/** SHA-256 の base64url */
	recoveryCodeHashes: string[];
	session: {
		tokenHash: string;
		id: string;
		userAgentSummary: string;
		expiresAt: string;
		absoluteExpiresAt: string;
	};
	challenge: {
		challengeHash: string;
		expiresAt: string;
	};
	nowIso: string;
	/**
	 * IP 別の登録数の上限（api.md 7章: 5件/日）。指定すると、上限に達している場合は users への
	 * INSERT が 0 行になり（墓標と同じ仕組みで）batch 全体が失敗する。成功時は同じ batch で加算する。
	 */
	signupLimit?: { subject: string; windowStart: string; limit: number };
}

export type RegistrationResult =
	| { ok: true }
	/** 使用中または削除済みのユーザーネーム（区別しない） */
	| { ok: false; reason: "username_unavailable" }
	/** 同じチャレンジが既に使われている */
	| { ok: false; reason: "challenge_reused" }
	/** 既に登録されている credential ID（同じ認証器での二重登録など） */
	| { ok: false; reason: "duplicate_credential" }
	/** IP 別の登録数の上限に達している */
	| { ok: false; reason: "signup_limit" };

export async function insertRegistration(
	db: Db,
	input: RegistrationInput,
): Promise<RegistrationResult> {
	const { user, passkey, session, challenge, nowIso, signupLimit } = input;
	const underSignupLimit = signupLimit
		? sql`AND COALESCE((
				SELECT ${usageCounters.count} FROM ${usageCounters}
				WHERE ${usageCounters.subject} = ${signupLimit.subject}
				  AND ${usageCounters.metric} = 'signup'
				  AND ${usageCounters.windowStart} = ${signupLimit.windowStart}
			), 0) < ${signupLimit.limit}`
		: sql``;

	// 条件つき INSERT。`db.insert().select(sql)` は表の全列をスキーマの定義順に並べた
	// INSERT 文になるので、SELECT も全列をその順に書く（既定値のある列も省略できない）。
	// `db.run(sql)` を引数つきで batch に入れると drizzle-orm 0.45.4 では失敗するため、
	// この形にしている（docs/design/verified-facts.md）。
	const insertUser = db.insert(users).select(sql`
		SELECT
			${user.id},                 -- id
			${user.username},           -- username
			${user.displayName},        -- display_name
			'private',                  -- profile_visibility
			${user.webauthnUserHandle}, -- webauthn_user_handle
			${user.termsVersion},       -- terms_version
			${user.termsAgreedAt},      -- terms_agreed_at
			0,                          -- public_reading_count
			0,                          -- public_finished_count
			0,                          -- readings_total
			${nowIso},                  -- created_at
			${nowIso}                   -- updated_at
		WHERE NOT EXISTS (
			SELECT 1 FROM ${retiredUsernames} WHERE ${retiredUsernames.username} = ${user.username}
		)
		${underSignupLimit}
	`);

	const insertPasskey = db.insert(passkeys).values({
		id: passkey.id,
		userId: user.id,
		credentialId: passkey.credentialId,
		publicKey: passkey.publicKey,
		counter: passkey.counter,
		transports: passkey.transports,
		deviceType: passkey.deviceType,
		backedUp: passkey.backedUp,
		label: passkey.label,
		createdAt: nowIso,
	});

	const insertRecoveryCodes = db.insert(recoveryCodes).values(
		input.recoveryCodeHashes.map((codeHash) => ({
			codeHash,
			userId: user.id,
			createdAt: nowIso,
		})),
	);

	const insertSession = db.insert(sessions).values({
		tokenHash: session.tokenHash,
		id: session.id,
		userId: user.id,
		scope: "full",
		authMethod: "passkey",
		authenticatedAt: nowIso,
		userAgentSummary: session.userAgentSummary,
		createdAt: nowIso,
		lastSeenAt: nowIso,
		expiresAt: session.expiresAt,
		absoluteExpiresAt: session.absoluteExpiresAt,
	});

	const insertChallenge = db.insert(consumedChallenges).values({
		challengeHash: challenge.challengeHash,
		expiresAt: challenge.expiresAt,
	});

	try {
		if (signupLimit) {
			await db.batch([
				insertUser,
				incrementCounterStatement(db, signupLimit.subject, "signup", signupLimit.windowStart),
				insertPasskey,
				insertRecoveryCodes,
				insertSession,
				insertChallenge,
			]);
		} else {
			await db.batch([
				insertUser,
				insertPasskey,
				insertRecoveryCodes,
				insertSession,
				insertChallenge,
			]);
		}
		return { ok: true };
	} catch (error) {
		const reason = classifyConstraintError(error);
		if (reason === null) throw error;
		if (reason === "user_not_inserted") {
			// users が 0 行だった。墓標にある名前か、登録数の上限かを見分ける
			if (signupLimit) {
				const count = await readCounter(db, signupLimit.subject, "signup", signupLimit.windowStart);
				if (count >= signupLimit.limit) return { ok: false, reason: "signup_limit" };
			}
			return { ok: false, reason: "username_unavailable" };
		}
		return { ok: false, reason };
	}
}

/**
 * batch の失敗が「想定している制約違反」かどうかを、D1 のエラーメッセージから判定する。
 * 想定外の失敗（user handle や ID の衝突、DB の障害など）は null を返し、呼び出し側が投げ直す。
 */
function classifyConstraintError(
	error: unknown,
):
	| "username_unavailable"
	| "challenge_reused"
	| "duplicate_credential"
	| "user_not_inserted"
	| null {
	const message = collectErrorMessages(error);
	if (message.includes("UNIQUE constraint failed: users.username")) return "username_unavailable";
	// users が 0 行 → パスキーの外部キー違反
	if (message.includes("FOREIGN KEY constraint failed")) return "user_not_inserted";
	if (message.includes("consumed_challenges.challenge_hash")) return "challenge_reused";
	if (message.includes("UNIQUE constraint failed: passkeys.credential_id"))
		return "duplicate_credential";
	return null;
}
