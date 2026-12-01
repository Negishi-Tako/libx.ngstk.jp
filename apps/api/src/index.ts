// サーバー専用の目印（__LIBX_SERVER_ONLY__）。lib/server-only.ts を参照
import "./lib/server-only";
import { createApp } from "./app";
import { getDb } from "./db/client";
import type { Bindings } from "./env";
import { resolveExternalServices } from "./external/resolve";
import { describeError, log } from "./lib/log";
import { now } from "./lib/time";
import { findConfigurationProblem } from "./middleware/environment";
import { cleanupExpiredRows } from "./services/cleanup";

/**
 * Worker のエントリ。
 *
 * このモジュールから export するのは default（ハンドラ）だけにする。workerd は、エントリの
 * named export をハンドラ（エントリポイント）として解釈し、それ以外の値があると起動に失敗する。
 */
const app = createApp({ resolveExternal: resolveExternalServices });

export default {
	fetch: app.fetch,
	// Cron Trigger（wrangler.jsonc の triggers）: 期限切れ行の削除
	async scheduled(_controller, env, ctx) {
		const problem = findConfigurationProblem(env);
		if (problem !== null) {
			log.error("invalid_configuration", { problem });
			return;
		}
		ctx.waitUntil(
			cleanupExpiredRows(getDb(env.DB), now()).catch((error) => {
				log.error("cleanup_failed", describeError(error));
			}),
		);
	},
} satisfies ExportedHandler<Bindings>;
