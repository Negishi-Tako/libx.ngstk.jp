import {
	graphemes,
	ISBN13_PATTERN,
	LIMITS,
	normalizeIsbn,
	safeCoverUrl,
	stripForbiddenCharacters,
} from "@libx/shared";

/**
 * 外部 API（openBD、NDL）の応答から取り出した値の正規化（implementation-plan.md M3 要求4）。
 * 外部の応答は信頼しない入力として扱う: 文字列は文字の規則（NFC、Cc/Cf の除去）を通し、
 * 長さを切り詰める。書影 URL は https かつ許可ホストのもの以外は捨てる。
 */
/** 文字の規則を通して切り詰める。文字列でなければ空文字。 */
export function sanitizeExternalText(value: unknown, maxLength: number): string {
	if (typeof value !== "string") return "";
	// 極端に長い入力は、正規化の前に粗く切る
	let text = value.slice(0, maxLength * 20);
	// 利用者の入力なら拒否する文字（制御文字、書式文字、見えない文字、重ねすぎた結合文字）を取り除く
	text = stripForbiddenCharacters(text).normalize("NFC");
	text = stripForbiddenCharacters(text).replace(/\s+/g, " ").trim();
	const parts = graphemes(text);
	if (parts.length > maxLength) text = parts.slice(0, maxLength).join("").trimEnd();
	// 切り詰めた端で規則に合わなくなった場合（絵文字の途中など）は、もう一度取り除く
	text = stripForbiddenCharacters(text).trim();
	return /[^\s\u2800]/u.test(text) ? text : "";
}

/** 「夏目漱石 著」のように、空白のあとに続く役割の表記。 */
const ROLE_SUFFIX =
	/[\s　]+(?:ほか)?(?:共?著|編著|編集|編|共?訳|翻訳|監修|監訳|原作|原案|作画|作|画|絵|文|写真|解説)$/u;

/**
 * 著者表記を名前だけにする。
 * - 「山田玲子／著」「夏目漱石 著」→ 役割の表記を落とす
 * - 「夏目, 漱石, 1867-1916」（姓, 名, 生没年）→ 「夏目 漱石」
 */
export function normalizeAuthorName(value: unknown): string {
	let name = sanitizeExternalText(value, LIMITS.bookAuthorMax * 2);
	if (name.length === 0) return "";
	name = name.replace(/[,，、\s]+$/u, "");
	if (/[,，]/u.test(name)) {
		const parts = name
			.split(/[,，]/u)
			.map((part) => part.trim())
			.filter(
				(part) =>
					part.length > 0 && !/^[0-9]{3,4}\s*-\s*[0-9]{0,4}$/.test(part) && !/^pub\.?$/i.test(part),
			);
		name = parts.join(" ");
	}
	// 「山田玲子／著」→ ／ より後ろ（役割）を落とす
	const slash = name.search(/[／/]/u);
	if (slash > 0) name = name.slice(0, slash).trim();
	name = name.replace(ROLE_SUFFIX, "").trim();
	return sanitizeExternalText(name, LIMITS.bookAuthorMax);
}

/** 著者の一覧（最大10件、重複なし）。 */
export function normalizeAuthors(values: readonly unknown[]): string[] {
	const result: string[] = [];
	for (const value of values) {
		const name = normalizeAuthorName(value);
		if (name.length > 0 && !result.includes(name)) result.push(name);
		if (result.length >= LIMITS.bookAuthorsMax) break;
	}
	return result;
}

/** 出版年月を `YYYY`、`YYYY-MM`、`YYYY-MM-DD` のいずれかにする。読めなければ空文字。 */
export function normalizePublishedOn(value: unknown): string {
	if (typeof value !== "string") return "";
	const text = value.trim().slice(0, 32);
	const match = /^([0-9]{4})(?:[-./年]?\s*([0-9]{1,2})(?:[-./月]?\s*([0-9]{1,2}))?)?/.exec(text);
	if (!match?.[1]) return "";
	const year = match[1];
	const month = match[2] ? Number(match[2]) : null;
	const day = match[3] ? Number(match[3]) : null;
	if (month === null || month < 1 || month > 12) return year;
	const mm = String(month).padStart(2, "0");
	if (day === null || day < 1 || day > 31) return `${year}-${mm}`;
	return `${year}-${mm}-${String(day).padStart(2, "0")}`;
}

/** 書影 URL。`https` かつ許可ホストのものだけを通す（共有の safeCoverUrl）。それ以外は空文字（捨てる）。 */
export function normalizeCoverUrl(value: unknown, allowedHosts: readonly string[]): string {
	return safeCoverUrl(typeof value === "string" ? value : undefined, allowedHosts) ?? "";
}

export function normalizeExternalIsbn(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const isbn13 = normalizeIsbn(value);
	return isbn13 !== null && ISBN13_PATTERN.test(isbn13) ? isbn13 : null;
}

/** 外部 API から得た書誌（保存・応答の前の形）。 */
export interface ExternalBook {
	isbn13: string | null;
	title: string;
	authors: string[];
	publisher: string;
	publishedOn: string;
	coverUrl: string;
}
