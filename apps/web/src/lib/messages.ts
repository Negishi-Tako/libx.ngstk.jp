import type { TextRejection, UsernameRejection } from "@libx/shared";
import { LIMITS, USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH } from "@libx/shared";
import type { ApiError } from "../api/call";

export const USERNAME_HINT = `半角の英小文字・数字・アンダースコア（_）で ${USERNAME_MIN_LENGTH}〜${USERNAME_MAX_LENGTH} 文字。先頭は英数字。あとから変更できません。`;

export function usernameMessage(reason: UsernameRejection | "unavailable"): string {
	switch (reason) {
		case "invalid":
			return `${USERNAME_MIN_LENGTH}〜${USERNAME_MAX_LENGTH} 文字の半角英数字とアンダースコアで入力してください（先頭は英数字。数字だけの名前は使えません）`;
		case "reserved":
		case "unavailable":
			return "このユーザーネームは使用できません";
	}
}

export function textMessage(reason: TextRejection, label: string, max: number): string {
	switch (reason) {
		case "empty":
			return `${label}を入力してください`;
		case "too_long":
			return `${label}は ${max} 文字以内で入力してください`;
		case "forbidden_character":
			return `${label}に使えない文字（改行や制御文字など）が含まれています`;
		case "forbidden_word":
			return `${label}に使えない語（運営・公式を名乗る語など）が含まれています`;
	}
}

export const displayNameMessage = (reason: TextRejection) =>
	textMessage(reason, "表示名", LIMITS.displayNameMax);
export const passkeyLabelMessage = (reason: TextRejection) =>
	textMessage(reason, "名前", LIMITS.passkeyLabelMax);
export const bookTitleMessage = (reason: TextRejection) =>
	textMessage(reason, "題名", LIMITS.bookTitleMax);
export const bookAuthorMessage = (reason: TextRejection) =>
	textMessage(reason, "著者", LIMITS.bookAuthorMax);

/** `422 validation_failed` の `fields` から、あるパスの理由コードを取り出す。 */
export function fieldCode(error: unknown, path: string): string | undefined {
	const fields = (error as ApiError | null)?.fields;
	if (!Array.isArray(fields)) return undefined;
	return fields.find((field) => field.path === path || field.path.startsWith(`${path}.`))?.code;
}

const TEXT_REASONS: readonly string[] = [
	"empty",
	"too_long",
	"forbidden_character",
	"forbidden_word",
];

export function isTextRejection(code: string | undefined): code is TextRejection {
	return code !== undefined && TEXT_REASONS.includes(code);
}
