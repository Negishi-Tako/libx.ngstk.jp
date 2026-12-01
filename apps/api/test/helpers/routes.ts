/**
 * API のルート一覧（api.md 5章）。全ルートに同じ性質を確かめるテスト
 * （CSRF の検査、未ログインは 401、スタブは 501 など）が使う。
 *
 * - ルートを足したらここにも足す
 * - スタブを実装に置き換えたら `implemented: true` にする（「未実装は 501」のテストから外れる）
 */
export type RouteAuth =
	/** 認証不要 */
	| "none"
	/** 有効なセッション（scope=full）が必要 */
	| "session"
	/** 復旧セッション（scope=recovery）でも可 */
	| "session-or-recovery";

export interface RouteSpec {
	method: "GET" | "POST" | "PATCH" | "DELETE";
	path: string;
	auth: RouteAuth;
	/** 検証を通る入力の例（JSON 本文）。本文の無いルートは省略 */
	body?: unknown;
	implemented: boolean;
}

export const SAMPLE_ID = "0193a5b0-7c3e-7d4a-9b1c-2f3e4d5c6b7a";

const registrationResponse = {
	id: "Y3JlZGVudGlhbC1pZA",
	rawId: "Y3JlZGVudGlhbC1pZA",
	type: "public-key",
	response: { clientDataJSON: "e30", attestationObject: "o2M" },
	clientExtensionResults: {},
};

const authenticationResponse = {
	id: "Y3JlZGVudGlhbC1pZA",
	rawId: "Y3JlZGVudGlhbC1pZA",
	type: "public-key",
	response: { clientDataJSON: "e30", authenticatorData: "SZYN", signature: "MEUC" },
	clientExtensionResults: {},
};

export const PRIVATE_ROUTES: RouteSpec[] = [
	// 5.1 認証
	{ method: "GET", path: "/api/v1/auth/config", auth: "none", implemented: true },
	{
		method: "GET",
		path: "/api/v1/auth/username-available?username=test_alice",
		auth: "none",
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/auth/passkey/register/options",
		auth: "none",
		body: {
			username: "test_alice",
			display_name: "アリス",
			terms_version: "1",
			turnstile_token: "token",
		},
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/auth/passkey/register/verify",
		auth: "none",
		body: { response: registrationResponse },
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/auth/passkey/login/options",
		auth: "none",
		body: {},
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/auth/passkey/login/verify",
		auth: "none",
		body: { response: authenticationResponse },
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/auth/reauth/options",
		auth: "session",
		body: {},
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/auth/reauth/verify",
		auth: "session",
		body: { response: authenticationResponse },
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/auth/recovery",
		auth: "none",
		body: { recovery_code: "AAAA-BBBB-CCCC-DDDD" },
		implemented: true,
	},
	{ method: "POST", path: "/api/v1/auth/logout", auth: "session-or-recovery", implemented: true },

	// 5.2 自分のアカウント
	{ method: "GET", path: "/api/v1/me", auth: "session-or-recovery", implemented: true },
	{
		method: "PATCH",
		path: "/api/v1/me",
		auth: "session",
		body: { display_name: "アリス" },
		implemented: true,
	},
	{
		method: "DELETE",
		path: "/api/v1/me",
		auth: "session",
		body: { confirm_username: "test_alice" },
		implemented: true,
	},
	{ method: "GET", path: "/api/v1/me/export", auth: "session", implemented: true },
	{ method: "GET", path: "/api/v1/me/passkeys", auth: "session-or-recovery", implemented: true },
	{
		method: "POST",
		path: "/api/v1/me/passkeys/options",
		auth: "session-or-recovery",
		body: {},
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/me/passkeys/verify",
		auth: "session-or-recovery",
		body: { label: "ノート PC", response: registrationResponse },
		implemented: true,
	},
	{
		method: "PATCH",
		path: `/api/v1/me/passkeys/${SAMPLE_ID}`,
		auth: "session",
		body: { label: "スマホ" },
		implemented: true,
	},
	{
		method: "DELETE",
		path: `/api/v1/me/passkeys/${SAMPLE_ID}`,
		auth: "session",
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/me/recovery-codes",
		auth: "session",
		body: {},
		implemented: true,
	},
	{ method: "GET", path: "/api/v1/me/sessions", auth: "session", implemented: true },
	{ method: "DELETE", path: "/api/v1/me/sessions", auth: "session", implemented: true },
	{
		method: "DELETE",
		path: `/api/v1/me/sessions/${SAMPLE_ID}`,
		auth: "session",
		implemented: true,
	},

	// 5.3 本
	{ method: "GET", path: "/api/v1/books/search?q=%E7%8C%AB", auth: "session", implemented: true },
	{
		method: "GET",
		path: "/api/v1/books/lookup?isbn=9784101010014",
		auth: "session",
		implemented: true,
	},
	{
		method: "POST",
		path: "/api/v1/books",
		auth: "session",
		body: { title: "手入力の本", authors: ["著者"] },
		implemented: true,
	},

	// 5.4 読書記録
	{ method: "GET", path: "/api/v1/me/readings", auth: "session", implemented: true },
	{
		method: "POST",
		path: "/api/v1/me/readings",
		auth: "session",
		body: { book_id: SAMPLE_ID, status: "reading", started_on: "2026-11-30" },
		implemented: true,
	},
	{ method: "GET", path: `/api/v1/me/readings/${SAMPLE_ID}`, auth: "session", implemented: true },
	{
		method: "PATCH",
		path: `/api/v1/me/readings/${SAMPLE_ID}`,
		auth: "session",
		body: { status: "finished", finished_on: "2026-11-30" },
		implemented: true,
	},
	{
		method: "DELETE",
		path: `/api/v1/me/readings/${SAMPLE_ID}`,
		auth: "session",
		implemented: true,
	},
];

/** 5.5 公開（Cookie を読まない。状態変更ルートは無い）。 */
export const PUBLIC_ROUTES: Array<
	Pick<RouteSpec, "path" | "implemented"> & { kind: "json" | "html" }
> = [
	{ path: "/healthz", kind: "json", implemented: true },
	{ path: "/readyz", kind: "json", implemented: true },
	{ path: "/api/v1/public/users/test_alice", kind: "json", implemented: true },
	{ path: "/api/v1/public/users/test_alice/readings", kind: "json", implemented: true },
	{ path: "/users/test_alice", kind: "html", implemented: true },
	{ path: "/embed/users/test_alice", kind: "html", implemented: true },
];

export const STATE_CHANGING_ROUTES = PRIVATE_ROUTES.filter((route) => route.method !== "GET");
