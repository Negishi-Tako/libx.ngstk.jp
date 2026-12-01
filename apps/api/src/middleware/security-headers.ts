import type { CspDirectives, ResponseClass } from "@libx/shared";
import {
	API_CSP,
	appCsp,
	CACHE_CONTROL,
	COMMON_HEADERS,
	classifyPath,
	embedCsp,
	parseCoverImageHosts,
	securityHeadersFor,
} from "@libx/shared";
import { createMiddleware } from "hono/factory";
import { secureHeaders } from "hono/secure-headers";
import type { MiddlewareHandler } from "hono/types";
import type { PublicEnv } from "../env";

/**
 * セキュリティヘッダを1か所で付ける（architecture.md 3.4）。値の正本は
 * packages/shared/src/security-headers.ts。エラー応答や 404 にも付くよう、最初に登録する。
 *
 * `hono/secure-headers` で表現できるもの（CSP、HSTS、nosniff、Referrer-Policy、COOP、CORP、
 * X-Frame-Options）はそれで付ける。表現できないもの（Permissions-Policy の
 * `publickey-credentials-create` が型に無い、X-Robots-Tag、Cache-Control）は下で自前で付ける。
 * 出力が正本の文字列と一致することは SEC-13 のテストで確かめる。
 */

type HonoCsp = NonNullable<
	NonNullable<Parameters<typeof secureHeaders>[0]>["contentSecurityPolicy"]
>;

/** `frame-ancestors` → `frameAncestors`。順序は保つ。 */
function toHonoCsp(directives: CspDirectives): HonoCsp {
	const result: Record<string, string[]> = {};
	for (const [name, sources] of directives) {
		const key = name.replace(/-([a-z])/g, (_match, char: string) => char.toUpperCase());
		result[key] = [...sources];
	}
	return result as HonoCsp;
}

/** 種別と書影ホストの組ごとに1つ作って使い回す。 */
const cache = new Map<string, MiddlewareHandler>();

function getSecureHeaders(
	responseClass: ResponseClass,
	coverImageHosts: string[],
): MiddlewareHandler {
	const key = `${responseClass}|${coverImageHosts.join(",")}`;
	let handler = cache.get(key);
	if (handler === undefined) {
		handler = buildSecureHeaders(responseClass, coverImageHosts);
		cache.set(key, handler);
	}
	return handler;
}

function buildSecureHeaders(
	responseClass: ResponseClass,
	coverImageHosts: string[],
): MiddlewareHandler {
	const options = { coverImageHosts };
	const csp =
		responseClass === "embed"
			? embedCsp(options)
			: responseClass === "app" || responseClass === "publicPage"
				? appCsp(options)
				: API_CSP;
	return secureHeaders({
		contentSecurityPolicy: toHonoCsp(csp),
		strictTransportSecurity: COMMON_HEADERS["Strict-Transport-Security"],
		xContentTypeOptions: COMMON_HEADERS["X-Content-Type-Options"],
		referrerPolicy: COMMON_HEADERS["Referrer-Policy"],
		crossOriginOpenerPolicy: COMMON_HEADERS["Cross-Origin-Opener-Policy"],
		crossOriginResourcePolicy: responseClass === "og" ? "cross-origin" : false,
		xFrameOptions: responseClass === "embed" ? false : "DENY",
		// quality.md 7章に無いヘッダは付けない
		crossOriginEmbedderPolicy: false,
		originAgentCluster: false,
		xDnsPrefetchControl: false,
		xDownloadOptions: false,
		xPermittedCrossDomainPolicies: false,
		xXssProtection: false,
	});
}

/** secureHeaders が付けないヘッダ。 */
const EXTRA_HEADER_NAMES = ["Permissions-Policy", "X-Robots-Tag"] as const;

export const securityHeaders = createMiddleware<PublicEnv>(async (c, next) => {
	const responseClass = classifyPath(c.req.path);
	const coverImageHosts = parseCoverImageHosts(c.env.COVER_IMAGE_HOSTS);

	await getSecureHeaders(responseClass, coverImageHosts)(c, next);

	const expected = securityHeadersFor(responseClass, { coverImageHosts });
	for (const name of EXTRA_HEADER_NAMES) {
		const value = expected[name];
		if (value === undefined) c.res.headers.delete(name);
		else c.res.headers.set(name, value);
	}
	// embed に X-Frame-Options が付いていたら（ハンドラが誤って付けた場合）消す
	if (responseClass === "embed") c.res.headers.delete("X-Frame-Options");

	// Cache-Control の既定値。公開系の成功応答（public, max-age=60）はハンドラが明示的に付ける
	if (!c.res.headers.has("Cache-Control")) {
		if (responseClass === "api" || responseClass === "publicApi") {
			c.res.headers.set("Cache-Control", CACHE_CONTROL.api);
		} else if ((c.res.headers.get("Content-Type") ?? "").startsWith("text/html")) {
			c.res.headers.set("Cache-Control", CACHE_CONTROL.html);
		}
	}
});
