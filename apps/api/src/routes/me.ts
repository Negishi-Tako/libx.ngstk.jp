import type {
	AddPasskeyVerifyResponse,
	ExportResponse,
	MeResponse,
	PasskeyItem,
	PasskeyListResponse,
	RecoveryCodesResponse,
	SessionListResponse,
} from "@libx/shared";
import {
	addPasskeyVerifyRequestSchema,
	deleteMeRequestSchema,
	emptyBodySchema,
	idParamSchema,
	LIMITS,
	updateMeRequestSchema,
	updatePasskeyRequestSchema,
} from "@libx/shared";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import { generateRegistrationOptions } from "@simplewebauthn/server";
import { Hono } from "hono";
import type { Db } from "../db/client";
import { getDb } from "../db/client";
import type { AppEnv } from "../env";
import { summarizeUserAgent } from "../lib/client";
import { clearFlowCookieOnVerify, consumeFlowCookie, issueFlowCookie } from "../lib/flow-cookie";
import { sha256Base64Url } from "../lib/hash";
import { jsonError, jsonOf } from "../lib/http-error";
import { uuidv7 } from "../lib/random";
import { now, nowIso, toIso } from "../lib/time";
import { rateLimitByUser } from "../middleware/rate-limit";
import { requireRecentAuth, requireRecentAuthUnlessRecovery } from "../middleware/reauth";
import type { SessionContext } from "../middleware/session";
import { requireSession } from "../middleware/session";
import { validate } from "../middleware/validate";
import { recordPasskeyAddition } from "../repo/auth-writes";
import type { PasskeyRow } from "../repo/passkeys";
import {
	countPasskeys,
	countUnusedRecoveryCodes,
	deletePasskeyUnlessLast,
	findOwnPasskey,
	listPasskeys,
	renamePasskey,
	replaceRecoveryCodes,
} from "../repo/passkeys";
import { deleteOtherSessions, deleteSessionById, listActiveSessions } from "../repo/sessions";
import { countOwnReadings, findUserById, updateUserProfile } from "../repo/users";
import { deleteAccount } from "../services/account-deletion";
import { buildExport } from "../services/export";
import { generateRecoveryCodes } from "../services/recovery-codes";
import {
	clearSessionCookie,
	KEEP_SESSIONS,
	newSession,
	setSessionCookie,
} from "../services/session-issue";
import { verifyRegistration } from "../services/webauthn";

function toPasskeyItem(row: PasskeyRow): PasskeyItem {
	return {
		id: row.id,
		label: row.label,
		created_at: row.createdAt,
		last_used_at: row.lastUsedAt,
		backed_up: row.backedUp,
	};
}

async function buildMe(db: Db, session: SessionContext): Promise<MeResponse | null> {
	const user = await findUserById(db, session.userId);
	if (user === null) return null;
	const [passkeyCount, recoveryCodesRemaining, counts] = await Promise.all([
		countPasskeys(db, user.id),
		countUnusedRecoveryCodes(db, user.id),
		countOwnReadings(db, user.id),
	]);
	return {
		username: user.username,
		display_name: user.displayName,
		profile_visibility: user.profileVisibility,
		session_scope: session.scope,
		passkey_count: passkeyCount,
		recovery_codes_remaining: recoveryCodesRemaining,
		counts: { reading: counts.reading, finished: counts.finished, total: user.readingsTotal },
	};
}

/**
 * 自分のアカウント（api.md 5.2）。`/api/v1/me` に載る。
 *
 * - 復旧セッションで呼べるのは `allowRecovery: true` を付けた3つ（と /auth/logout）だけ
 * - 「要(再)」のルートには `requireRecentAuth` を付ける
 * - すべてのクエリに `user_id = 現在のユーザー` を含める。他人の ID は 404（api.md 4.2 V8）
 */
