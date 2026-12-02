import { recommendedEmbedSize, safeCoverUrl } from "@libx/shared";
import { describe, expect, it } from "vitest";

import { formatDate, formatDateShort, todayLocal, yearOf } from "./dates";
import { buildEmbedCode } from "./embed";

describe("safeCoverUrl", () => {
	it("https かつ許可ホストの URL だけを通す", () => {
		expect(safeCoverUrl("https://cover.openbd.jp/9784780802047.jpg")).toBe(
			"https://cover.openbd.jp/9784780802047.jpg",
		);
	});

	it.each([
		["http", "http://cover.openbd.jp/a.jpg"],
		["許可していないホスト", "https://evil.example/a.jpg"],
		["許可ホストを含むだけのホスト", "https://cover.openbd.jp.evil.example/a.jpg"],
		["ユーザー情報つき", "https://cover.openbd.jp@evil.example/a.jpg"],
		["資格情報つき", "https://user:pass@cover.openbd.jp/a.jpg"],
		["ポートつき", "https://cover.openbd.jp:8443/a.jpg"],
		["javascript:", "javascript:alert(1)"],
		["data:", "data:image/png;base64,AAAA"],
		["相対パス", "/assets/a.jpg"],
		["空", ""],
	])("%s は捨てる", (_label, value) => {
		expect(safeCoverUrl(value)).toBeUndefined();
	});

	it("undefined / null は undefined", () => {
		expect(safeCoverUrl(undefined)).toBeUndefined();
		expect(safeCoverUrl(null)).toBeUndefined();
	});
});

describe("dates", () => {
	it("端末の現地時間の日付を YYYY-MM-DD にする", () => {
		expect(todayLocal(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
	});

	it("表示用に整形する", () => {
		expect(formatDate("2026-11-03")).toBe("2026年11月3日");
		expect(formatDate(undefined)).toBe("");
		expect(formatDateShort("2026-11-03")).toBe("2026.11.03");
		expect(yearOf("2026-11-03")).toBe("2026");
	});
});

describe("embed", () => {
	it("iframe のコードに view・limit・theme と推奨の高さが入る", () => {
		const code = buildEmbedCode({
			username: "test_reader",
			view: "shelf",
			limit: 12,
			theme: "dark",
		});
		const size = recommendedEmbedSize("shelf", 12);
		expect(code).toContain(
			'src="https://libx.ngstk.jp/embed/users/test_reader?view=shelf&amp;limit=12&amp;theme=dark"',
		);
		expect(code).toContain(`width="${size.width}" height="${size.height}"`);
		expect(code).not.toContain("<script");
	});

	it("冊数が増えると推奨の高さも増える", () => {
		expect(recommendedEmbedSize("shelf", 30).height).toBeGreaterThan(
			recommendedEmbedSize("shelf", 6).height,
		);
		expect(recommendedEmbedSize("reading", 12).height).toBeGreaterThan(
			recommendedEmbedSize("reading", 6).height,
		);
	});
});
