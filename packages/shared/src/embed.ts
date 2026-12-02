import { LIMITS, SERVICE_ORIGIN } from "./constants";

/**
 * 埋め込み（iframe）の寸法（architecture.md 6章）。
 * 埋め込み HTML は JavaScript を含まず、高さを自動調整できないので、設定画面で
 * `view` と `limit` に応じた推奨の高さつきのコードを表示する。
 * 数値は apps/web/public/assets/embed.css のレイアウトと対応している（変えるときは両方）。
 */
/**
 * `/assets/embed.css` の版（ファイルの SHA-256 の先頭12桁）。
 *
 * `/assets/*` は1年間の immutable キャッシュで配信するが、embed.css はファイル名にハッシュが付かない。
 * そこで `?v=<版>` を付けて参照し、内容を変えたら URL が変わるようにする。**embed.css を変えたら、
 * この値も更新する**（一致しないと `npm run test` と `npm run verify:build` が失敗する）。
 */
export const EMBED_CSS_VERSION = "7cd9e408b301";
export const EMBED_CSS_PATH = `/assets/embed.css?v=${EMBED_CSS_VERSION}`;

export type EmbedView = "shelf" | "reading";
export type EmbedTheme = "light" | "dark";

export const EMBED_LAYOUT = {
	width: 480,
	/** ヘッダ（表示名と件数）とフッター（libx へのリンク）、上下の余白 */
	chromeHeight: 112,
	/** shelf: 1段に並べる冊数と、1段の高さ（背 200 + 棚板 2 + 余白 14）。背の決まりは spine.ts */
	shelfColumns: 9,
	shelfRowHeight: 216,
	/** reading: 1冊ぶんの行の高さ */
	readingRowHeight: 84,
	/** 記録が無いときの本文の高さ */
	emptyHeight: 72,
} as const;

export function clampEmbedLimit(limit: number): number {
	if (!Number.isInteger(limit) || limit < 1) return LIMITS.embedLimitDefault;
	return Math.min(limit, LIMITS.embedLimitMax);
}

/** 設定画面に出す推奨の寸法（px）。 */
export function recommendedEmbedSize(
	view: EmbedView,
	limit: number,
): { width: number; height: number } {
	const count = clampEmbedLimit(limit);
	const body =
		view === "shelf"
			? Math.ceil(count / EMBED_LAYOUT.shelfColumns) * EMBED_LAYOUT.shelfRowHeight
			: count * EMBED_LAYOUT.readingRowHeight;
	return { width: EMBED_LAYOUT.width, height: EMBED_LAYOUT.chromeHeight + body };
}

/** 埋め込み用の URL（本番のオリジン）。 */
export function buildEmbedUrl(
	username: string,
	view: EmbedView,
	limit: number,
	theme: EmbedTheme,
): string {
	const params = new URLSearchParams({ view, limit: String(clampEmbedLimit(limit)), theme });
	return `${SERVICE_ORIGIN}/embed/users/${encodeURIComponent(username)}?${params.toString()}`;
}
