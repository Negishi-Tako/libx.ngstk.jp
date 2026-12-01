import "../zod-config";
import { z } from "zod";
import { LIMITS } from "../constants";
import { CURSOR_MAX_LENGTH } from "../cursor";
import type { TextCheck } from "../text";
import {
	checkBookAuthor,
	checkBookTitle,
	checkDisplayName,
	checkPasskeyLabel,
	RAW_TEXT_MAX,
} from "../text";
import { checkUsername } from "../username";

/**
 * 規則の検証関数を zod スキーマにする。失敗理由（`reserved`、`forbidden_word` など）は
 * issue の message に入れ、サーバーがエラー応答の `fields[].code` として返す。
 */
function checkedText(check: (raw: string) => TextCheck) {
	return z
		.string()
		.max(RAW_TEXT_MAX, "too_long")
		.transform((raw, ctx) => {
			const result = check(raw);
			if (!result.ok) {
				ctx.issues.push({ code: "custom", message: result.reason, input: raw });
				return z.NEVER;
			}
			return result.value;
		});
}

/** ユーザーネーム（小文字に正規化して返す）。 */
export const usernameSchema = z
	.string()
	.max(64, "invalid")
	.transform((raw, ctx) => {
		const result = checkUsername(raw);
		if (!result.ok) {
			ctx.issues.push({ code: "custom", message: result.reason, input: raw });
			return z.NEVER;
		}
		return result.username;
	});

export const displayNameSchema = checkedText(checkDisplayName);
export const passkeyLabelSchema = checkedText(checkPasskeyLabel);
export const bookTitleSchema = checkedText(checkBookTitle);
export const bookAuthorSchema = checkedText(checkBookAuthor);

export const visibilitySchema = z.enum(["public", "private"]);
export type Visibility = z.infer<typeof visibilitySchema>;

export const readingStatusSchema = z.enum(["reading", "finished"]);
export type ReadingStatus = z.infer<typeof readingStatusSchema>;

export const sessionScopeSchema = z.enum(["full", "recovery"]);
export type SessionScope = z.infer<typeof sessionScopeSchema>;

export const authMethodSchema = z.enum(["passkey", "recovery_code"]);
export type AuthMethod = z.infer<typeof authMethodSchema>;

/** 開始日・読了日（YYYY-MM-DD。実在する日付のみ。1900-01-01 から明日まで）。 */
export const DATE_MIN = "1900-01-01";

/** 受け付ける日付の上限: UTC の明日（利用者の地域の「今日」が UTC より1日進んでいる場合を見込む）。 */
export function maxAcceptedDate(now: Date = new Date()): string {
	return new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export const dateSchema = z.iso.date().check((ctx) => {
	// 範囲: 1900-01-01 〜 明日。遠い未来の日付で本棚の先頭に固定されるのを防ぐ
	if (ctx.value < DATE_MIN || ctx.value > maxAcceptedDate()) {
		ctx.issues.push({ code: "custom", message: "out_of_range", input: ctx.value });
	}
});
/** タイムスタンプ（RFC 3339 UTC）。 */
export const timestampSchema = z.iso.datetime();
/** ID（UUIDv7 の文字列）。 */
export const idSchema = z.uuid();

/** パスの `{id}`。 */
export const idParamSchema = z.object({ id: idSchema });
/** パスの `{username}`（公開系）。規則に合わないものは不存在と同じ扱いにするため、ここでは形だけ見る。 */
export const usernameParamSchema = z.object({ username: z.string().min(1).max(64) });

/** カーソルは不透明な文字列として受け取り、ハンドラが decodeCursor して不正なら `400 invalid_cursor` にする。 */
export const cursorSchema = z.string().min(1).max(CURSOR_MAX_LENGTH);

export const pageLimitSchema = z.coerce
	.number()
	.int()
	.min(1)
	.max(LIMITS.pageSizeMax)
	.default(LIMITS.pageSizeDefault);

/** 本文なしの POST が送る `{}`。 */
export const emptyBodySchema = z.object({});
