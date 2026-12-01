import { base64UrlToText, textToBase64Url } from "./base64url";

/**
 * ページネーションのカーソル（api.md 6章）。`sort_key` と `id` を base64url にしたもの。
 * 改ざん検知はしない（認可は毎回 WHERE 句で行う）。形式が不正なら null を返し、
 * 呼び出し側が `400 invalid_cursor` にする。
 */
export interface Cursor {
	/** YYYY-MM-DD */
	sortKey: string;
	/** UUID */
	id: string;
}

const SORT_KEY_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** カーソル文字列の最大長。これより長いものは復号せずに拒否する。 */
export const CURSOR_MAX_LENGTH = 200;

export function encodeCursor(cursor: Cursor): string {
	return textToBase64Url(JSON.stringify([cursor.sortKey, cursor.id]));
}

export function decodeCursor(value: string): Cursor | null {
	if (typeof value !== "string" || value.length === 0 || value.length > CURSOR_MAX_LENGTH) {
		return null;
	}
	const text = base64UrlToText(value);
	if (text === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed) || parsed.length !== 2) return null;
	const [sortKey, id] = parsed as unknown[];
	if (typeof sortKey !== "string" || !SORT_KEY_PATTERN.test(sortKey)) return null;
	if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;
	return { sortKey, id };
}

/**
 * 公開 API 用のカーソル。**内部 ID を含めない**（api.md 4.2 V4。記録の ID は UUIDv7 で、
 * 作成時刻を含むため）。`sort_key`（公開している日付）と、「その日付の記録のうち、すでに
 * 返した件数」だけを持つ。
 */
export interface PublicCursor {
	/** YYYY-MM-DD */
	sortKey: string;
	/** sortKey と同じ日付の記録のうち、読み飛ばす件数 */
	skip: number;
}

/** 同じ日付の記録の上限（1ユーザーの記録の上限と同じ）。 */
const PUBLIC_CURSOR_SKIP_MAX = 3000;

export function encodePublicCursor(cursor: PublicCursor): string {
	return textToBase64Url(JSON.stringify([cursor.sortKey, cursor.skip]));
}

export function decodePublicCursor(value: string): PublicCursor | null {
	if (typeof value !== "string" || value.length === 0 || value.length > CURSOR_MAX_LENGTH) {
		return null;
	}
	const text = base64UrlToText(value);
	if (text === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed) || parsed.length !== 2) return null;
	const [sortKey, skip] = parsed as unknown[];
	if (typeof sortKey !== "string" || !SORT_KEY_PATTERN.test(sortKey)) return null;
	if (
		typeof skip !== "number" ||
		!Number.isInteger(skip) ||
		skip < 0 ||
		skip > PUBLIC_CURSOR_SKIP_MAX
	) {
		return null;
	}
	return { sortKey, skip };
}
