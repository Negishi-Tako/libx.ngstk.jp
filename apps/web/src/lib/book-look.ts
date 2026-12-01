import { graphemes } from "@libx/shared";

/**
 * 書影の無い本の背表紙デザイン。題名から色・厚み・高さを決める（同じ本はいつも同じ見た目になる）。
 * 値はクラス名で切り替える（インラインスタイルは CSP で使えない）。
 */
export const SPINE_TONES = 10;
export const SPINE_WIDTHS = 3;
export const SPINE_HEIGHTS = 3;

export interface SpineLook {
	tone: number;
	width: number;
	height: number;
}

/** FNV-1a（32bit）。見た目を散らすためだけに使う。 */
function hash(value: string): number {
	let result = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		result ^= value.charCodeAt(index);
		result = Math.imul(result, 0x01000193);
	}
	return result >>> 0;
}

export function spineLook(title: string): SpineLook {
	const value = hash(title.normalize("NFC"));
	return {
		tone: value % SPINE_TONES,
		width: (value >>> 8) % SPINE_WIDTHS,
		height: (value >>> 16) % SPINE_HEIGHTS,
	};
}

/** 背表紙に収まる長さに題名を切る（書記素単位）。全文は読み上げ用の名前に入れる。 */
export function clipText(value: string, max: number): string {
	const parts = graphemes(value);
	return parts.length <= max ? value : `${parts.slice(0, max - 1).join("")}…`;
}

export function authorsText(authors: readonly string[]): string {
	return authors.join("、");
}
