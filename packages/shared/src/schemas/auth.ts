import { z } from "zod";
import { LIMITS } from "../constants";
import { displayNameSchema, sessionScopeSchema, usernameSchema, visibilitySchema } from "./common";
import { authenticationResponseSchema, registrationResponseSchema } from "./webauthn";

/** ログイン・登録・復旧の応答に入る、本人の基本情報。 */
export const authUserSchema = z.object({
	username: z.string(),
	display_name: z.string(),
	profile_visibility: visibilitySchema,
	session_scope: sessionScopeSchema,
});
export type AuthUser = z.infer<typeof authUserSchema>;

// GET /auth/username-available
/** 形の検証はハンドラが checkUsername で行い、`reason` として返す（422 にしない）。 */
export const usernameAvailableQuerySchema = z.object({ username: z.string().max(64) });
export const usernameAvailableResponseSchema = z.object({
	available: z.boolean(),
	/** `unavailable` は使用中と削除済みを区別しない。 */
	reason: z.enum(["invalid", "reserved", "unavailable"]).exactOptional(),
});
export type UsernameAvailableResponse = z.infer<typeof usernameAvailableResponseSchema>;

// POST /auth/passkey/register/options
export const registerOptionsRequestSchema = z.object({
	username: usernameSchema,
	display_name: displayNameSchema,
	terms_version: z.string().min(1).max(32),
	turnstile_token: z.string().min(1).max(2048),
});
export type RegisterOptionsRequest = z.input<typeof registerOptionsRequestSchema>;

// POST /auth/passkey/register/verify
export const registerVerifyRequestSchema = z.object({ response: registrationResponseSchema });
export type RegisterVerifyRequest = z.input<typeof registerVerifyRequestSchema>;

export const recoveryCodesSchema = z.array(z.string()).length(LIMITS.recoveryCodeCount);

export const registerVerifyResponseSchema = z.object({
	user: authUserSchema,
	/** この応答でのみ返す。 */
	recovery_codes: recoveryCodesSchema,
});
export type RegisterVerifyResponse = z.infer<typeof registerVerifyResponseSchema>;

// POST /auth/passkey/login/verify、POST /auth/reauth/verify
export const assertionVerifyRequestSchema = z.object({ response: authenticationResponseSchema });
export type AssertionVerifyRequest = z.input<typeof assertionVerifyRequestSchema>;

export const authUserResponseSchema = z.object({ user: authUserSchema });
export type AuthUserResponse = z.infer<typeof authUserResponseSchema>;

// POST /auth/recovery
export const recoveryRequestSchema = z.object({
	recovery_code: z.string().min(1).max(128),
});
export type RecoveryRequest = z.input<typeof recoveryRequestSchema>;

// GET /auth/config（画面が認証のフローを始めるのに要る公開の設定値）
export const authConfigResponseSchema = z.object({
	/** Turnstile のサイトキー（公開値）。ウィジェットには action: "register" を設定する */
	turnstile_site_key: z.string(),
	/** 現在の利用規約の版。登録時に terms_version として送る */
	terms_version: z.string(),
});
export type AuthConfigResponse = z.infer<typeof authConfigResponseSchema>;
