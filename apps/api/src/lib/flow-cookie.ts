import { base64UrlToText, COOKIE_NAMES, LIMITS, textToBase64Url } from "@libx/shared";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { hmacSha256Base64Url, verifyHmacSha256 } from "./hmac";

/**
 * 認証フロー用の署名つき Cookie `__Host-libx_flow`（architecture.md 7.2）。
 *
 * - 値は `base64url(JSON) + "." + base64url(HMAC-SHA256)`。鍵は `FLOW_SIGNING_KEY`（この用途だけ）
 * - 有効期限 `exp`（発行 + 300秒、UNIX 秒）は署名されたペイロードの中に入れる。Cookie の Max-Age には頼らない
 * - 検証では `exp > now` と `exp - now <= 300` の両方を確かめる
 * - 属性は `HttpOnly; Secure; SameSite=Strict; Path=/`。`__Host-` 接頭辞を外さない。Path を絞らない
 * - **読んでよいのは4つの verify エンドポイントだけ**（register/verify、login/verify、reauth/verify、
 *   me/passkeys/verify）。verify の後は成否にかかわらず消す
 */
export type FlowKind = "register" | "login" | "add" | "reauth";

interface FlowBase {
	v: 1;
	challenge: string;
	/** UNIX 秒 */
	exp: number;
}

export type FlowPayload =
	| (FlowBase & {
			kind: "register";
			username: string;
			displayName: string;
			userHandle: string;
			termsVersion: string;
	  })
	| (FlowBase & { kind: "login" })
	| (FlowBase & { kind: "add"; userId: string; sessionId: string })
	| (FlowBase & { kind: "reauth"; userId: string; sessionId: string });

export type FlowPayloadOf<K extends FlowKind> = Extract<FlowPayload, { kind: K }>;

type FlowInput<K extends FlowKind> = Omit<FlowPayloadOf<K>, "v" | "exp">;

export function unixSeconds(date: Date): number {
	return Math.floor(date.getTime() / 1000);
}

export async function signFlow(payload: FlowPayload, key: string): Promise<string> {
	const body = textToBase64Url(JSON.stringify(payload));
	return `${body}.${await hmacSha256Base64Url(key, body)}`;
}

/** フロー Cookie を発行する。戻り値は `exp`（UNIX 秒）。 */
export async function issueFlowCookie<K extends FlowKind>(
	c: Context,
	key: string,
	input: FlowInput<K>,
	now: Date,
): Promise<number> {
	const exp = unixSeconds(now) + LIMITS.flowTtlSeconds;
	const payload = { ...input, v: 1, exp } as unknown as FlowPayload;
	setCookie(c, COOKIE_NAMES.flow, await signFlow(payload, key), {
		httpOnly: true,
		secure: true,
		sameSite: "Strict",
		path: "/",
		maxAge: LIMITS.flowTtlSeconds,
	});
	return exp;
}

export function clearFlowCookie(c: Context): void {
	deleteCookie(c, COOKIE_NAMES.flow, {
		path: "/",
		secure: true,
		httpOnly: true,
		sameSite: "Strict",
	});
}

function isString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 512;
}

/**
 * 値を検証してペイロードを返す。次のいずれでも null（呼び出し側は `401 authentication_failed`）:
 * 形式の不正、署名の不一致、`v` 違い、種別の取り違え、期限切れ、期限が 300秒より先。
 */
export async function verifyFlow<K extends FlowKind>(
	value: string | undefined,
	key: string,
	kind: K,
	now: Date,
): Promise<FlowPayloadOf<K> | null> {
	if (value === undefined || value.length > 4096) return null;
	const parts = value.split(".");
	if (parts.length !== 2) return null;
	const [body, signature] = parts;
	if (!body || !signature) return null;
	if (!(await verifyHmacSha256(key, body, signature))) return null;

	const text = base64UrlToText(body);
	if (text === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const payload = parsed as Record<string, unknown>;

	if (payload.v !== 1) return null;
	if (payload.kind !== kind) return null;
	if (!isString(payload.challenge)) return null;
	if (typeof payload.exp !== "number" || !Number.isInteger(payload.exp)) return null;
	const remaining = payload.exp - unixSeconds(now);
	if (remaining <= 0 || remaining > LIMITS.flowTtlSeconds) return null;

	if (kind === "register") {
		if (
			!isString(payload.username) ||
			!isString(payload.displayName) ||
			!isString(payload.userHandle) ||
			!isString(payload.termsVersion)
		) {
			return null;
		}
	}
	if (kind === "add" || kind === "reauth") {
		if (!isString(payload.userId) || !isString(payload.sessionId)) return null;
	}
	return payload as unknown as FlowPayloadOf<K>;
}

/**
 * verify エンドポイント用のミドルウェア。**ルートの先頭**（レート制限・セッションの検査・入力の検証より前）
 * に置く。応答にフロー Cookie の削除を必ず含めるので、verify が手前の検査で弾かれた場合（429、401、422）
 * でも、成否にかかわらず Cookie が消える。リクエストの Cookie の読み取り（consumeFlowCookie）には影響しない。
 */
export const clearFlowCookieOnVerify = createMiddleware(async (c, next) => {
	clearFlowCookie(c);
	await next();
});

/**
 * verify エンドポイント用: Cookie を読んで検証結果を返す。
 * Cookie の削除は clearFlowCookieOnVerify が行う（ルートの先頭に必ず置くこと）。
 */
export async function consumeFlowCookie<K extends FlowKind>(
	c: Context,
	key: string,
	kind: K,
	now: Date,
): Promise<FlowPayloadOf<K> | null> {
	return verifyFlow(getCookie(c, COOKIE_NAMES.flow), key, kind, now);
}
