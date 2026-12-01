/**
 * セキュリティヘッダの値の正本（quality.md 7章）。
 *
 * - Hono のミドルウェア（apps/api/src/middleware/security-headers.ts）
 * - `_headers` の生成（scripts/generate-headers.ts → headers-file.ts）
 * - ヘッダ検査のテスト（SEC-13、SEC-E1）
 *
 * がすべてこのモジュールの定数を使う。値を変えるときは設計書（quality.md 7章）を先に直す。
 */

/** CSP のディレクティブ。順序も出力に反映する。 */
export type CspDirectives = ReadonlyArray<readonly [name: string, sources: readonly string[]]>;

export function serializeCsp(directives: CspDirectives): string {
	return directives
		.map(([name, sources]) => (sources.length === 0 ? name : `${name} ${sources.join(" ")}`))
		.join("; ");
}

/** 応答の種別。パスから決まる（classifyPath）。 */
export type ResponseClass = "app" | "publicPage" | "embed" | "api" | "publicApi" | "og";

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

export interface SecurityHeaderOptions {
	/** 書影の許可ホスト（ホスト名のみ。例: cover.openbd.jp）。vars の COVER_IMAGE_HOSTS から渡す。 */
	coverImageHosts: readonly string[];
}

function coverSources(options: SecurityHeaderOptions): string[] {
	return options.coverImageHosts.map((host) => `https://${host}`);
}

/** CSP（アプリ: `/embed/*` 以外の HTML）。 */
export function appCsp(options: SecurityHeaderOptions): CspDirectives {
	return [
		["default-src", ["'self'"]],
		["script-src", ["'self'", TURNSTILE_ORIGIN]],
		["frame-src", [TURNSTILE_ORIGIN]],
		["img-src", ["'self'", ...coverSources(options)]],
		["style-src", ["'self'"]],
		["connect-src", ["'self'"]],
		["object-src", ["'none'"]],
		["base-uri", ["'none'"]],
		["form-action", ["'self'"]],
		["frame-ancestors", ["'none'"]],
	];
}

/** CSP（埋め込み: `/embed/*`）。スクリプトなし、どこからでも iframe に入れられる。 */
export function embedCsp(options: SecurityHeaderOptions): CspDirectives {
	return [
		["default-src", ["'none'"]],
		["img-src", ["'self'", ...coverSources(options)]],
		["style-src", ["'self'"]],
		["base-uri", ["'none'"]],
		["form-action", ["'none'"]],
		["frame-ancestors", ["*"]],
	];
}

/** CSP（API の応答、`/og/*`）。 */
export const API_CSP: CspDirectives = [
	["default-src", ["'none'"]],
	["frame-ancestors", ["'none'"]],
];

/** CSP（`/assets/*`。Worker を通らないので `_headers` で付ける）。 */
export const ASSETS_CSP: CspDirectives = [
	["default-src", ["'none'"]],
	["img-src", ["'self'"]],
	["style-src", ["'self'"]],
	["sandbox", []],
];

/** Permissions-Policy。パスキーの2機能を self のみ、他は無効。 */
export const PERMISSIONS_POLICY: ReadonlyArray<readonly [feature: string, allow: "self" | "none"]> =
	[
		["publickey-credentials-get", "self"],
		["publickey-credentials-create", "self"],
		["camera", "none"],
		["microphone", "none"],
		["geolocation", "none"],
		["payment", "none"],
		["usb", "none"],
		["bluetooth", "none"],
		["serial", "none"],
		["hid", "none"],
		["midi", "none"],
		["accelerometer", "none"],
		["gyroscope", "none"],
		["magnetometer", "none"],
		["display-capture", "none"],
		["browsing-topics", "none"],
	];

export function serializePermissionsPolicy(): string {
	return PERMISSIONS_POLICY.map(
		([feature, allow]) => `${feature}=${allow === "self" ? "(self)" : "()"}`,
	).join(", ");
}

/** 全種別に共通のヘッダ。`includeSubDomains` は付けない（親ドメインは別サイト）。 */
export const COMMON_HEADERS = {
	"Strict-Transport-Security": "max-age=31536000",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "strict-origin-when-cross-origin",
	"Cross-Origin-Opener-Policy": "same-origin",
} as const;

