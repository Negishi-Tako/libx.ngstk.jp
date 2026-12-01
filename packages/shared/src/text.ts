import { LIMITS } from "./constants";

/**
 * 表示名・パスキーのラベル・手入力する本のタイトルと著者に共通の文字の規則（api.md 3.2）。
 *
 * - NFC に正規化し、前後の空白を除く
 * - 拒否する文字
 *   - 一般カテゴリ Cc（制御文字、改行を含む）、Cf（書式文字: Bidi 制御、ゼロ幅文字など）
 *   - 行区切り（Zl、Zp）、孤立サロゲート（Cs）、私用領域（Co）、非文字（U+FFFE など）
 *   - 既定で表示されない文字（Default_Ignorable_Code_Point: U+034F、U+3164 など）
 * - 例外（見えない文字だが、決まった位置でだけ許可する）
 *   - ZWJ（U+200D）: 絵文字と絵文字の間にある場合だけ（家族の絵文字など）
 *   - 絵文字の異体字セレクタ（U+FE0E、U+FE0F）: 絵文字・キーキャップの直後だけ
 *   - 漢字の異体字セレクタ（U+E0100〜U+E01EF）: 漢字の直後だけ
 * - 1つの書記素に重ねられる結合文字（Mn、Me）は 4 つまで、Mc を含めて 8 つまで。
 *   1つの書記素の長さは UTF-16 で 24 単位まで（ZWJ で絵文字を延々とつないだものを通さない）
 * - 見える文字が1つも無いものは空として拒否する
 * - 長さは書記素単位で数える。加えて、生の長さ（UTF-16 単位）にも上限を置く
 */

export type TextRejection = "empty" | "too_long" | "forbidden_character" | "forbidden_word";

export type TextCheck = { ok: true; value: string } | { ok: false; reason: TextRejection };

/** 1つの書記素に重ねられる結合文字（Mn、Me）の数。 */
export const MAX_COMBINING_MARKS = 4;
/** 1つの書記素に含められる結合文字の総数（Mc を含む。インド系の文字の子音結合を見込む）。 */
export const MAX_MARKS_PER_GRAPHEME = 8;
/**
 * 1つの書記素の長さ（UTF-16 単位）の上限。実在する最長級の絵文字（肌の色つきの2人の絵文字で 15 前後）に
 * 余裕を持たせた値。ZWJ で絵文字を延々とつないだもの（書記素としては1文字）を通さない。
 */
export const MAX_GRAPHEME_UNITS = 24;

/** 位置によらず拒否する文字（下の3つの例外は、先に取り除いてから判定する）。 */
const ALWAYS_FORBIDDEN =
	/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Noncharacter_Code_Point}\p{Default_Ignorable_Code_Point}]/u;

/** 許可する位置にある ZWJ・異体字セレクタ（直前の文字ごと一致させ、直前の文字だけを残す）。 */
const EMOJI = "[\\p{Extended_Pictographic}\\p{Emoji_Modifier}]";
const ALLOWED_INVISIBLE = new RegExp(
	[
		// 絵文字（+ 異体字セレクタ）と絵文字の間の ZWJ
		`(?<=${EMOJI}[\\uFE0E\\uFE0F]?)\\u200D(?=\\p{Extended_Pictographic})`,
		// 絵文字・キーキャップ（数字、#、*）の直後の異体字セレクタ
		`(?<=[\\p{Extended_Pictographic}0-9#*])[\\uFE0E\\uFE0F]`,
		// 漢字の直後の異体字セレクタ（IVS）
		"(?<=\\p{Script=Han})[\\u{E0100}-\\u{E01EF}]",
	].join("|"),
	"gu",
);

const COMBINING_MARK = /[\p{Mn}\p{Me}]/gu;
const ANY_MARK = /\p{M}/gu;
const ANY_MARK_CHAR = /\p{M}/u;
const COMBINING_MARK_CHAR = /[\p{Mn}\p{Me}]/u;
/** 見えない（空白に見える）が、上の分類に入らない文字。空の判定と禁止語の照合で無視する。 */
const BLANK_LIKE = /[\s⠀]/gu;

/** 生の入力として受け付ける最大の長さ（UTF-16 単位）の既定値。 */
export const RAW_TEXT_MAX = 2000;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function graphemes(value: string): string[] {
	return Array.from(segmenter.segment(value), (part) => part.segment);
}

export function graphemeLength(value: string): number {
	let count = 0;
	for (const _ of segmenter.segment(value)) count += 1;
	return count;
}

function countMatches(value: string, pattern: RegExp): number {
	return value.match(pattern)?.length ?? 0;
}

/** 拒否する文字を含むか（許可された位置の ZWJ・異体字セレクタは除く）。結合文字の重ねすぎも含む。 */
export function hasForbiddenCharacter(value: string): boolean {
	if (ALWAYS_FORBIDDEN.test(value.replace(ALLOWED_INVISIBLE, ""))) return true;
	for (const grapheme of graphemes(value)) {
		if (grapheme.length > 1 && isOversizedGrapheme(grapheme)) return true;
	}
	return false;
}

