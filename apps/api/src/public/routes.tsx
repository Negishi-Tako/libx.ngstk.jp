import type { HealthResponse, PublicReadingListResponse, PublicUser } from "@libx/shared";
import {
	CACHE_CONTROL,
	decodePublicCursor,
	embedQuerySchema,
	encodePublicCursor,
	parseCoverImageHosts,
	publicReadingListQuerySchema,
	publicReadingListResponseSchema,
	usernameParamSchema,
} from "@libx/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import type { PublicEnv } from "../env";
import { jsonError, jsonOf } from "../lib/http-error";
import { describeError, log } from "../lib/log";
import { handleNotFound } from "../middleware/error";
import { rateLimitByIp } from "../middleware/rate-limit";
import { validate } from "../middleware/validate";
import { redirectToCanonicalPublicPath } from "../pages/page-handler";
import { EmbedPage, EmbedUnavailable } from "./embed";
import { buildOgpMeta, rewriteOgp } from "./ogp";
import { normalizePublicUsername, toPublicReading, toPublicUser } from "./present";
import type { PublicProfile } from "./publicQueries";
import { getPublicProfile, listPublicReadings } from "./publicQueries";

/**
 * 公開系（api.md 5.5、4.2 V1〜V5）。
 *
 * - セッション Cookie を読まない。セッションのミドルウェアを付けない。本人が見ても第三者と同じ内容
 * - データアクセスは public/publicQueries.ts の2関数だけ（repo/** と middleware/session.ts は
 *   import できない。Biome の noRestrictedImports で強制）
 * - **サーバー側でキャッシュしない**（Cache API を使わない）。成功の応答に `Cache-Control: public, max-age=60`
 *   を付けるだけ（閲覧者のブラウザが最大60秒キャッシュする）。非公開化・削除の直後の次のリクエストから 404
 * - 非公開ユーザーと存在しないユーザーは、同じコードパスで同じ応答（ステータス・本文・ヘッダ）を返す
 * - IP あたり 120回/分
 */

/** プロフィールを引く（非公開・不存在・規則に合わない名前はすべて null）。 */
async function loadProfile(
	c: Context<PublicEnv>,
	rawUsername: string,
): Promise<PublicProfile | null> {
	const username = normalizePublicUsername(rawUsername);
	if (username === null) return null;
	return getPublicProfile(c.env.DB, username);
}

/** 公開 JSON は外部サイトから読めるようにする（資格情報なし）。404 も同じ。 */
const publicCors = async (c: Context<PublicEnv>, next: () => Promise<void>) => {
	await next();
	c.res.headers.set("Access-Control-Allow-Origin", "*");
};

/** JSON を返すルート（Hono RPC の型に載る）。 */
export const publicApiRoutes = new Hono<PublicEnv>()
	// D1 に触れない
	.get("/healthz", (c) => c.json({ status: "ok" } satisfies HealthResponse, 200))
	// D1 に SELECT 1（デプロイ後のスモークテスト用）
	.get("/readyz", rateLimitByIp("RL_PUBLIC"), async (c) => {
		try {
			await c.env.DB.prepare("SELECT 1").first();
			return c.json({ status: "ok" } satisfies HealthResponse, 200);
		} catch (error) {
			log.error("readyz_failed", describeError(error));
			return c.json({ status: "unavailable" } as const, 503);
		}
	})
	.use("/api/v1/public/*", publicCors)
	.use("/api/v1/public/*", rateLimitByIp("RL_PUBLIC"))
	// 非公開・不存在は同じ 404
	.get("/api/v1/public/users/:username", validate("param", usernameParamSchema), async (c) => {
		const profile = await loadProfile(c, c.req.valid("param").username);
		if (profile === null) return jsonError(c, "not_found");
		c.header("Cache-Control", CACHE_CONTROL.public);
		return jsonOf<PublicUser>(c, toPublicUser(profile));
	})
	.get(
		"/api/v1/public/users/:username/readings",
		validate("param", usernameParamSchema),
		validate("query", publicReadingListQuerySchema),
		async (c) => {
			const query = c.req.valid("query");
			let cursor: { sortKey: string; skip: number } | undefined;
			if (query.cursor !== undefined) {
				const decoded = decodePublicCursor(query.cursor);
				if (decoded === null) return jsonError(c, "invalid_cursor");
				cursor = decoded;
			}
			// プロフィールの可視性を先に確かめる（一覧のクエリも同じ条件を WHERE に持つ）
			const profile = await loadProfile(c, c.req.valid("param").username);
			if (profile === null) return jsonError(c, "not_found");

			const rows = await listPublicReadings(c.env.DB, profile.username, {
				status: query.status,
				limit: query.limit,
				...(cursor ? { cursor } : {}),
			});
			const page = rows.slice(0, query.limit);
			const last = page.at(-1);
			const coverHosts = parseCoverImageHosts(c.env.COVER_IMAGE_HOSTS);
			const body = publicReadingListResponseSchema.parse({
				items: page.map((row) => toPublicReading(row, coverHosts)),
				next_cursor:
					rows.length > query.limit && last
						? encodePublicCursor({
								sortKey: last.sortKey,
								// 最後の記録と同じ日付の記録を、ここまでに何件返したか
								skip:
									page.filter((row) => row.sortKey === last.sortKey).length +
									(cursor && cursor.sortKey === last.sortKey ? cursor.skip : 0),
							})
						: null,
			} satisfies PublicReadingListResponse);
			c.header("Cache-Control", CACHE_CONTROL.public);
			return jsonOf<PublicReadingListResponse>(c, body);
		},
	);

