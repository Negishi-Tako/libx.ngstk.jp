import { describe, expect, it } from "vitest";
import { DEFAULT_COVER_IMAGE_HOSTS, safeCoverUrl } from "../src/cover";
import { buildEmbedUrl, recommendedEmbedSize } from "../src/embed";

describe("safeCoverUrl", () => {
	it("https かつ許可ホストの URL だけを通す", () => {
		expect(DEFAULT_COVER_IMAGE_HOSTS).toEqual(["cover.openbd.jp"]);
		expect(safeCoverUrl("https://cover.openbd.jp/9784780802047.jpg")).toBe(
			"https://cover.openbd.jp/9784780802047.jpg",
		);
		for (const url of [
			undefined,
			null,
			"",
			"http://cover.openbd.jp/x.jpg",
			"https://evil.example/x.jpg",
			"https://cover.openbd.jp.evil.example/x.jpg",
			"https://cover.openbd.jp@evil.example/x.jpg",
			"https://cover.openbd.jp:8443/x.jpg",
			"javascript:alert(1)",
			"data:image/png;base64,AAAA",
			"//cover.openbd.jp/x.jpg",
		]) {
			expect(safeCoverUrl(url), String(url)).toBeUndefined();
		}
		expect(safeCoverUrl("https://img.example/x.jpg", ["img.example"])).toBe(
			"https://img.example/x.jpg",
		);
		expect(safeCoverUrl("https://cover.openbd.jp/x.jpg", [])).toBeUndefined();
	});
});

describe("埋め込みの寸法と URL", () => {
	it("view と limit から推奨の高さを出す（limit は 1〜30 に丸める）", () => {
		expect(recommendedEmbedSize("shelf", 12)).toEqual({ width: 480, height: 112 + 2 * 216 });
		expect(recommendedEmbedSize("shelf", 1)).toEqual({ width: 480, height: 112 + 216 });
		expect(recommendedEmbedSize("shelf", 9)).toEqual({ width: 480, height: 112 + 216 });
		expect(recommendedEmbedSize("shelf", 10)).toEqual({ width: 480, height: 112 + 2 * 216 });
		expect(recommendedEmbedSize("shelf", 30)).toEqual({ width: 480, height: 112 + 4 * 216 });
		expect(recommendedEmbedSize("shelf", 5)).toEqual({ width: 480, height: 112 + 216 });
		expect(recommendedEmbedSize("reading", 3)).toEqual({ width: 480, height: 112 + 3 * 84 });
		expect(recommendedEmbedSize("shelf", 999)).toEqual(recommendedEmbedSize("shelf", 30));
		expect(recommendedEmbedSize("shelf", 0)).toEqual(recommendedEmbedSize("shelf", 12));
		expect(recommendedEmbedSize("shelf", 1.5)).toEqual(recommendedEmbedSize("shelf", 12));
	});

	it("埋め込み URL を組み立てる", () => {
		expect(buildEmbedUrl("e2e_alice", "shelf", 12, "light")).toBe(
			"https://libx.ngstk.jp/embed/users/e2e_alice?view=shelf&limit=12&theme=light",
		);
		expect(buildEmbedUrl("e2e_alice", "reading", 99, "dark")).toBe(
			"https://libx.ngstk.jp/embed/users/e2e_alice?view=reading&limit=30&theme=dark",
		);
	});
});
