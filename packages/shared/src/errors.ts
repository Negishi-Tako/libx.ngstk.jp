import "./zod-config";
import { z } from "zod";

/**
 * エラーコードと HTTP ステータスの対応（api.md 5.6）。
 */
export const ERROR_STATUS = {
	bad_request: 400,
	invalid_cursor: 400,
	unauthenticated: 401,
	authentication_failed: 401,
	reauth_required: 403,
	origin_mismatch: 403,
	recovery_scope: 403,
	not_found: 404,
	username_unavailable: 409,
	already_reading: 409,
	last_credential: 409,
	reading_limit_reached: 409,
	book_limit_reached: 409,
	passkey_limit_reached: 409,
	payload_too_large: 413,
	unsupported_media_type: 415,
	validation_failed: 422,
	rate_limited: 429,
	internal: 500,
	upstream_unavailable: 502,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;
export type ErrorStatus = (typeof ERROR_STATUS)[ErrorCode];

export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

/** 画面にそのまま出せる既定の文言。詳細な理由は返さない。 */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
	bad_request: "リクエストの形式が正しくありません",
	invalid_cursor: "ページ指定が正しくありません",
	unauthenticated: "ログインが必要です",
	authentication_failed: "認証に失敗しました",
	reauth_required: "この操作には再認証が必要です",
	origin_mismatch: "このリクエストは受け付けられません",
	recovery_scope: "復旧用のログインではこの操作はできません",
	not_found: "見つかりません",
	username_unavailable: "このユーザーネームは使用できません",
	already_reading: "この本はすでに読書中です",
	last_credential: "最後のパスキーは削除できません",
	reading_limit_reached: "読書記録の上限に達しています",
	book_limit_reached: "手入力した本の上限に達しています",
	passkey_limit_reached: "パスキーの上限に達しています",
	payload_too_large: "リクエストが大きすぎます",
	unsupported_media_type: "Content-Type が正しくありません",
	validation_failed: "入力内容に誤りがあります",
	rate_limited: "リクエストが多すぎます。しばらくしてからやり直してください",
	internal: "サーバーでエラーが発生しました",
	upstream_unavailable: "書誌情報の取得に失敗しました",
};

export const errorFieldSchema = z.object({
	path: z.string(),
	code: z.string(),
});
export type ErrorField = z.infer<typeof errorFieldSchema>;

/** エラー応答の本文。`request_id` などリクエストごとに変わる値は入れない（api.md 5.6）。 */
export const errorBodySchema = z.object({
	error: z.object({
		code: z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]),
		message: z.string(),
		fields: z.array(errorFieldSchema).exactOptional(),
	}),
});
export type ErrorBody = z.infer<typeof errorBodySchema>;

export function buildErrorBody(code: ErrorCode, fields?: ErrorField[]): ErrorBody {
	return {
		error: {
			code,
			message: ERROR_MESSAGES[code],
			...(fields && fields.length > 0 ? { fields } : {}),
		},
	};
}