export const meRoutes = new Hono<AppEnv>()
	// 認証: 要 または 復旧
	.get("/", requireSession({ allowRecovery: true }), async (c) => {
		const me = await buildMe(getDb(c.env.DB), c.var.session);
		if (me === null) return jsonError(c, "unauthenticated");
		return jsonOf<MeResponse>(c, me);
	})
	// 認証: 要
	.patch(
		"/",
		requireSession(),
		rateLimitByUser("RL_WRITE"),
		validate("json", updateMeRequestSchema),
		async (c) => {
			const input = c.req.valid("json");
			const db = getDb(c.env.DB);
			await updateUserProfile(
				db,
				c.var.session.userId,
				{
					...(input.display_name !== undefined ? { displayName: input.display_name } : {}),
					...(input.profile_visibility !== undefined
						? { profileVisibility: input.profile_visibility }
						: {}),
				},
				nowIso(),
			);
			const me = await buildMe(db, c.var.session);
			if (me === null) return jsonError(c, "unauthenticated");
			return jsonOf<MeResponse>(c, me);
		},
	)
	// 認証: 要(再)。ユーザーネームの入力による確認が必要（architecture.md 7.5）
	.delete(
		"/",
		requireSession(),
		requireRecentAuth,
		validate("json", deleteMeRequestSchema),
		async (c) => {
			const db = getDb(c.env.DB);
			const user = await findUserById(db, c.var.session.userId);
			if (user === null) return jsonError(c, "unauthenticated");
			if (c.req.valid("json").confirm_username.trim().toLowerCase() !== user.username) {
				return jsonError(c, "validation_failed", [{ path: "confirm_username", code: "mismatch" }]);
			}
			await deleteAccount(db, user);
			clearSessionCookie(c);
			return c.body(null, 204);
		},
	)
	// 認証: 要
	.get("/export", requireSession(), async (c) => {
		const data = await buildExport(getDb(c.env.DB), c.var.session.userId, nowIso());
		if (data === null) return jsonError(c, "unauthenticated");
		return jsonOf<ExportResponse>(c, data);
	})

	// 認証: 要 または 復旧
	.get("/passkeys", requireSession({ allowRecovery: true }), async (c) => {
		const rows = await listPasskeys(getDb(c.env.DB), c.var.session.userId);
		return jsonOf<PasskeyListResponse>(c, { items: rows.map(toPasskeyItem) });
	})
	// 認証: 通常セッションは 要(再)、復旧セッションはそのまま可。フロー Cookie（add、ユーザー ID とセッション ID 入り）
	.post(
		"/passkeys/options",
		requireSession({ allowRecovery: true }),
		requireRecentAuthUnlessRecovery,
		rateLimitByUser("RL_WRITE"),
		validate("json", emptyBodySchema),
		async (c) => {
			const session = c.var.session;
			const db = getDb(c.env.DB);
			const user = await findUserById(db, session.userId);
			if (user === null) return jsonError(c, "unauthenticated");
			const existing = await listPasskeys(db, user.id);
			const userHandle = base64UrlHandle(user.webauthnUserHandle);
			if (userHandle === null) return jsonError(c, "internal");
			const options = await generateRegistrationOptions({
				rpName: c.env.RP_NAME,
				rpID: c.env.RP_ID,
				userName: user.username,
				userDisplayName: user.displayName,
				userID: userHandle,
				attestationType: "none",
				excludeCredentials: existing.map((passkey) => ({ id: passkey.credentialId })),
				authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
			});
			await issueFlowCookie<"add">(
				c,
				c.env.FLOW_SIGNING_KEY,
				{ kind: "add", challenge: options.challenge, userId: user.id, sessionId: session.id },
				now(),
			);
			return jsonOf<PublicKeyCredentialCreationOptionsJSON>(c, options);
		},
	)
	// 認証: (要(再) または 復旧) + フロー。復旧セッションの場合は通常セッションを発行し直す
	.post(
		"/passkeys/verify",
		clearFlowCookieOnVerify,
		requireSession({ allowRecovery: true }),
		requireRecentAuthUnlessRecovery,
		rateLimitByUser("RL_WRITE"),
		validate("json", addPasskeyVerifyRequestSchema),
		async (c) => {
			const current = now();
			const session = c.var.session;
			const flow = await consumeFlowCookie(c, c.env.FLOW_SIGNING_KEY, "add", current);
			if (flow === null) return jsonError(c, "authentication_failed");
			// Cookie の中のユーザー ID・セッション ID が、現在のセッションと一致すること
			if (flow.userId !== session.userId || flow.sessionId !== session.id) {
				return jsonError(c, "authentication_failed");
			}

			const input = c.req.valid("json");
			const verified = await verifyRegistration(c.env, {
				response: input.response,
				expectedChallenge: flow.challenge,
				requireUserVerification: false,
			});
			if (verified === null) return jsonError(c, "authentication_failed");

			const nowIsoValue = toIso(current);
			const passkey = {
				id: uuidv7(current.getTime()),
				userId: session.userId,
				credentialId: verified.credentialId,
				publicKey: verified.publicKey,
				counter: verified.counter,
				transports: verified.transports,
				deviceType: verified.deviceType,
				backedUp: verified.backedUp,
				label: input.label,
				createdAt: nowIsoValue,
				lastUsedAt: null,
			};
			// 復旧セッションからの追加は昇格: 復旧セッションを消し、通常セッションを新しく発行する
			const promoted =
				session.scope === "recovery"
					? await newSession("full", summarizeUserAgent(c.req.header("User-Agent")), current)
					: null;
			const outcome = await recordPasskeyAddition(getDb(c.env.DB), {
				challenge: {
					challengeHash: await sha256Base64Url(flow.challenge),
					expiresAt: toIso(new Date(flow.exp * 1000)),
				},
				passkey,
				limit: LIMITS.passkeysPerUser,
				...(promoted
					? {
							promote: {
								recoveryTokenHash: session.tokenHash,
								keepSessions: KEEP_SESSIONS,
								session: {
									...promoted.values,
									userId: session.userId,
									scope: "full" as const,
									// 昇格のきっかけはパスキーの追加（新しいパスキーの所持を確かめている）
									authMethod: "passkey" as const,
								},
							},
						}
					: {}),
			});
			if (outcome === "limit_reached") return jsonError(c, "passkey_limit_reached");
			if (outcome !== "ok") return jsonError(c, "authentication_failed");

			if (promoted) setSessionCookie(c, promoted);
			return jsonOf<AddPasskeyVerifyResponse, 201>(c, { passkey: toPasskeyItem(passkey) }, 201);
		},
	)
	// 認証: 要
	.patch(
		"/passkeys/:id",
		requireSession(),
		rateLimitByUser("RL_WRITE"),
		validate("param", idParamSchema),
		validate("json", updatePasskeyRequestSchema),
		async (c) => {
			const row = await renamePasskey(
				getDb(c.env.DB),
				c.var.session.userId,
				c.req.valid("param").id,
				c.req.valid("json").label,
			);
			if (row === null) return jsonError(c, "not_found");
			return jsonOf<PasskeyItem>(c, toPasskeyItem(row));
		},
	)
	// 認証: 要(再)。最後の1つなら 409 last_credential
	.delete(
		"/passkeys/:id",
		requireSession(),
		requireRecentAuth,
		rateLimitByUser("RL_WRITE"),
		validate("param", idParamSchema),
		async (c) => {
			const db = getDb(c.env.DB);
			const { id } = c.req.valid("param");
			const deleted = await deletePasskeyUnlessLast(db, c.var.session.userId, id);
			if (deleted === 0) {
				// 自分のパスキーが残っているなら「最後の1つ」、無ければ存在しない（他人のものを含む）
				const own = await findOwnPasskey(db, c.var.session.userId, id);
				return jsonError(c, own === null ? "not_found" : "last_credential");
			}
			return c.body(null, 204);
		},
	)

	// 認証: 要(再)。既存を無効化して再発行
	.post(
		"/recovery-codes",
		requireSession(),
		requireRecentAuth,
		rateLimitByUser("RL_WRITE"),
		validate("json", emptyBodySchema),
		async (c) => {
			const recovery = await generateRecoveryCodes();
			await replaceRecoveryCodes(getDb(c.env.DB), c.var.session.userId, recovery.hashes, nowIso());
			return jsonOf<RecoveryCodesResponse>(c, { recovery_codes: recovery.codes });
		},
	)

	// 認証: 要
	.get("/sessions", requireSession(), async (c) => {
		const rows = await listActiveSessions(getDb(c.env.DB), c.var.session.userId, nowIso());
		return jsonOf<SessionListResponse>(c, {
			items: rows.map((row) => ({
				id: row.id,
				current: row.tokenHash === c.var.session.tokenHash,
				auth_method: row.authMethod,
				user_agent_summary: row.userAgentSummary,
				created_at: row.createdAt,
				last_seen_at: row.lastSeenAt,
			})),
		});
	})
	// 認証: 要。現在のセッション以外をすべて失効
	.delete("/sessions", requireSession(), rateLimitByUser("RL_WRITE"), async (c) => {
		await deleteOtherSessions(getDb(c.env.DB), c.var.session.userId, c.var.session.tokenHash);
		return c.body(null, 204);
	})
	// 認証: 要。個別失効（自分のセッションだけ。他人の ID は 404）
	.delete(
		"/sessions/:id",
		requireSession(),
		rateLimitByUser("RL_WRITE"),
		validate("param", idParamSchema),
		async (c) => {
			const { id } = c.req.valid("param");
			const deleted = await deleteSessionById(getDb(c.env.DB), c.var.session.userId, id);
			if (deleted === 0) return jsonError(c, "not_found");
			if (id === c.var.session.id) clearSessionCookie(c);
			return c.body(null, 204);
		},
	);

function base64UrlHandle(value: string): Uint8Array<ArrayBuffer> | null {
	try {
		const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		return null;
	}
}
