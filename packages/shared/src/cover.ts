/**
 * 書影 URL の検証（architecture.md 9章）。サーバー（保存前・出力前）と画面（表示前）の両方で使う。
 * `https` かつ許可ホストのものだけを通す。それ以外は undefined（表示しない・保存しない）。
 */

/** クライアントが使う既定の許可ホスト。サーバーは vars の COVER_IMAGE_HOSTS を使う（同じ値にしておく）。 */
export const DEFAULT_COVER_IMAGE_HOSTS: readonly string[] = ["cover.openbd.jp"];

export function safeCoverUrl(
	url: string | null | undefined,
	hosts: readonly string[] = DEFAULT_COVER_IMAGE_HOSTS,
): string | undefined {
	if (typeof url !== "string" || url.length === 0 || url.length > 500) return undefined;
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "https:") return undefined;
	if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return undefined;
	if (!hosts.includes(parsed.hostname.toLowerCase())) return undefined;
	return parsed.toString();
}
