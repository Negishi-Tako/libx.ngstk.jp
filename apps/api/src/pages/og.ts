import type { Context } from "hono";
import type { PublicEnv } from "../env";
import { handleNotFound } from "../middleware/error";

const RASTER_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * `/og/*`（OGP 用の固定画像）。Static Assets から取得して返す。
 * `Cross-Origin-Resource-Policy: cross-origin` は共通ミドルウェアが付ける。
 * ラスタ画像以外（SPA フォールバックの index.html を含む）は 404 にする。
 */
export async function ogHandler(c: Context<PublicEnv>): Promise<Response> {
	const assetResponse = await c.env.ASSETS.fetch(c.req.raw);
	const mediaType = (assetResponse.headers.get("Content-Type") ?? "").split(";")[0]?.trim() ?? "";
	if (!RASTER_IMAGE_TYPES.has(mediaType) || (!assetResponse.ok && assetResponse.status !== 304)) {
		await assetResponse.body?.cancel();
		return handleNotFound(c);
	}
	return new Response(assetResponse.body, assetResponse);
}