export const CACHE_CONTROL = {
	/** HTML の応答（デプロイ後に古い HTML が新しいアセットを参照しないように）。 */
	html: "no-cache",
	/** 公開系（`/users/*`、`/embed/*`、`/api/v1/public/*`）の成功応答。ブラウザだけがキャッシュする。 */
	public: "public, max-age=60",
	/** 公開系以外の API。 */
	api: "no-store",
	/** `/assets/*`（ハッシュつきのファイル名）。 */
	assets: "public, max-age=31536000, immutable",
} as const;

export const ROBOTS_NOINDEX = "noindex";

/**
 * パスから応答の種別を決める。
 * `/assets/*` は Worker を通らないので、ここには現れない（来た場合は app 扱い）。
 */
export function classifyPath(rawPathname: string): ResponseClass {
	// 大文字違いのパス（/API/v1/me など）にも、同じ種別のヘッダを付ける
	const pathname = rawPathname.toLowerCase();
	if (pathname === "/embed" || pathname.startsWith("/embed/")) return "embed";
	if (pathname === "/api/v1/public" || pathname.startsWith("/api/v1/public/")) return "publicApi";
	if (pathname === "/api" || pathname.startsWith("/api/")) return "api";
	if (pathname === "/healthz" || pathname === "/readyz") return "api";
	if (pathname === "/og" || pathname.startsWith("/og/")) return "og";
	if (pathname === "/users" || pathname.startsWith("/users/")) return "publicPage";
	return "app";
}

/**
 * 種別ごとに「必ず付くヘッダ」を返す。Cache-Control は応答の内容で変わるので含めない
 * （CACHE_CONTROL を参照）。`X-Frame-Options` は embed にだけ付けない。
 */
export function securityHeadersFor(
	responseClass: ResponseClass,
	options: SecurityHeaderOptions,
): Record<string, string> {
	const headers: Record<string, string> = {
		...COMMON_HEADERS,
		"Permissions-Policy": serializePermissionsPolicy(),
	};
	switch (responseClass) {
		case "app":
			headers["Content-Security-Policy"] = serializeCsp(appCsp(options));
			headers["X-Frame-Options"] = "DENY";
			break;
		case "publicPage":
			headers["Content-Security-Policy"] = serializeCsp(appCsp(options));
			headers["X-Frame-Options"] = "DENY";
			headers["X-Robots-Tag"] = ROBOTS_NOINDEX;
			break;
		case "embed":
			headers["Content-Security-Policy"] = serializeCsp(embedCsp(options));
			headers["X-Robots-Tag"] = ROBOTS_NOINDEX;
			break;
		case "api":
			headers["Content-Security-Policy"] = serializeCsp(API_CSP);
			headers["X-Frame-Options"] = "DENY";
			break;
		case "publicApi":
			headers["Content-Security-Policy"] = serializeCsp(API_CSP);
			headers["X-Frame-Options"] = "DENY";
			headers["X-Robots-Tag"] = ROBOTS_NOINDEX;
			break;
		case "og":
			headers["Content-Security-Policy"] = serializeCsp(API_CSP);
			headers["X-Frame-Options"] = "DENY";
			headers["Cross-Origin-Resource-Policy"] = "cross-origin";
			break;
	}
	return headers;
}

/** `/assets/*` に `_headers` で付けるヘッダ。 */
export const ASSETS_HEADERS: Record<string, string> = {
	"X-Content-Type-Options": "nosniff",
	"Cache-Control": CACHE_CONTROL.assets,
	"Cross-Origin-Resource-Policy": "same-origin",
	"Content-Security-Policy": serializeCsp(ASSETS_CSP),
};

/** vars の `COVER_IMAGE_HOSTS`（カンマ区切りのホスト名）を配列にする。ホスト名として不正な要素は捨てる。 */
export function parseCoverImageHosts(value: string | undefined): string[] {
	if (!value) return [];
	return value
		.split(",")
		.map((host) => host.trim().toLowerCase())
		.filter((host) =>
			/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host),
		);
}
