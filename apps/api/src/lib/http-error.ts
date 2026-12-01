import type { ErrorBody, ErrorCode, ErrorField } from "@libx/shared";
import { buildErrorBody, ERROR_STATUS } from "@libx/shared";
import type { Context } from "hono";
import type { TypedResponse } from "hono/types";
import type { ContentfulStatusCode, StatusCode } from "hono/utils/http-status";

/** `c.json()` の戻り値と同じ形（実体は Response、型に本文とステータスを載せる）。 */
export type JsonResponse<T, S extends StatusCode> = Response & TypedResponse<T, S, "json">;

/**
 * エラー応答（api.md 5.6）。Hono RPC でクライアントが型を得られるよう `c.json(body, status)` で返す。
 * 本文に request_id などリクエストごとに変わる値を入れない。
 */
export function jsonError<C extends ErrorCode>(
	c: Context,
	code: C,
	fields?: ErrorField[],
): JsonResponse<ErrorBody, (typeof ERROR_STATUS)[C]> {
	return c.json(buildErrorBody(code, fields), ERROR_STATUS[code]) as JsonResponse<
		ErrorBody,
		(typeof ERROR_STATUS)[C]
	>;
}

/**
 * サービス層から投げるエラー。共通のエラー処理（middleware/error.ts）が jsonError に変換する。
 * ハンドラの中で直接返せる場合は jsonError を使う（RPC の型に載る）。
 */
export class HttpError extends Error {
	readonly code: ErrorCode;
	readonly fields: ErrorField[] | undefined;
	readonly headers: Record<string, string> | undefined;

	constructor(
		code: ErrorCode,
		options: { fields?: ErrorField[]; headers?: Record<string, string> } = {},
	) {
		super(code);
		this.name = "HttpError";
		this.code = code;
		this.fields = options.fields;
		this.headers = options.headers;
	}
}

/**
 * 成功の応答を、共有スキーマの型 T そのままで返す。
 *
 * `c.json(body, status)` は本文の型を「JSON にした後の形」に変換するので、ライブラリの型
 * （WebAuthn のオプションなど）や省略可能なフィールドを含む型は、クライアントから見た型が
 * 元の型と一致しなくなる。契約の型をそのままクライアントに見せたいルートはこれを使う。
 */
export function jsonOf<T, S extends ContentfulStatusCode = 200>(
	c: Context,
	body: T,
	status?: S,
): JsonResponse<T, S> {
	return c.json(body as never, (status ?? 200) as ContentfulStatusCode) as unknown as JsonResponse<
		T,
		S
	>;
}
