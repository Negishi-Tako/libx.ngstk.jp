import { LIMITS } from "@libx/shared";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { jsonError } from "../lib/http-error";

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

const limitBody = bodyLimit({
	maxSize: LIMITS.requestBodyBytes,
	onError: (c) => jsonError(c, "payload_too_large"),
});

/**
 * 状態変更リクエスト（GET/HEAD 以外）の検査（architecture.md 7.3、api.md 5章）。
 * privateApp 全体に1か所で掛ける。ルートごとには書かない。
 *
 * 1. `Origin` が設定値 `ALLOWED_ORIGIN` と完全一致（欠落も拒否）→ 違えば `403 origin_mismatch`
 * 2. `Content-Type` が `application/json` → 違えば `415 unsupported_media_type`（本文の無いリクエストも同じ）
 * 3. 本文が 16KB 以下 → 超えれば `413 payload_too_large`
 *
 * 兄弟サブドメインは同一サイト扱いで SameSite では防げないので、実効的な CSRF 対策はこの Origin 検査。
 *
 * GET/HEAD は Origin を要求しないが、`Sec-Fetch-Site` が付いていて `same-origin`・`none` 以外なら
 * `403 origin_mismatch` にする（下のコメント）。
 */
export const requestGuard = createMiddleware<AppEnv>(async (c, next) => {
	if (SAFE_METHODS.has(c.req.method)) {
		// GET/HEAD でも D1 に書くルートがある（書誌の検索と ISBN 取得は、日次の回数と取得した書誌を記録する）。
		// 他サイトのページからの読み込み・遷移で、ログイン中の利用者の枠を消費させられないよう、
		// ブラウザが付ける Sec-Fetch-Site が「別サイト・同一サイトの別オリジン」のものは拒否する。
		// 付いていない場合（ブラウザ以外）と、同一オリジン・利用者の直接操作（none）は通す。
		const site = c.req.header("Sec-Fetch-Site");
		if (site !== undefined && site !== "same-origin" && site !== "none") {
			return jsonError(c, "origin_mismatch");
		}
		await next();
		return;
	}

	const origin = c.req.header("Origin");
	if (origin === undefined || origin !== c.env.ALLOWED_ORIGIN) {
		return jsonError(c, "origin_mismatch");
	}

	const contentType = c.req.header("Content-Type") ?? "";
	const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
	if (mediaType !== "application/json") {
		return jsonError(c, "unsupported_media_type");
	}

	return limitBody(c, next);
});
