import type {
	AuthConfigResponse,
	AuthUser,
	AuthUserResponse,
	RegisterVerifyResponse,
	UsernameAvailableResponse,
} from "@libx/shared";
import {
	assertionVerifyRequestSchema,
	base64UrlToBytes,
	CURRENT_TERMS_VERSION,
	checkDisplayName,
	checkUsername,
	emptyBodySchema,
	LIMITS,
	recoveryRequestSchema,
	registerOptionsRequestSchema,
	registerVerifyRequestSchema,
	usernameAvailableQuerySchema,
} from "@libx/shared";
import type {
	PublicKeyCredentialCreationOptionsJSON,
	PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import { generateAuthenticationOptions, generateRegistrationOptions } from "@simplewebauthn/server";
import { Hono } from "hono";
import { getDb } from "../db/client";
import type { AppEnv } from "../env";
import { clientRateLimitKey, summarizeUserAgent } from "../lib/client";
import { clearFlowCookieOnVerify, consumeFlowCookie, issueFlowCookie } from "../lib/flow-cookie";
import { sha256Base64Url } from "../lib/hash";
import { hmacSha256Base64Url } from "../lib/hmac";
import { jsonError, jsonOf } from "../lib/http-error";
import { randomBytes, uuidv7 } from "../lib/random";
import { now, toIso, utcDate } from "../lib/time";
import { rateLimitByIp } from "../middleware/rate-limit";
import { requireSession } from "../middleware/session";
import { validate } from "../middleware/validate";
import { recordLogin, recordReauth, redeemRecoveryCode } from "../repo/auth-writes";
import { findOwnPasskeyByCredentialId, findPasskeyWithOwner, listPasskeys } from "../repo/passkeys";
import { insertRegistration } from "../repo/registration";
import { deleteSessionByTokenHash, findActiveSession } from "../repo/sessions";
import type { UserRow } from "../repo/users";
import { findUserById, isUsernameUnavailable } from "../repo/users";
import {
	generateRecoveryCodes,
	hashRecoveryCode,
	normalizeRecoveryCode,
} from "../services/recovery-codes";
import {
	clearSessionCookie,
	KEEP_SESSIONS,
	newSession,
	setSessionCookie,
} from "../services/session-issue";
import { verifyTurnstile } from "../services/turnstile";
import { verifyAuthentication, verifyRegistration } from "../services/webauthn";

function toAuthUser(user: UserRow, scope: "full" | "recovery"): AuthUser {
	return {
		username: user.username,
		display_name: user.displayName,
		profile_visibility: user.profileVisibility,
		session_scope: scope,
	};
}

/** フロー Cookie の exp（UNIX 秒）を、consumed_challenges.expires_at の形にする。 */
function expToIso(exp: number): string {
	return toIso(new Date(exp * 1000));
}

/** 次の UTC 0時までの秒数（日次の上限の Retry-After）。 */
function secondsUntilNextUtcDay(date: Date): number {
	const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
	return Math.max(1, Math.ceil((next - date.getTime()) / 1000));
}

/**
 * 認証（api.md 5.1）。`/api/v1/auth` に載る。
 *
 * - Origin・Content-Type・16KB の検査は privateApp 全体に掛かっている（ここには書かない）
 * - フロー Cookie を読むのは各 verify だけ。verify の後は成否にかかわらず消す（consumeFlowCookie）
 * - 認証の失敗は理由を区別せず `401 authentication_failed`
 * - 匿名で呼べるルートは、認証器の署名（または有効な復旧コード）を確かめるまで D1 に書かない
 */
export const authRoutes = new Hono<AppEnv>()
	// 認証: 不要。公開の設定値（Turnstile のサイトキー、規約の版）。D1 に触れない
	.get("/config", (c) =>
		jsonOf<AuthConfigResponse>(c, {
			turnstile_site_key: c.env.TURNSTILE_SITE_KEY,
			terms_version: CURRENT_TERMS_VERSION,
		}),
	)
	// 認証: 不要。D1 は読み取りのみ
	.get(
		"/username-available",
		rateLimitByIp("RL_USERNAME"),
		validate("query", usernameAvailableQuerySchema),
		async (c) => {
			const check = checkUsername(c.req.valid("query").username);
			if (!check.ok) {
				return jsonOf<UsernameAvailableResponse, 200>(
					c,
					{ available: false, reason: check.reason },
					200,
				);
			}
			// 使用中と削除済みを区別しない
			if (await isUsernameUnavailable(getDb(c.env.DB), check.username)) {
				return jsonOf<UsernameAvailableResponse, 200>(
					c,
					{ available: false, reason: "unavailable" },
					200,
				);
			}
			return jsonOf<UsernameAvailableResponse, 200>(c, { available: true }, 200);
		},
	)

	// 認証: 不要。Turnstile を検証し、合格したときだけフロー Cookie（register）を発行。D1 に触れない
	.post(
		"/passkey/register/options",
		rateLimitByIp("RL_REGISTER"),
		validate("json", registerOptionsRequestSchema),
		async (c) => {
			const input = c.req.valid("json");
			if (input.terms_version !== CURRENT_TERMS_VERSION) {
				return jsonError(c, "validation_failed", [{ path: "terms_version", code: "outdated" }]);
			}
			const passed = await verifyTurnstile(
				c.env,
				c.var.external.turnstile,
				input.turnstile_token,
				c.req.header("CF-Connecting-IP") ?? null,
			);
			if (!passed) {
				// 不合格のときはフロー Cookie を発行しない
				return jsonError(c, "validation_failed", [
					{ path: "turnstile_token", code: "turnstile_failed" },
				]);
			}

			const userHandle = randomBytes(32);
			const options = await generateRegistrationOptions({
				rpName: c.env.RP_NAME,
				rpID: c.env.RP_ID,
				userName: input.username,
				userDisplayName: input.display_name,
				userID: userHandle as Uint8Array<ArrayBuffer>,
				attestationType: "none",
				authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
			});
			await issueFlowCookie<"register">(
				c,
				c.env.FLOW_SIGNING_KEY,
				{
					kind: "register",
					challenge: options.challenge,
					username: input.username,
					displayName: input.display_name,
					userHandle: options.user.id,
					termsVersion: input.terms_version,
				},
				now(),
			);
			return jsonOf<PublicKeyCredentialCreationOptionsJSON, 200>(c, options, 200);
		},
	)

	// 認証: フロー。ユーザー作成 + セッション発行。復旧コードはこの応答でのみ返す
	.post(
		"/passkey/register/verify",
		clearFlowCookieOnVerify,
		rateLimitByIp("RL_REGISTER"),
		validate("json", registerVerifyRequestSchema),
		async (c) => {
			const current = now();
			const flow = await consumeFlowCookie(c, c.env.FLOW_SIGNING_KEY, "register", current);
			if (flow === null) return jsonError(c, "authentication_failed");

			// ユーザーネームと表示名は Cookie の中の値を使う（本文の値は使わない）。規則はここでも確かめる
			const username = checkUsername(flow.username);
			const displayName = checkDisplayName(flow.displayName);
			const userHandle = base64UrlToBytes(flow.userHandle);
			if (
				!username.ok ||
				username.username !== flow.username ||
				!displayName.ok ||
				displayName.value !== flow.displayName ||
				userHandle === null ||
				userHandle.length !== 32 ||
				flow.termsVersion !== CURRENT_TERMS_VERSION
			) {
				return jsonError(c, "authentication_failed");
			}

			const verified = await verifyRegistration(c.env, {
				response: c.req.valid("json").response,
				expectedChallenge: flow.challenge,
				requireUserVerification: false,
			});
			if (verified === null) return jsonError(c, "authentication_failed");

			// ここから先が D1 への書き込み（認証器の署名と Turnstile を通過した後だけ）
			const userAgentSummary = summarizeUserAgent(c.req.header("User-Agent"));
			const session = await newSession("full", userAgentSummary, current);
			const recovery = await generateRecoveryCodes();
			const nowIso = toIso(current);
			const windowStart = utcDate(current);
			const ipHash = await hmacSha256Base64Url(
				c.env.IP_HASH_KEY,
				`${windowStart}|${clientRateLimitKey(c)}`,
			);
			const userId = uuidv7(current.getTime());

			const result = await insertRegistration(getDb(c.env.DB), {
				user: {
					id: userId,
					username: username.username,
					displayName: displayName.value,
					webauthnUserHandle: flow.userHandle,
					termsVersion: flow.termsVersion,
					termsAgreedAt: nowIso,
				},
				passkey: {
					id: uuidv7(current.getTime()),
					credentialId: verified.credentialId,
					publicKey: verified.publicKey,
					counter: verified.counter,
					transports: verified.transports,
					deviceType: verified.deviceType,
					backedUp: verified.backedUp,
					label: userAgentSummary.length > 0 ? userAgentSummary : "パスキー",
				},
				recoveryCodeHashes: recovery.hashes,
				session: session.values,
				challenge: {
					challengeHash: await sha256Base64Url(flow.challenge),
					expiresAt: expToIso(flow.exp),
				},
				nowIso,
				signupLimit: {
					subject: `ip:${ipHash}`,
					windowStart,
					limit: LIMITS.signupsPerIpPerDay,
				},
			});
			if (!result.ok) {
				if (result.reason === "username_unavailable") return jsonError(c, "username_unavailable");
				if (result.reason === "signup_limit") {
					const response = jsonError(c, "rate_limited");
					response.headers.set("Retry-After", String(secondsUntilNextUtcDay(current)));
					return response;
				}
				return jsonError(c, "authentication_failed");
			}

			setSessionCookie(c, session);
			return jsonOf<RegisterVerifyResponse, 201>(
				c,
				{
					user: {
						username: username.username,
						display_name: displayName.value,
						profile_visibility: "private",
						session_scope: "full",
					},
					recovery_codes: recovery.codes,
				},
				201,
			);
		},
	)

	// 認証: 不要。フロー Cookie（login）を発行。D1 に触れない
	.post(
		"/passkey/login/options",
		rateLimitByIp("RL_LOGIN"),
		validate("json", emptyBodySchema),
		async (c) => {
			const options = await generateAuthenticationOptions({
				rpID: c.env.RP_ID,
				allowCredentials: [],
				userVerification: "preferred",
			});
			await issueFlowCookie<"login">(
				c,
				c.env.FLOW_SIGNING_KEY,
				{ kind: "login", challenge: options.challenge },
				now(),
			);
			return jsonOf<PublicKeyCredentialRequestOptionsJSON, 200>(c, options, 200);
		},
	)

	// 認証: フロー。セッション発行
	.post(
		"/passkey/login/verify",
		clearFlowCookieOnVerify,
		rateLimitByIp("RL_LOGIN"),
		validate("json", assertionVerifyRequestSchema),
		async (c) => {
			const current = now();
			const flow = await consumeFlowCookie(c, c.env.FLOW_SIGNING_KEY, "login", current);
			if (flow === null) return jsonError(c, "authentication_failed");

			const { response } = c.req.valid("json");
			const db = getDb(c.env.DB);
			const found = await findPasskeyWithOwner(db, response.id);
			if (found === null) return jsonError(c, "authentication_failed");
			// 応答の userHandle が、credential の所有者の user handle と一致すること
			if (
				response.response.userHandle === undefined ||
				response.response.userHandle !== found.user.webauthnUserHandle
			) {
				return jsonError(c, "authentication_failed");
			}

			const verified = await verifyAuthentication(c.env, {
				response,
				expectedChallenge: flow.challenge,
				requireUserVerification: false,
				passkey: found.passkey,
			});
			if (verified === null) return jsonError(c, "authentication_failed");

			const session = await newSession(
				"full",
				summarizeUserAgent(c.req.header("User-Agent")),
				current,
			);
			const outcome = await recordLogin(db, {
				challenge: {
					challengeHash: await sha256Base64Url(flow.challenge),
					expiresAt: expToIso(flow.exp),
				},
				passkeyId: found.passkey.id,
				counter: verified.newCounter,
				session: {
					...session.values,
					userId: found.user.id,
					scope: "full",
					authMethod: "passkey",
				},
				keepSessions: KEEP_SESSIONS,
				nowIso: toIso(current),
			});
			if (outcome !== "ok") return jsonError(c, "authentication_failed");

			setSessionCookie(c, session);
			return jsonOf<AuthUserResponse, 200>(c, { user: toAuthUser(found.user, "full") }, 200);
		},
	)

	// 認証: 要（復旧セッションは不可）。フロー Cookie（reauth、ユーザー ID とセッション ID 入り）
	.post(
		"/reauth/options",
		requireSession(),
		rateLimitByIp("RL_LOGIN"),
		validate("json", emptyBodySchema),
		async (c) => {
			const session = c.var.session;
			// allowCredentials には現在のユーザーのパスキーだけを入れる
			const passkeys = await listPasskeys(getDb(c.env.DB), session.userId);
			const options = await generateAuthenticationOptions({
				rpID: c.env.RP_ID,
				allowCredentials: passkeys.map((passkey) => ({ id: passkey.credentialId })),
				userVerification: "required",
			});
			await issueFlowCookie<"reauth">(
				c,
				c.env.FLOW_SIGNING_KEY,
				{
					kind: "reauth",
					challenge: options.challenge,
					userId: session.userId,
					sessionId: session.id,
				},
				now(),
			);
			return jsonOf<PublicKeyCredentialRequestOptionsJSON, 200>(c, options, 200);
		},
	)

	// 認証: 要 + フロー。現在のセッションの authenticated_at だけを更新する
	.post(
		"/reauth/verify",
		clearFlowCookieOnVerify,
		requireSession(),
		rateLimitByIp("RL_LOGIN"),
		validate("json", assertionVerifyRequestSchema),
		async (c) => {
			const current = now();
			const session = c.var.session;
			const flow = await consumeFlowCookie(c, c.env.FLOW_SIGNING_KEY, "reauth", current);
			if (flow === null) return jsonError(c, "authentication_failed");
			if (flow.userId !== session.userId || flow.sessionId !== session.id) {
				return jsonError(c, "authentication_failed");
			}

			const { response } = c.req.valid("json");
			const db = getDb(c.env.DB);
			// 現在のセッションのユーザーのパスキーだけを受け付ける（別人のパスキーは見つからない扱い）
			const passkey = await findOwnPasskeyByCredentialId(db, session.userId, response.id);
			if (passkey === null) return jsonError(c, "authentication_failed");

			const verified = await verifyAuthentication(c.env, {
				response,
				expectedChallenge: flow.challenge,
				requireUserVerification: true,
				passkey,
			});
			if (verified === null) return jsonError(c, "authentication_failed");

			const outcome = await recordReauth(db, {
				challenge: {
					challengeHash: await sha256Base64Url(flow.challenge),
					expiresAt: expToIso(flow.exp),
				},
				passkeyId: passkey.id,
				counter: verified.newCounter,
				sessionTokenHash: session.tokenHash,
				nowIso: toIso(current),
			});
			if (outcome !== "ok") return jsonError(c, "authentication_failed");
			return c.body(null, 204);
		},
	)

	// 認証: 不要。scope=recovery のセッションを発行（発行から15分固定）。制限は IP 単位のみ
	.post(
		"/recovery",
		rateLimitByIp("RL_RECOVERY"),
		validate("json", recoveryRequestSchema),
		async (c) => {
			const current = now();
			// 失敗の応答は理由によらず同一
			const normalized = normalizeRecoveryCode(c.req.valid("json").recovery_code);
			if (normalized === null) return jsonError(c, "authentication_failed");

			const db = getDb(c.env.DB);
			const session = await newSession(
				"recovery",
				summarizeUserAgent(c.req.header("User-Agent")),
				current,
			);
			const redeemed = await redeemRecoveryCode(db, {
				codeHash: await hashRecoveryCode(normalized),
				session: session.values,
				keepSessions: KEEP_SESSIONS,
				nowIso: toIso(current),
			});
			if (!redeemed) return jsonError(c, "authentication_failed");

			const row = await findActiveSession(db, session.values.tokenHash, toIso(current));
			const user = row ? await findUserById(db, row.userId) : null;
			if (user === null) return jsonError(c, "authentication_failed");

			setSessionCookie(c, session);
			return jsonOf<AuthUserResponse, 200>(c, { user: toAuthUser(user, "recovery") }, 200);
		},
	)

	// 認証: 要 または 復旧
	.post("/logout", requireSession({ allowRecovery: true }), async (c) => {
		await deleteSessionByTokenHash(getDb(c.env.DB), c.var.session.tokenHash);
		clearSessionCookie(c);
		return c.body(null, 204);
	});
