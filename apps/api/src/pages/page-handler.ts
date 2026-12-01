import { CACHE_CONTROL } from "@libx/shared";
import type { Context } from "hono";
import type { PublicEnv } from "../env";
import { handleNotFound } from "../middleware/error";

/**
 * 静的ページ（`/`、`/settings`、`/terms`、未知のパスなど）を Static Assets から取得して返す
 * （architecture.md 3.4）。セキュリティヘッダは共通ミドルウェアが付ける。
 *
 * - `/api/` で始まるパスは渡さない（JSON の 404 にする。index.html を返さない）
 * - `/assets/*` は、実在するファイルなら Worker を通らない。ここに来るのは存在しないアセットなので 404
 *   （HTML を返さない）
 * - SPA フォールバック: Static Assets に該当するファイルが無ければ、index.html を 200 で返す。
 *   wrangler.jsonc の `not_found_handling` は "none" にしてあり、フォールバックはここだけで行う
 * - HTML の応答は `Cache-Control: no-cache`
 */
export async function pageHandler(c: Context<PublicEnv>): Promise<Response> {
	const path = c.req.path;
	if (path === "/api" || path.startsWith("/api/")) return handleNotFound(c);
	if (path === "/assets" || path.startsWith("/assets/")) return handleNotFound(c);
	// 大文字違い（/Users/alice、/API/v1/me など）は、手前の専用のルートに一致しないままここに来る。
	// SPA の HTML を返すと、公開ページ用のヘッダ（noindex）が付かない応答になるので、返さない
	if (/^\/(api|assets|users|embed|og)(\/|$)/i.test(path)) {
		return redirectToCanonicalPublicPath(c) ?? handleNotFound(c);
	}

	let assetResponse = await c.env.ASSETS.fetch(c.req.raw);
	if (assetResponse.status === 404) {
		await assetResponse.body?.cancel();
		// index.html（Static Assets は `/` として配信する）
		assetResponse = await c.env.ASSETS.fetch(
			new Request(new URL("/", c.req.url), { method: "GET", headers: c.req.raw.headers }),
		);
		if (!assetResponse.ok && assetResponse.status !== 304) {
			await assetResponse.body?.cancel();
			return handleNotFound(c);
		}
	}
	// ASSETS の応答はヘッダを書き換えられないので作り直す
	const response = new Response(assetResponse.body, assetResponse);
	if ((response.headers.get("Content-Type") ?? "").startsWith("text/html")) {
		response.headers.set("Cache-Control", CACHE_CONTROL.html);
	}
	return response;
}

/**
 * 公開ページのパスの揺れ（大文字違い、余分な末尾スラッシュ）を、正しい表記へ 308 で送る。
 * 対象でなければ null（呼び出し側が 404 にする）。
 *
 * 行き先は、リクエストの URL の**生のパス**（パーセントエンコードを解く前）だけから作る。
 * 生のパスが `/users/{名前}` か `/embed/users/{名前}` の形（大文字小文字は問わない）のときだけ送り、
 * `/%55sers/...` のようにエンコードで書かれた揺れは対象にしない（404）。行き先は必ず
 * `/users/` か `/embed/users/` で始まるので、外部へは飛ばない。
 */
export function redirectToCanonicalPublicPath(c: Context<PublicEnv>): Response | null {
	const url = new URL(c.req.url);
	const match = /^\/(embed\/users|users)\/([^/]+)\/*$/i.exec(url.pathname);
	if (!match) return null;
	const canonical = `/${(match[1] ?? "").toLowerCase()}/${match[2] ?? ""}`;
	if (canonical === url.pathname) return null;
	return c.redirect(`${canonical}${url.search}`, 308);
}
