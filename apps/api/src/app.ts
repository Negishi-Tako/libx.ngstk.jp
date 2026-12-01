// サーバー専用の目印（__LIBX_SERVER_ONLY__）。lib/server-only.ts を参照
import "./lib/server-only";
import { Hono } from "hono";
import type { AppEnv, Bindings } from "./env";
import type { ExternalServices } from "./external";
import { environmentGuard } from "./middleware/environment";
import { handleError, handleNotFound } from "./middleware/error";
import { requestGuard } from "./middleware/request-guard";
import { securityHeaders } from "./middleware/security-headers";
import { ogHandler } from "./pages/og";
import { pageHandler } from "./pages/page-handler";
import { publicApiRoutes, publicApp } from "./public/routes";
import { authRoutes } from "./routes/auth";
import { booksRoutes } from "./routes/books";
import { meRoutes } from "./routes/me";
import { readingsRoutes } from "./routes/readings";

/**
 * privateApp（`/api/v1/auth/*`、`/api/v1/me/*`、`/api/v1/books/*`）。
 * 状態変更リクエストの検査（Origin、Content-Type、16KB）は、ここで全体に1か所だけ掛ける。
 * セッションの検証は、認証が要るルートごとに requireSession を付ける（routes/*.ts）。
 */
export const privateApp = new Hono<AppEnv>()
	.use(requestGuard)
	.route("/auth", authRoutes)
	.route("/me/readings", readingsRoutes)
	.route("/me", meRoutes)
	.route("/books", booksRoutes);

/** Hono RPC でクライアントに見せるルート（JSON を返すもの）。型としてだけ export する。 */
const rpcRoutes = new Hono<AppEnv>().route("/", publicApiRoutes).route("/api/v1", privateApp);

/** `apps/web` は `import type { AppType } from "@libx/api"` と `hc<AppType>` だけを使う。 */
export type AppType = typeof rpcRoutes;

export interface AppOptions {
	/** 外部サービスの実装を決める。external/resolve.ts（差し替え箇所）の関数を src/index.ts が渡す */
	resolveExternal: (env: Bindings) => ExternalServices;
}

/**
 * アプリの合成（architecture.md 3.5）。
 *
 *   共通ミドルウェア（セキュリティヘッダ → 環境の検査 → 外部サービスの解決）
 *     → publicApp（Cookie を読まない）
 *     → privateApp（Origin 検査、セッション）
 *     → 未定義の /api/* は JSON の 404
 *     → /og/*、pageHandler（Static Assets）
 */
export function createApp(options: AppOptions) {
	const app = new Hono<AppEnv>();

	// エラー応答・404 にもヘッダが付くよう、最初に登録する
	app.use(securityHeaders);
	app.use(environmentGuard);
	app.use(async (c, next) => {
		c.set("external", options.resolveExternal(c.env));
		await next();
	});

	app.onError(handleError);
	app.notFound(handleNotFound);

	app.route("/", publicApp);
	app.route("/api/v1", privateApp);

	// `/api/` で始まる未定義のパスは pageHandler に渡さない
	app.all("/api/*", handleNotFound);
	app.all("/api", handleNotFound);

	app.get("/og/*", ogHandler);
	app.get("*", pageHandler);

	return app;
}
