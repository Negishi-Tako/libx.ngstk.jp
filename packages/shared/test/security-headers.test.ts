import { describe, expect, it } from "vitest";
import { buildHeadersFile } from "../src/headers-file";
import {
	classifyPath,
	parseCoverImageHosts,
	securityHeadersFor,
	serializePermissionsPolicy,
} from "../src/security-headers";

const options = { coverImageHosts: ["cover.openbd.jp"] };

describe("セキュリティヘッダの定義", () => {
	it("アプリの HTML", () => {
		expect(securityHeadersFor("app", options)).toMatchInlineSnapshot(`
			{
			  "Content-Security-Policy": "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; img-src 'self' https://cover.openbd.jp; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
			  "Cross-Origin-Opener-Policy": "same-origin",
			  "Permissions-Policy": "publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), hid=(), midi=(), accelerometer=(), gyroscope=(), magnetometer=(), display-capture=(), browsing-topics=()",
			  "Referrer-Policy": "strict-origin-when-cross-origin",
			  "Strict-Transport-Security": "max-age=31536000",
			  "X-Content-Type-Options": "nosniff",
			  "X-Frame-Options": "DENY",
			}
		`);
	});

	it("埋め込みだけ frame-ancestors * で、X-Frame-Options とスクリプトの許可が無い", () => {
		const headers = securityHeadersFor("embed", options);
		expect(headers).toMatchInlineSnapshot(`
			{
			  "Content-Security-Policy": "default-src 'none'; img-src 'self' https://cover.openbd.jp; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors *",
			  "Cross-Origin-Opener-Policy": "same-origin",
			  "Permissions-Policy": "publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), hid=(), midi=(), accelerometer=(), gyroscope=(), magnetometer=(), display-capture=(), browsing-topics=()",
			  "Referrer-Policy": "strict-origin-when-cross-origin",
			  "Strict-Transport-Security": "max-age=31536000",
			  "X-Content-Type-Options": "nosniff",
			  "X-Robots-Tag": "noindex",
			}
		`);
		expect(headers["Content-Security-Policy"]).toContain("frame-ancestors *");
		expect(headers["Content-Security-Policy"]).not.toContain("script-src");
		expect(headers).not.toHaveProperty("X-Frame-Options");
	});

	it("埋め込み以外は frame-ancestors 'none' と X-Frame-Options: DENY", () => {
		for (const responseClass of ["app", "publicPage", "api", "publicApi", "og"] as const) {
			const headers = securityHeadersFor(responseClass, options);
			expect(headers["Content-Security-Policy"], responseClass).toContain("frame-ancestors 'none'");
			expect(headers["X-Frame-Options"], responseClass).toBe("DENY");
		}
	});

	it("公開系に noindex、/og/* に CORP: cross-origin", () => {
		expect(securityHeadersFor("publicPage", options)["X-Robots-Tag"]).toBe("noindex");
		expect(securityHeadersFor("publicApi", options)["X-Robots-Tag"]).toBe("noindex");
		expect(securityHeadersFor("embed", options)["X-Robots-Tag"]).toBe("noindex");
		expect(securityHeadersFor("app", options)).not.toHaveProperty("X-Robots-Tag");
		expect(securityHeadersFor("api", options)).not.toHaveProperty("X-Robots-Tag");
		expect(securityHeadersFor("og", options)["Cross-Origin-Resource-Policy"]).toBe("cross-origin");
	});

	it("HSTS に includeSubDomains を付けない", () => {
		expect(securityHeadersFor("app", options)["Strict-Transport-Security"]).toBe(
			"max-age=31536000",
		);
	});

	it("Permissions-Policy", () => {
		expect(serializePermissionsPolicy()).toMatchInlineSnapshot(
			`"publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), hid=(), midi=(), accelerometer=(), gyroscope=(), magnetometer=(), display-capture=(), browsing-topics=()"`,
		);
	});

	it.each([
		["/", "app"],
		["/settings", "app"],
		["/terms", "app"],
		["/unknown/path", "app"],
		["/apix", "app"],
		["/embedded", "app"],
		["/users", "publicPage"],
		["/users/e2e_alice", "publicPage"],
		["/embed/users/e2e_alice", "embed"],
		["/api/v1/me", "api"],
		["/api/v1/nope", "api"],
		["/api", "api"],
		["/api/v1/publication", "api"],
		["/api/v1/public/users/x", "publicApi"],
		["/healthz", "api"],
		["/readyz", "api"],
		["/og/default.png", "og"],
		// 大文字違いでも同じ種別（E2E レビュー F-17）
		["/API/v1/me", "api"],
		["/Api/v1/Public/users/x", "publicApi"],
		["/Users/e2e_alice", "publicPage"],
		["/EMBED/Users/e2e_alice", "embed"],
	] as const)("classifyPath(%j) = %j", (path, expected) => {
		expect(classifyPath(path)).toBe(expected);
	});

	it("書影ホストの設定値を解釈する", () => {
		expect(parseCoverImageHosts("cover.openbd.jp")).toEqual(["cover.openbd.jp"]);
		expect(parseCoverImageHosts(" Cover.OpenBD.jp , img.example.com ")).toEqual([
			"cover.openbd.jp",
			"img.example.com",
		]);
		expect(parseCoverImageHosts(undefined)).toEqual([]);
		expect(parseCoverImageHosts("")).toEqual([]);
		// CSP に余計なソースを差し込める値は捨てる
		expect(
			parseCoverImageHosts("*, https://evil.example, a b, 'unsafe-inline', evil.example;x"),
		).toEqual([]);
	});
});

describe("_headers の生成", () => {
	it("/assets/* に nosniff、長期キャッシュ、CORP、sandbox つき CSP", () => {
		expect(buildHeadersFile()).toMatchInlineSnapshot(`
			"/assets/*
			  X-Content-Type-Options: nosniff
			  Cache-Control: public, max-age=31536000, immutable
			  Cross-Origin-Resource-Policy: same-origin
			  Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'self'; sandbox
			"
		`);
	});
});
