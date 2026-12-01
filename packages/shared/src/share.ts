import { SERVICE_ORIGIN } from "./constants";
import type { Visibility } from "./schemas/common";
import { graphemes } from "./text";

/** X の Web Intent（api.md 8章）。サーバー API は無く、クライアントが URL を組み立てる。 */

export interface ShareIntentInput {
	kind: "started" | "finished";
	bookTitle: string;
	username: string;
	profileVisibility: Visibility;
	readingVisibility: Visibility;
}

export interface ShareIntent {
	text: string;
	url?: string;
	intentUrl: string;
}

export const X_INTENT_BASE = "https://x.com/intent/tweet";
/** X の文字数上限（重みつき）。 */
export const X_WEIGHTED_LIMIT = 280;
/** X は URL を長さによらず 23 文字として数える。 */
export const X_URL_WEIGHT = 23;

const ELLIPSIS = "…";

/**
 * X の重みつき文字数（twitter-text の規則の近似）。
 * Latin などの範囲は 1、それ以外（日本語、絵文字など）は 2 として数える。
 * 書記素単位で数え、範囲外のコードポイントを含む書記素は 2 とする（多めに見積もる側に倒す）。
 */
export function weightedLength(text: string): number {
	let total = 0;
	for (const grapheme of graphemes(text)) {
		let light = true;
		for (const char of grapheme) {
			const code = char.codePointAt(0) ?? 0;
			const isLight =
				code <= 0x10ff ||
				(code >= 0x2000 && code <= 0x200d) ||
				(code >= 0x2010 && code <= 0x201f) ||
				(code >= 0x2032 && code <= 0x2037);
			if (!isLight) {
				light = false;
				break;
			}
		}
		total += light ? 1 : 2;
	}
	return total;
}

function buildText(kind: ShareIntentInput["kind"], title: string): string {
	const verb = kind === "started" ? "を読み始めました" : "を読み終わりました";
	return `『${title}』${verb} #libx`;
}

/**
 * 共有ボタン用の文面と Intent の URL を作る。
 * - 記録が非公開: null（ボタンを出さない）
 * - 記録が公開・プロフィールが公開: 図書館の URL つき
 * - 記録が公開・プロフィールが非公開: URL なし（非公開のページへ誘導しない）
 */
export function buildShareIntent(input: ShareIntentInput): ShareIntent | null {
	if (input.readingVisibility !== "public") return null;

	const url =
		input.profileVisibility === "public"
			? `${SERVICE_ORIGIN}/users/${encodeURIComponent(input.username)}`
			: undefined;
	// URL は本文と空白1つで区切られて投稿される
	const budget = X_WEIGHTED_LIMIT - (url ? X_URL_WEIGHT + 1 : 0);

	const title = input.bookTitle.replace(/\s+/g, " ").trim();
	let text = buildText(input.kind, title);
	if (weightedLength(text) > budget) {
		const parts = graphemes(title);
		while (parts.length > 0) {
			parts.pop();
			text = buildText(input.kind, `${parts.join("").trimEnd()}${ELLIPSIS}`);
			if (weightedLength(text) <= budget) break;
		}
	}

	const params = new URLSearchParams({ text });
	if (url) params.set("url", url);
	return {
		text,
		...(url ? { url } : {}),
		intentUrl: `${X_INTENT_BASE}?${params.toString()}`,
	};
}
