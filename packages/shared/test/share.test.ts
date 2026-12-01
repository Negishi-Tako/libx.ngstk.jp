import { describe, expect, it } from "vitest";
import { buildShareIntent, weightedLength, X_URL_WEIGHT, X_WEIGHTED_LIMIT } from "../src/share";

const base = {
	kind: "started",
	bookTitle: "吾輩は猫である",
	username: "e2e_alice",
	profileVisibility: "public",
	readingVisibility: "public",
} as const;

describe("buildShareIntent", () => {
	it("記録が非公開ならボタンを出さない（プロフィールの設定によらない）", () => {
		expect(buildShareIntent({ ...base, readingVisibility: "private" })).toBeNull();
		expect(
			buildShareIntent({ ...base, readingVisibility: "private", profileVisibility: "private" }),
		).toBeNull();
	});

	it("記録もプロフィールも公開なら図書館の URL を付ける", () => {
		const intent = buildShareIntent(base);
		expect(intent).toEqual({
			text: "『吾輩は猫である』を読み始めました #libx",
			url: "https://libx.ngstk.jp/users/e2e_alice",
			intentUrl: expect.stringMatching(/^https:\/\/x\.com\/intent\/tweet\?/),
		});
		const params = new URL(intent?.intentUrl ?? "").searchParams;
		expect(params.get("text")).toBe("『吾輩は猫である』を読み始めました #libx");
		expect(params.get("url")).toBe("https://libx.ngstk.jp/users/e2e_alice");
	});

	it("プロフィールが非公開なら URL を入れない", () => {
		const intent = buildShareIntent({ ...base, profileVisibility: "private" });
		expect(intent?.text).toBe("『吾輩は猫である』を読み始めました #libx");
		expect(intent).not.toHaveProperty("url");
		const params = new URL(intent?.intentUrl ?? "").searchParams;
		expect(params.get("url")).toBeNull();
		expect(intent?.intentUrl).not.toContain("libx.ngstk.jp");
	});

	it("読了は「読み終わりました」", () => {
		expect(buildShareIntent({ ...base, kind: "finished" })?.text).toBe(
			"『吾輩は猫である』を読み終わりました #libx",
		);
	});

	it("記号を含むタイトルをエンコードし、Intent の引数を増やせない", () => {
		const bookTitle = 'A&B=C #tag? "quote" <b> 100% +1&url=https://evil.example';
		const intent = buildShareIntent({ ...base, bookTitle });
		const url = new URL(intent?.intentUrl ?? "");
		expect(url.origin + url.pathname).toBe("https://x.com/intent/tweet");
		expect([...url.searchParams.keys()].sort()).toEqual(["text", "url"]);
		expect(url.searchParams.get("text")).toBe(`『${bookTitle}』を読み始めました #libx`);
		expect(url.searchParams.get("url")).toBe("https://libx.ngstk.jp/users/e2e_alice");
	});

	it("タイトル中の改行や連続した空白は1つの空白にする", () => {
		expect(buildShareIntent({ ...base, bookTitle: " 上巻\n  下巻 " })?.text).toBe(
			"『上巻 下巻』を読み始めました #libx",
		);
	});

	it("長いタイトルは、URL を含めて上限に収まるよう末尾を省略する", () => {
		const bookTitle = "長".repeat(200);
		const withUrl = buildShareIntent({ ...base, bookTitle });
		expect(withUrl?.text.endsWith("…』を読み始めました #libx")).toBe(true);
		expect(weightedLength(withUrl?.text ?? "") + 1 + X_URL_WEIGHT).toBeLessThanOrEqual(
			X_WEIGHTED_LIMIT,
		);

		const withoutUrl = buildShareIntent({ ...base, bookTitle, profileVisibility: "private" });
		expect(weightedLength(withoutUrl?.text ?? "")).toBeLessThanOrEqual(X_WEIGHTED_LIMIT);
		// URL が無いぶん、長く残せる
		expect((withoutUrl?.text.length ?? 0) > (withUrl?.text.length ?? 0)).toBe(true);
	});

	it("上限ちょうどのタイトルは省略しない", () => {
		const overhead = weightedLength("『』を読み始めました #libx");
		const fit = "a".repeat(X_WEIGHTED_LIMIT - overhead);
		expect(buildShareIntent({ ...base, bookTitle: fit, profileVisibility: "private" })?.text).toBe(
			`『${fit}』を読み始めました #libx`,
		);
		expect(
			buildShareIntent({ ...base, bookTitle: `${fit}a`, profileVisibility: "private" })?.text,
		).toContain("…");
	});

	it("絵文字を途中で切らない", () => {
		const family = "👨\u200D👩\u200D👧";
		const intent = buildShareIntent({ ...base, bookTitle: family.repeat(200) });
		const title = intent?.text.slice(1, intent.text.indexOf("…")) ?? "";
		expect(title.length % family.length).toBe(0);
		expect(title.replaceAll(family, "")).toBe("");
	});
});
