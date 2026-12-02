import { ISBN13_PATTERN } from "./isbn";
import type { IsbnRangeTable } from "./isbn-ranges";
import { ISBN_GROUP_RANGES, ISBN_REGISTRANT_RANGES } from "./isbn-ranges";
import { graphemes } from "./text";

/**
 * 本棚の「背」の決まり。画面（apps/web）と埋め込み（/embed）が、同じ関数から見た目を決める。
 * 厚さと高さはどの本も同じ。色は出版社ごと。乱数や題名のハッシュで見た目を変えない。
 */

/** 背の色の数（CSS の .spine--tone-0〜5 と対応）。 */
export const SPINE_TONE_COUNT = 6;

/** 範囲表から桁数を引く。`digits` は、その記号の直後の数字（7桁に満たなければ 0 で埋める）。 */
function lengthFromRanges(table: IsbnRangeTable, digits: string): number {
	const value = Number(digits.slice(0, 7).padEnd(7, "0"));
	let length = 0;
	for (const [start, digitCount] of table) {
		if (start > value) break;
		length = digitCount;
	}
	return length;
}

/**
 * ISBN-13 から、背の色を決めるためのキーを取り出す。取り出せなければ null。
 *
 * ISBN の国記号（グループ）と出版者記号は可変長なので、国際 ISBN 機関の範囲表（isbn-ranges.ts）で切り出す。
 * 桁数を決め打ちにしない（同じ出版社が別のキーになってしまう）。
 *
 * - 日本（978-4）と英語圏（978-0、978-1、979-8）: 「国記号 + 出版者記号」。
 *   例 "4-00"（岩波書店）、"4-87311"、"0-441"、"979-8-8551"
 * - それ以外のグループ: 出版者記号の範囲表を持たないので、**グループだけ**を返す（例 "3"、"89"、"979-10"）。
 *   この場合のキーは出版社を表さない（そのグループの本は、すべて同じ色になる）
 * - 未割り当ての範囲、ISBN-13 でない値: null
 */
export function isbnPublisherKey(isbn13: string | null | undefined): string | null {
	if (typeof isbn13 !== "string" || !ISBN13_PATTERN.test(isbn13)) return null;
	const prefix = isbn13.slice(0, 3);
	const body = isbn13.slice(3, 12);
	const groupTable = ISBN_GROUP_RANGES[prefix];
	if (groupTable === undefined) return null;
	const groupLength = lengthFromRanges(groupTable, body);
	if (groupLength === 0) return null;
	const group = body.slice(0, groupLength);
	const groupKey = prefix === "978" ? group : `${prefix}-${group}`;
	const registrantTable = ISBN_REGISTRANT_RANGES[`${prefix}-${group}`];
	if (registrantTable === undefined) return groupKey;
	const rest = body.slice(groupLength);
	const registrantLength = lengthFromRanges(registrantTable, rest);
	if (registrantLength === 0) return null;
	return `${groupKey}-${rest.slice(0, registrantLength)}`;
}

/**
 * 背の色の番号。isbnPublisherKey のキーの数字部分を数値にして SPINE_TONE_COUNT で割った余り。
 * 同じ出版社（表を持たないグループでは、同じグループ）の本は同じ色になる。
 * ISBN の無い本（手入力）と、キーを取り出せない ISBN は null（無地）。
 */
export function spineTone(isbn13: string | null | undefined): number | null {
	const key = isbnPublisherKey(isbn13);
	if (key === null) return null;
	return Number(key.replace(/[^0-9]/g, "")) % SPINE_TONE_COUNT;
}

/** 背の題名の、1行あたりの文字数（和文）。 */
export const SPINE_TITLE_CHARS_PER_LINE = 8;
/** 背の題名の行数（和文）。 */
export const SPINE_TITLE_LINES = 2;
/** 背の題名の文字数の上限（欧文）。 */
export const SPINE_LATIN_MAX = 40;
/** 背の著者名の文字数の上限。 */
export const SPINE_AUTHOR_MAX = 6;

const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{2FA1F}]/u;

/** かな・漢字・全角記号を含まない（欧文だけ）か。 */
export function isLatinText(value: string): boolean {
	return !CJK.test(value);
}

export interface SpineText {
	title: string;
	latin: boolean;
	author: string;
}

/** 書記素で数えて max を超えたら、max - 1 文字 + "…" にする。 */
export function clipText(value: string, max: number): string {
	const parts = graphemes(value);
	return parts.length > max ? `${parts.slice(0, max - 1).join("")}…` : value;
}

const collapse = (value: string) => value.replace(/\s+/gu, " ").trim();

/**
 * 背に出す文字。題名は空白を畳み、和文は 16 書記素まで（超えたら 15 + "…"）、欧文は 40 書記素まで。
 * author は authors[0] を 6 書記素まで（超えたら 5 + "…"）。無ければ ""。
 */
export function spineText(title: string, authors: readonly string[]): SpineText {
	const collapsed = collapse(title);
	const latin = isLatinText(collapsed);
	const max = latin ? SPINE_LATIN_MAX : SPINE_TITLE_CHARS_PER_LINE * SPINE_TITLE_LINES;
	return {
		title: clipText(collapsed, max),
		latin,
		author: clipText(collapse(authors[0] ?? ""), SPINE_AUTHOR_MAX),
	};
}

/** 著者の一覧を1つの文字列にする（読み上げ用の名前やキャプション用）。 */
export function authorsText(authors: readonly string[]): string {
	return authors.join("、");
}
