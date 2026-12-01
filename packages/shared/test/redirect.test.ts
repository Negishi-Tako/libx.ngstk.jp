import { describe, expect, it } from "vitest";
import { isSafeRedirectPath, safeRedirectPath } from "../src/redirect";

describe("画面遷移先の検証", () => {
	it.each([
		["https://evil.example"],
		["http://evil.example/path"],
		["//evil.example"],
		["/\\evil.example"],
		["javascript:alert(1)"],
		["JaVaScRiPt:alert(1)"],
		["data:text/html,<script>alert(1)</script>"],
		["\\\\evil.example"],
		["evil.example"],
		["settings"],
		[""],
		[" /settings"],
		["/\t/evil.example"],
		["/\n/evil.example"],
		["/\r/evil.example"],
		["/path\\..\\evil"],
		["/\u202Eevil"],
		["/\u200Bevil"],
		[`/${"a".repeat(2001)}`],
		// 正規化で別のパスに変わる書き方（実装レビュー W-08、W-01）
		["/.//evil.example"],
		["/./settings"],
		["/a//b"],
		["/users/../me"],
		["/users/.."],
		["/users/..%2F..%2Fme"],
		["/users/..%2f..%2fme"],
		["/readings/..%2F..%2Fme"],
		["/users/%2e%2e/me"],
		["/users/%2E%2E%2Fme"],
		["/a%5Cb"],
		["/x/./y"],
	])("[SEC-22] 外部や不正な遷移先 %j を拒否する", (value) => {
		expect(isSafeRedirectPath(value)).toBe(false);
		expect(safeRedirectPath(value)).toBe("/");
		expect(safeRedirectPath(value, "/shelf")).toBe("/shelf");
	});

	it.each([[undefined], [null], [42], [["/settings"]], [{ path: "/settings" }]])(
		"[SEC-22] 文字列以外 %j を拒否する",
		(value) => {
			expect(isSafeRedirectPath(value)).toBe(false);
			expect(safeRedirectPath(value)).toBe("/");
		},
	);

	it.each([
		["/"],
		["/settings"],
		["/users/e2e_alice"],
		["/shelf?status=reading&cursor=abc"],
		["/settings#passkeys"],
		["/users/e2e_alice/"],
		// クエリとフラグメントの中の .. や // はパスではないので通す
		["/shelf?q=a/../b&u=//x"],
		["/shelf#a//b"],
		["/本棚"],
	])("[SEC-22] サイト内のパス %j は通す", (value) => {
		expect(isSafeRedirectPath(value)).toBe(true);
		expect(safeRedirectPath(value)).toBe(value);
	});
});