/** 1つの書記素として長すぎる・重ねすぎか（見た目は1文字なのに、長さの上限をすり抜けるもの）。 */
function isOversizedGrapheme(grapheme: string): boolean {
	return (
		grapheme.length > MAX_GRAPHEME_UNITS ||
		countMatches(grapheme, COMBINING_MARK) > MAX_COMBINING_MARKS ||
		countMatches(grapheme, ANY_MARK) > MAX_MARKS_PER_GRAPHEME
	);
}

/** 見える文字が1つも無いか。 */
function isBlank(value: string): boolean {
	return (
		value
			.replace(/\p{Default_Ignorable_Code_Point}/gu, "")
			.replace(COMBINING_MARK, "")
			.replace(BLANK_LIKE, "").length === 0
	);
}

/**
 * 外部から来た文字列（書誌 API の応答）用: 拒否する文字を取り除く（空白に置き換える）。
 * 利用者の入力には使わない（入力は checkXxx で拒否する）。
 */
export function stripForbiddenCharacters(value: string): string {
	let result = "";
	for (const grapheme of graphemes(value)) {
		if (!hasForbiddenCharacter(grapheme)) {
			result += grapheme;
			continue;
		}
		// まず、上限を超えた結合文字を落とす
		let marks = 0;
		let allMarks = 0;
		let trimmed = "";
		for (const char of grapheme) {
			if (ANY_MARK_CHAR.test(char)) {
				allMarks += 1;
				if (COMBINING_MARK_CHAR.test(char)) marks += 1;
				if (marks > MAX_COMBINING_MARKS || allMarks > MAX_MARKS_PER_GRAPHEME) continue;
			}
			trimmed += char;
		}
		// それでも1書記素として長すぎるもの（ZWJ の連鎖など）は、丸ごと空白1つにする
		if (trimmed.length > MAX_GRAPHEME_UNITS) {
			result += " ";
			continue;
		}
		if (!hasForbiddenCharacter(trimmed)) {
			result += trimmed;
			continue;
		}
		// 残りの許可されない文字は、1文字ずつ空白に置き換える
		let kept = "";
		for (const char of trimmed) {
			kept += ALWAYS_FORBIDDEN.test(char) ? " " : char;
		}
		result += kept;
	}
	return result;
}

function checkText(raw: string, maxLength: number, rawMax: number): TextCheck {
	if (typeof raw !== "string" || raw.length > rawMax) {
		return { ok: false, reason: "too_long" };
	}
	if (hasForbiddenCharacter(raw)) return { ok: false, reason: "forbidden_character" };
	const value = raw.normalize("NFC").trim();
	// 正規化で並びが変わることがあるので、正規化後も確かめる
	if (hasForbiddenCharacter(value)) return { ok: false, reason: "forbidden_character" };
	if (isBlank(value)) return { ok: false, reason: "empty" };
	if (graphemeLength(value) > maxLength) return { ok: false, reason: "too_long" };
	return { ok: true, value };
}

/** 表示名に含められない語。 */
export const FORBIDDEN_DISPLAY_NAME_WORDS: readonly string[] = [
	"libx",
	"運営",
	"公式",
	"official",
	"admin",
	"サポート",
];

/**
 * 禁止語の照合用の畳み込み（保存する値は変えない）。
 * 見えない文字（既定で表示されない文字、結合文字、空白に見える文字）を取り除いてから、
 * 全角半角・大文字小文字を畳む（NFKC + 小文字化）。間に見えない文字や空白を挟んで
 * 禁止語を避けることはできない。
 */
export function foldForComparison(value: string): string {
	return value
		.normalize("NFKD")
		.replace(/\p{Default_Ignorable_Code_Point}/gu, "")
		.replace(COMBINING_MARK, "")
		.normalize("NFKC")
		.toLowerCase()
		.replace(BLANK_LIKE, "");
}

/** 表示名（1〜50文字、文字の規則、禁止語）。生の長さは 400 まで（認証フローの Cookie に入れるため）。 */
export function checkDisplayName(raw: string): TextCheck {
	const result = checkText(raw, LIMITS.displayNameMax, LIMITS.displayNameRawMax);
	if (!result.ok) return result;
	const folded = foldForComparison(result.value);
	for (const word of FORBIDDEN_DISPLAY_NAME_WORDS) {
		if (folded.includes(foldForComparison(word))) return { ok: false, reason: "forbidden_word" };
	}
	return result;
}

/** パスキーのラベル（1〜50文字、文字の規則。語の制限なし）。 */
export function checkPasskeyLabel(raw: string): TextCheck {
	return checkText(raw, LIMITS.passkeyLabelMax, LIMITS.displayNameRawMax);
}

/** 手入力する本のタイトル（1〜200文字、文字の規則。語の制限なし）。 */
export function checkBookTitle(raw: string): TextCheck {
	return checkText(raw, LIMITS.bookTitleMax, RAW_TEXT_MAX);
}

/** 手入力する本の著者1人分（1〜100文字、文字の規則。語の制限なし）。 */
export function checkBookAuthor(raw: string): TextCheck {
	return checkText(raw, LIMITS.bookAuthorMax, RAW_TEXT_MAX);
}
