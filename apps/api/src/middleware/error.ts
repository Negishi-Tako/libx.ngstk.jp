import type { ErrorCode } from "@libx/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { HttpError, jsonError } from "../lib/http-error";
import { describeError, log } from "../lib/log";

/** 未定義のパス。`/api/` で始まるものを含め、JSON の `404 not_found`（index.html を返さない）。 */
export function handleNotFound(c: Context): Response {
	return jsonError(c, "not_found");
}

const HTTP_EXCEPTION_CODES: Record<number, ErrorCode> = {
	400: "bad_request",
	401: "unauthenticated",
	404: "not_found",
	413: "payload_too_large",
	415: "unsupported_media_type",
};

/** 共通のエラー処理。詳細は応答に出さず、ログにだけ残す。 */
export function handleError(error: Error, c: Context): Response {
	if (error instanceof HttpError) {
		const response = jsonError(c, error.code, error.fields);
		for (const [name, value] of Object.entries(error.headers ?? {})) {
			response.headers.set(name, value);
		}
		return response;
	}
	if (error instanceof HTTPException) {
		// Hono 内部の例外（JSON として読めない本文など）
		return jsonError(c, HTTP_EXCEPTION_CODES[error.status] ?? "internal");
	}
	log.error("unhandled_error", { method: c.req.method, ...describeError(error) });
	return jsonError(c, "internal");
}