/** HTML を返すルート（RPC の対象外）。 */
export const publicPageRoutes = new Hono<PublicEnv>()
	// SPA の HTML（OGP メタ入り、noindex）。非公開・不存在は汎用メタ + 404
	.get("/users/:username", rateLimitByIp("RL_PUBLIC"), async (c) => {
		const profile = await loadProfile(c, c.req.param("username"));
		// index.html（Static Assets は `/` として配信する）。Cookie などのヘッダは渡さない
		const asset = await c.env.ASSETS.fetch(new Request(new URL("/", c.req.url), { method: "GET" }));
		if (!asset.ok || !(asset.headers.get("Content-Type") ?? "").startsWith("text/html")) {
			await asset.body?.cancel();
			return jsonError(c, "internal");
		}
		const rewritten = rewriteOgp(
			new Response(asset.body, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
			buildOgpMeta(profile, c.env.ALLOWED_ORIGIN),
		);
		return new Response(rewritten.body, {
			status: profile === null ? 404 : 200,
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": profile === null ? CACHE_CONTROL.html : CACHE_CONTROL.public,
			},
		});
	})
	// 埋め込み用 HTML（JavaScript なし）。非公開・不存在は固定の HTML + 404
	.get("/embed/users/:username", rateLimitByIp("RL_PUBLIC"), async (c) => {
		const origin = c.env.ALLOWED_ORIGIN;
		const profile = await loadProfile(c, c.req.param("username"));
		if (profile === null) {
			c.header("Cache-Control", CACHE_CONTROL.html);
			return c.html(<EmbedUnavailable origin={origin} />, 404);
		}
		// 未知の値は既定値に丸める
		const query = embedQuerySchema.parse({
			view: c.req.query("view"),
			limit: c.req.query("limit"),
			theme: c.req.query("theme"),
		});
		const rows = await listPublicReadings(c.env.DB, profile.username, {
			status: query.view === "shelf" ? "finished" : "reading",
			limit: query.limit,
		});
		c.header("Cache-Control", CACHE_CONTROL.public);
		return c.html(
			<EmbedPage
				origin={origin}
				query={query}
				profile={profile}
				rows={rows.slice(0, query.limit)}
				coverHosts={parseCoverImageHosts(c.env.COVER_IMAGE_HOSTS)}
			/>,
			200,
		);
	});

/** 公開ページのパスの揺れ（余分な末尾スラッシュ、/embed/Users/ の大文字違い）は正しい表記へ。それ以外は 404。 */
function publicPageFallback(c: Context<PublicEnv>): Response {
	if (c.req.method === "GET" || c.req.method === "HEAD") {
		const redirect = redirectToCanonicalPublicPath(c);
		if (redirect !== null) return redirect;
	}
	return handleNotFound(c);
}

/**
 * publicApp。公開系のパスのうち未定義のものは、ここで 404 にする
 * （後ろの privateApp のミドルウェアや pageHandler に流さない）。
 */
export const publicApp = new Hono<PublicEnv>()
	.route("/", publicApiRoutes)
	.route("/", publicPageRoutes)
	.all("/api/v1/public/*", handleNotFound)
	.all("/api/v1/public", handleNotFound)
	// 末尾スラッシュつき（/users/alice/）や /embed/Users/alice は、正しい表記へ 308。
	// SPA のルーターは末尾スラッシュを無視するので、サーバーだけ JSON の 404 を返すと食い違う
	.all("/users/*", publicPageFallback)
	.all("/users", handleNotFound)
	.all("/embed/*", publicPageFallback)
	.all("/embed", handleNotFound);
