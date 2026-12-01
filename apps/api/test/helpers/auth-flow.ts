import { COOKIE_NAMES } from "@libx/shared";
import { SoftAuthenticator } from "./authenticator";
import type { CallOptions } from "./worker";
import { call, cookieHeader, setCookies } from "./worker";

/**
 * 認証のフローを HTTP 経由で通すヘルパ（ソフトウェア認証器を使う）。
 * 認証そのものを確かめるテスト用。ログイン済みの状態が要るだけなら fixtures の createSession を使う。
 */
let sequence = 0;

export interface Registered {
	username: string;
	authenticator: SoftAuthenticator;
	/** `call(path, { cookie })` に渡す値（セッション Cookie） */
	cookie: string;
	sessionToken: string;
	recoveryCodes: string[];
}

export interface OptionsResult {
	response: Response;
	options: { challenge: string; user: { id: string } };
	/** フロー Cookie の値（発行されなかった場合は undefined） */
	flow: string | undefined;
}

async function readOptions(response: Response): Promise<OptionsResult> {
	const flow = setCookies(response)[COOKIE_NAMES.flow]?.value;
	const options = response.ok
		? ((await response.clone().json()) as OptionsResult["options"])
		: { challenge: "", user: { id: "" } };
	return { response, options, flow };
}

export async function registerOptions(
	body: Record<string, unknown> = {},
	options: CallOptions = {},
): Promise<OptionsResult & { username: string }> {
	sequence += 1;
	const username = (body.username as string | undefined) ?? `test_reg_${sequence}`;
	const response = await call("/api/v1/auth/passkey/register/options", {
		method: "POST",
		body: {
			username,
			display_name: "テスト",
			terms_version: "1",
			turnstile_token: "token",
			...body,
		},
		...options,
	});
	return { ...(await readOptions(response)), username };
}

export function flowCookie(flow: string | undefined): string {
	return cookieHeader({ [COOKIE_NAMES.flow]: flow });
}

/** 登録を最後まで通す。失敗したら例外。 */
export async function register(
	body: Record<string, unknown> = {},
	options: CallOptions = {},
): Promise<Registered> {
	const authenticator = await SoftAuthenticator.create();
	const started = await registerOptions(body, options);
	if (!started.response.ok) throw new Error(`register/options failed: ${started.response.status}`);
	const response = await call("/api/v1/auth/passkey/register/verify", {
		method: "POST",
		cookie: flowCookie(started.flow),
		body: { response: await authenticator.register(started.options) },
		...options,
	});
	if (response.status !== 201) {
		throw new Error(`register/verify failed: ${response.status} ${await response.text()}`);
	}
	const sessionToken = setCookies(response)[COOKIE_NAMES.session]?.value ?? "";
	const data = (await response.json()) as { recovery_codes: string[] };
	return {
		username: started.username,
		authenticator,
		cookie: cookieHeader({ [COOKIE_NAMES.session]: sessionToken }),
		sessionToken,
		recoveryCodes: data.recovery_codes,
	};
}

export async function loginOptions(options: CallOptions = {}): Promise<OptionsResult> {
	return readOptions(
		await call("/api/v1/auth/passkey/login/options", { method: "POST", body: {}, ...options }),
	);
}

/** ログインを通す。応答をそのまま返す（成功なら 200 とセッション Cookie）。 */
export async function login(
	authenticator: SoftAuthenticator,
	options: CallOptions = {},
): Promise<{ response: Response; cookie: string; sessionToken: string }> {
	const started = await loginOptions(options);
	const response = await call("/api/v1/auth/passkey/login/verify", {
		method: "POST",
		cookie: flowCookie(started.flow),
		body: { response: await authenticator.authenticate(started.options) },
		...options,
	});
	const sessionToken = setCookies(response)[COOKIE_NAMES.session]?.value ?? "";
	return { response, sessionToken, cookie: cookieHeader({ [COOKIE_NAMES.session]: sessionToken }) };
}

/** 再認証を通す（現在のセッションの authenticated_at を更新する）。 */
export async function reauth(
	sessionCookieValue: string,
	authenticator: SoftAuthenticator,
	overrides: Parameters<SoftAuthenticator["authenticate"]>[1] = {},
): Promise<Response> {
	const started = await readOptions(
		await call("/api/v1/auth/reauth/options", {
			method: "POST",
			body: {},
			cookie: sessionCookieValue,
		}),
	);
	return call("/api/v1/auth/reauth/verify", {
		method: "POST",
		cookie: `${sessionCookieValue}; ${flowCookie(started.flow)}`,
		body: { response: await authenticator.authenticate(started.options, overrides) },
	});
}

/** パスキーを追加する。 */
export async function addPasskey(
	sessionCookieValue: string,
	label = "追加のパスキー",
): Promise<{
	response: Response;
	authenticator: SoftAuthenticator;
	newSessionToken: string | undefined;
}> {
	const authenticator = await SoftAuthenticator.create();
	const started = await readOptions(
		await call("/api/v1/me/passkeys/options", {
			method: "POST",
			body: {},
			cookie: sessionCookieValue,
		}),
	);
	const response = await call("/api/v1/me/passkeys/verify", {
		method: "POST",
		cookie: `${sessionCookieValue}; ${flowCookie(started.flow)}`,
		body: { label, response: await authenticator.register(started.options) },
	});
	return {
		response,
		authenticator,
		newSessionToken: setCookies(response)[COOKIE_NAMES.session]?.value,
	};
}
