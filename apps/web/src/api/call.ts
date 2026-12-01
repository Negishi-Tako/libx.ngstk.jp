import type { ErrorCode, ErrorField } from "@libx/shared";
import { ERROR_MESSAGES } from "@libx/shared";
import { readErrorBody, UnsafePathParamError } from "./client";

/** サーバーのエラーコードに、クライアント側で起きる2種類（通信失敗、形の違う応答）を足したもの。 */
export type ApiErrorCode = ErrorCode | "network" | "unknown";

const CLIENT_MESSAGES = {
	network: "サーバーに接続できませんでした。通信状況を確かめて、もう一度お試しください",
	unknown: "予期しない応答を受け取りました。時間をおいて、もう一度お試しください",
} as const;

export class ApiError extends Error {
	readonly status: number;
	readonly code: ApiErrorCode;
	readonly fields: readonly ErrorField[];
	/** 429 のときの `Retry-After`（秒）。 */
	readonly retryAfterSeconds: number | undefined;

	constructor(
		code: ApiErrorCode,
		status: number,
		options: { fields?: readonly ErrorField[]; retryAfterSeconds?: number | undefined } = {},
	) {
		super(code === "network" || code === "unknown" ? CLIENT_MESSAGES[code] : ERROR_MESSAGES[code]);
		this.name = "ApiError";
		this.code = code;
		this.status = status;
		this.fields = options.fields ?? [];
		this.retryAfterSeconds = options.retryAfterSeconds;
	}
}

export function isApiError(error: unknown, code?: ApiErrorCode): error is ApiError {
	return error instanceof ApiError && (code === undefined || error.code === code);
}

interface AnyResponse {
	ok: boolean;
	status: number;
	headers: Headers;
	json(): Promise<unknown>;
}

/** 成功応答の本文の型（204 は null）。 */
export type SuccessBody<R> = R extends { ok: true }
	? R extends { status: 204 }
		? null
		: R extends { json(): Promise<infer T> }
			? T
			: never
	: never;

type Listener = (error: ApiError) => void;
const listeners = new Set<Listener>();

/** API がエラーを返すたびに呼ばれる（セッション切れの検出に使う）。戻り値で購読を解除する。 */
export function onApiError(listener: Listener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function fail(error: ApiError): never {
	for (const listener of listeners) listener(error);
	throw error;
}

/**
 * hc<AppType> の呼び出しを待ち、成功なら本文を返し、失敗なら ApiError を投げる。
 *
 *   const me = await call(api.api.v1.me.$get());
 */
export async function call<R extends AnyResponse>(request: Promise<R>): Promise<SuccessBody<R>> {
	let response: R;
	try {
		response = await request;
	} catch (error) {
		// URL に埋め込めない引数（`..` など）のときは、リクエストを送っていない。存在しないものとして扱う
		if (error instanceof UnsafePathParamError) return fail(new ApiError("not_found", 404));
		return fail(new ApiError("network", 0));
	}
	if (!response.ok) {
		const body = await readErrorBody(response);
		if (!body) return fail(new ApiError("unknown", response.status));
		const retryAfter = Number(response.headers.get("Retry-After"));
		return fail(
			new ApiError(body.error.code, response.status, {
				fields: body.error.fields ?? [],
				retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
			}),
		);
	}
	if (response.status === 204) return null as SuccessBody<R>;
	try {
		return (await response.json()) as SuccessBody<R>;
	} catch {
		return fail(new ApiError("unknown", response.status));
	}
}

/** 画面に出す文言。ApiError 以外（プログラムの誤りなど）は汎用の文言にする。 */
export function errorMessage(error: unknown): string {
	if (error instanceof ApiError) {
		if (error.code === "rate_limited" && error.retryAfterSeconds) {
			return `リクエストが多すぎます。${error.retryAfterSeconds}秒ほど待ってからやり直してください`;
		}
		return error.message;
	}
	return "エラーが発生しました。もう一度お試しください";
}
