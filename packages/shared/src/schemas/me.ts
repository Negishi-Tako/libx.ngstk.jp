import { z } from "zod";
import { recoveryCodesSchema } from "./auth";
import { bookSourceSchema } from "./books";
import {
	authMethodSchema,
	dateSchema,
	displayNameSchema,
	idSchema,
	passkeyLabelSchema,
	readingStatusSchema,
	sessionScopeSchema,
	timestampSchema,
	visibilitySchema,
} from "./common";
import { registrationResponseSchema } from "./webauthn";

// GET /me
export const meResponseSchema = z.object({
	username: z.string(),
	display_name: z.string(),
	profile_visibility: visibilitySchema,
	session_scope: sessionScopeSchema,
	passkey_count: z.number().int(),
	recovery_codes_remaining: z.number().int(),
	/** 本人用の件数（非公開の記録を含む）。 */
	counts: z.object({
		reading: z.number().int(),
		finished: z.number().int(),
		total: z.number().int(),
	}),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

// PATCH /me
export const updateMeRequestSchema = z
	.object({
		display_name: displayNameSchema.exactOptional(),
		profile_visibility: visibilitySchema.exactOptional(),
	})
	.check((ctx) => {
		if (ctx.value.display_name === undefined && ctx.value.profile_visibility === undefined) {
			ctx.issues.push({ code: "custom", message: "empty", input: ctx.value });
		}
	});
export type UpdateMeRequest = z.input<typeof updateMeRequestSchema>;

// DELETE /me
export const deleteMeRequestSchema = z.object({
	confirm_username: z.string().min(1).max(64),
});
export type DeleteMeRequest = z.input<typeof deleteMeRequestSchema>;

// パスキー
export const passkeyItemSchema = z.object({
	id: idSchema,
	label: z.string(),
	created_at: timestampSchema,
	last_used_at: timestampSchema.nullable(),
	backed_up: z.boolean(),
});
export type PasskeyItem = z.infer<typeof passkeyItemSchema>;

export const passkeyListResponseSchema = z.object({ items: z.array(passkeyItemSchema) });
export type PasskeyListResponse = z.infer<typeof passkeyListResponseSchema>;

// POST /me/passkeys/verify
export const addPasskeyVerifyRequestSchema = z.object({
	label: passkeyLabelSchema,
	response: registrationResponseSchema,
});
export type AddPasskeyVerifyRequest = z.input<typeof addPasskeyVerifyRequestSchema>;

export const addPasskeyVerifyResponseSchema = z.object({ passkey: passkeyItemSchema });
export type AddPasskeyVerifyResponse = z.infer<typeof addPasskeyVerifyResponseSchema>;

// PATCH /me/passkeys/{id}
export const updatePasskeyRequestSchema = z.object({ label: passkeyLabelSchema });
export type UpdatePasskeyRequest = z.input<typeof updatePasskeyRequestSchema>;

// POST /me/recovery-codes
export const recoveryCodesResponseSchema = z.object({ recovery_codes: recoveryCodesSchema });
export type RecoveryCodesResponse = z.infer<typeof recoveryCodesResponseSchema>;

// セッション
export const sessionItemSchema = z.object({
	id: idSchema,
	current: z.boolean(),
	auth_method: authMethodSchema,
	user_agent_summary: z.string(),
	created_at: timestampSchema,
	last_seen_at: timestampSchema,
});
export type SessionItem = z.infer<typeof sessionItemSchema>;

export const sessionListResponseSchema = z.object({ items: z.array(sessionItemSchema) });
export type SessionListResponse = z.infer<typeof sessionListResponseSchema>;

// GET /me/export
/**
 * 本人が入力した値と表示用の値だけ（api.md 4.2 V10）。
 * ハッシュ、公開鍵、credential ID、トークン、内部 ID は含めない。
 */
export const exportResponseSchema = z.strictObject({
	exported_at: timestampSchema,
	user: z.strictObject({
		username: z.string(),
		display_name: z.string(),
		profile_visibility: visibilitySchema,
		terms_version: z.string(),
		terms_agreed_at: timestampSchema,
		created_at: timestampSchema,
	}),
	passkeys: z.array(
		z.strictObject({
			label: z.string(),
			created_at: timestampSchema,
			last_used_at: timestampSchema.nullable(),
		}),
	),
	readings: z.array(
		z.strictObject({
			book: z.strictObject({
				isbn13: z.string().exactOptional(),
				title: z.string(),
				authors: z.array(z.string()),
				publisher: z.string(),
				published_on: z.string(),
				source: bookSourceSchema,
			}),
			status: readingStatusSchema,
			visibility: visibilitySchema,
			started_on: dateSchema.exactOptional(),
			finished_on: dateSchema.exactOptional(),
			created_at: timestampSchema,
			updated_at: timestampSchema,
		}),
	),
	/** 記録に使っていないものを含む、手入力した本。 */
	manual_books: z.array(
		z.strictObject({
			title: z.string(),
			authors: z.array(z.string()),
			created_at: timestampSchema,
		}),
	),
});
export type ExportResponse = z.infer<typeof exportResponseSchema>;
