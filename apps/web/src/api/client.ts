// サーバーの型は `import type` でだけ参照する（サーバーのコードをブラウザのバンドルに入れない）。
import type { AppType } from "@libx/api";
import type { ErrorBody } from "@libx/shared";
import { errorBodySchema } from "@libx/shared";
import { hc } from "hono/client";

/**
 * パスの引数（`param`）として安全に URL へ埋め込めない値。
 *
 * hc はパスの引数をエンコードせずに URL へ連結する。そのため URL 由来の値（`../../me` など）を
 * そのまま渡すと、ブラウザがドットセグメントを正規化して、別の API（`/api/v1/me`）を呼んでしまう
 * （クライアント側のパストラバーサル）。ここで全呼び出しに対して1か所で防ぐ。
 */
export class UnsafePathParamError extends Error {
	constructor() {
		super("unsafe path parameter");
		this.name = "UnsafePathParamError";
	}
}

/** パスの引数1つを、1つのパス区間として符号化する。区間として使えない値は例外にする。 */
export function encodePathParam(value: unknown): string {
	if (typeof value !== "string" || value === "") throw new UnsafePathParamError();
	const encoded = encodeURIComponent(value);
	// `.` と `..` は符号化されず、ドットセグメントとして正規化される
	if (/^\.+$/.test(encoded)) throw new UnsafePathParamError();
	return encoded;
}

function encodeRequestArgs(args: unknown[]): unknown[] {
	const [first, ...rest] = args;
	if (typeof first !== "object" || first === null || !("param" in first)) return args;
	const param = (first as { param: unknown }).param;
	if (typeof param !== "object" || param === null) return args;
	const encoded: Record<string, string> = {};
	for (const [key, value] of Object.entries(param)) encoded[key] = encodePathParam(value);
	return [{ ...first, param: encoded }, ...rest];
}

/**
 * hc のクライアントを包み、どの呼び出しでも `param` の値を符号化してから渡す。
 * 使えない値のときはリクエストを送らず、失敗した Promise を返す（`call` が「見つかりません」として扱う）。
 */
function withEncodedParams<T extends object>(target: T): T {
	return new Proxy(target, {
		get(node, key, receiver) {
			const value: unknown = Reflect.get(node, key, receiver);
			return (typeof value === "object" && value !== null) || typeof value === "function"
				? withEncodedParams(value)
				: value;
		},
		apply(node, thisArg, args: unknown[]) {
			let encoded: unknown[];
			try {
				encoded = encodeRequestArgs(args);
			} catch (error) {
				return Promise.reject(error);
			}
			return Reflect.apply(node as (...values: unknown[]) => unknown, thisArg, encoded);
		},
	});
}

/**
 * API クライアント（Hono RPC）。API の呼び出しはすべてこれを通す（手書きの型と素の fetch は使わない）。
 *
 * - サーバーは GET/HEAD 以外のすべてのリクエストに `Content-Type: application/json` を要求する
 *   （本文の無い POST / DELETE も同じ）。ここで全リクエストに付けている。
 *   `Origin` はブラウザが付ける。Cookie は同一オリジンなので既定で送られる。
 * - パスの引数は、ここで必ず符号化する（withEncodedParams）。画面ごとの注意には頼らない。
 *
 * `fetchImpl` はテスト用（API クライアントの境界で応答を差し替える）。
 */
export function createApiClient(baseUrl: string, fetchImpl?: typeof fetch) {
	return withEncodedParams(
		hc<AppType>(baseUrl, {
			headers: { "Content-Type": "application/json" },
			...(fetchImpl ? { fetch: fetchImpl } : {}),
		}),
	);
}

export type ApiClient = ReturnType<typeof createApiClient>;

export const api: ApiClient = createApiClient(globalThis.location?.origin ?? "http://localhost");

/** エラー応答の本文（api.md 5.6）を読む。形が違えば null。 */
export async function readErrorBody(response: {
	json(): Promise<unknown>;
}): Promise<ErrorBody | null> {
	try {
		const parsed = errorBodySchema.safeParse(await response.json());
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}
