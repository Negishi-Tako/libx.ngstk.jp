import type { EmbedTheme, EmbedView } from "@libx/shared";
import { buildEmbedUrl, clampEmbedLimit, LIMITS, recommendedEmbedSize } from "@libx/shared";

export const EMBED_LIMIT_CHOICES: readonly number[] = [6, 9, 12, 18, LIMITS.embedLimitMax];

export interface EmbedInput {
	username: string;
	view: EmbedView;
	limit: number;
	theme: EmbedTheme;
}

/**
 * 埋め込み用の iframe タグ（利用者が自分のサイトに貼る文字列）。
 * URL と推奨の寸法は packages/shared の関数（埋め込み HTML のレイアウトと対応している）で作る。
 * 表示名などの自由な文字列は入れない。
 */
export function buildEmbedCode(input: EmbedInput): string {
	const src = buildEmbedUrl(input.username, input.view, input.limit, input.theme);
	const size = recommendedEmbedSize(input.view, input.limit);
	return `<iframe src="${src.replaceAll("&", "&amp;")}" title="libx の本棚" width="${size.width}" height="${size.height}" loading="lazy" frameborder="0"></iframe>`;
}

/** 設定画面の「表示を確かめる」用（いま開いているオリジンの埋め込みを開く）。 */
export function embedPreviewPath(input: EmbedInput): string {
	const params = new URLSearchParams({
		view: input.view,
		limit: String(clampEmbedLimit(input.limit)),
		theme: input.theme,
	});
	return `/embed/users/${encodeURIComponent(input.username)}?${params.toString()}`;
}
