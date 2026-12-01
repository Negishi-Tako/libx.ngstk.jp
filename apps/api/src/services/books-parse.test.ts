import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	normalizeAuthorName,
	normalizeAuthors,
	normalizeCoverUrl,
	normalizePublishedOn,
	sanitizeExternalText,
} from "./book-normalize";
import { decodeXmlText, parseNdlResponse } from "./ndl-parse";
import { parseOpenBdResponse, UpstreamFormatError } from "./openbd-parse";

const HOSTS = ["cover.openbd.jp"];
const ISBN = "9784780802047";

function openBd(
	summary: Record<string, unknown> | null,
	extra: Record<string, unknown> = {},
): string {
	return JSON.stringify([
		summary === null ? null : { onix: { big: "data" }, hanmoto: {}, summary, ...extra },
	]);
}

const SUMMARY = {
	isbn: ISBN,
	title: "おにぎりレシピ101",
	volume: "",
	series: "",
	publisher: "ポット出版",
	pubdate: "20140408",
	cover: "https://cover.openbd.jp/9784780802047.jpg",
	author: "山田玲子／著 水野菜生／英訳",
};

describe("外部の文字列の正規化", () => {
	it("[SEC-20] 制御文字・Bidi 制御・ゼロ幅文字・改行を取り除き、NFC にして、長さを切り詰める", () => {
		expect(sanitizeExternalText("a\u0000b\u202Ec\u200Bd\ne\u2028f", 100)).toBe("a b c d e f");
		expect(sanitizeExternalText("  がく\t\tせい  ", 100)).toBe("がく せい");
		expect(sanitizeExternalText("あ".repeat(500), 200)).toBe("あ".repeat(200));
		expect(sanitizeExternalText("👨\u200D👩\u200D👧".repeat(300), 200)).toBe(
			"👨\u200D👩\u200D👧".repeat(200),
		);
		expect(sanitizeExternalText("\u200B\u202E", 10)).toBe("");
		expect(sanitizeExternalText("\u200D", 10)).toBe("");
		for (const value of [undefined, null, 1, {}, ["a"]])
			expect(sanitizeExternalText(value, 10)).toBe("");
		// HTML はそのまま残す（出力時にエスケープする。ここでは変換しない）
		expect(sanitizeExternalText('<script>alert(1)</script> & "x"', 100)).toBe(
			'<script>alert(1)</script> & "x"',
		);
	});

	it("著者表記から役割と生没年を落とす", () => {
		expect(normalizeAuthorName("山田玲子／著")).toBe("山田玲子");
		expect(normalizeAuthorName("夏目漱石 著")).toBe("夏目漱石");
		expect(normalizeAuthorName("夏目, 漱石, 1867-1916")).toBe("夏目 漱石");
		expect(normalizeAuthorName("夏目,漱石,1867-1916")).toBe("夏目 漱石");
		expect(normalizeAuthorName("村上春樹 訳,")).toBe("村上春樹");
		expect(normalizeAuthorName("Tolkien, J. R. R.")).toBe("Tolkien J. R. R.");
		expect(normalizeAuthorName("  ")).toBe("");
		expect(normalizeAuthors(["a 著", "a", "", "b／訳", null, 3])).toEqual(["a", "b"]);
		expect(normalizeAuthors(Array.from({ length: 30 }, (_, i) => `著者${i}`))).toHaveLength(10);
		expect(normalizeAuthorName("あ".repeat(500))).toHaveLength(100);
	});

	it("出版年月を YYYY / YYYY-MM / YYYY-MM-DD にする", () => {
		expect(normalizePublishedOn("20140408")).toBe("2014-04-08");
		expect(normalizePublishedOn("200306")).toBe("2003-06");
		expect(normalizePublishedOn("2003")).toBe("2003");
		expect(normalizePublishedOn("2003.6")).toBe("2003-06");
		expect(normalizePublishedOn("2003-06-01")).toBe("2003-06-01");
		expect(normalizePublishedOn("1989.5")).toBe("1989-05");
		expect(normalizePublishedOn("2003-13")).toBe("2003");
		expect(normalizePublishedOn("昭和40")).toBe("");
		expect(normalizePublishedOn("")).toBe("");
		expect(normalizePublishedOn(2003)).toBe("");
		expect(normalizePublishedOn("2003<script>")).toBe("2003");
	});

	it("書影 URL は https かつ許可ホストのものだけを通す", () => {
		expect(normalizeCoverUrl("https://cover.openbd.jp/9784780802047.jpg", HOSTS)).toBe(
			"https://cover.openbd.jp/9784780802047.jpg",
		);
		for (const value of [
			"http://cover.openbd.jp/x.jpg",
			"https://evil.example/x.jpg",
			"https://cover.openbd.jp.evil.example/x.jpg",
			"https://evil.example/cover.openbd.jp/x.jpg",
			"https://cover.openbd.jp@evil.example/x.jpg",
			"https://user:pass@cover.openbd.jp/x.jpg",
			"https://cover.openbd.jp:8443/x.jpg",
			"//cover.openbd.jp/x.jpg",
			"javascript:alert(1)",
			"data:image/png;base64,AAAA",
			"/local/path.jpg",
			"",
			`https://cover.openbd.jp/${"a".repeat(600)}`,
			null,
			42,
		]) {
			expect(normalizeCoverUrl(value, HOSTS), String(value)).toBe("");
		}
		expect(normalizeCoverUrl("https://cover.openbd.jp/x.jpg", [])).toBe("");
		// 属性から抜け出せる文字はエンコードされる
		expect(
			normalizeCoverUrl('https://cover.openbd.jp/x.jpg" onerror="alert(1)', HOSTS),
		).not.toContain('"');
	});
});

describe("openBD の応答のパース", () => {
	it("正常な応答", () => {
		expect(parseOpenBdResponse(openBd(SUMMARY), ISBN, HOSTS)).toEqual({
			isbn13: ISBN,
			title: "おにぎりレシピ101",
			authors: ["山田玲子", "水野菜生"],
			publisher: "ポット出版",
			publishedOn: "2014-04-08",
			coverUrl: "https://cover.openbd.jp/9784780802047.jpg",
		});
	});

	it("収録なし（[null]、空の配列）は null", () => {
		expect(parseOpenBdResponse("[null]", ISBN, HOSTS)).toBeNull();
		expect(parseOpenBdResponse("[]", ISBN, HOSTS)).toBeNull();
	});

	it("欠損した項目は空になる。タイトルが無ければ収録なし扱い", () => {
		expect(parseOpenBdResponse(openBd({ isbn: ISBN, title: "題名だけ" }), ISBN, HOSTS)).toEqual({
			isbn13: ISBN,
			title: "題名だけ",
			authors: [],
			publisher: "",
			publishedOn: "",
			coverUrl: "",
		});
		expect(parseOpenBdResponse(openBd({ isbn: ISBN, title: "" }), ISBN, HOSTS)).toBeNull();
		expect(parseOpenBdResponse(openBd({ isbn: ISBN }), ISBN, HOSTS)).toBeNull();
		expect(
			parseOpenBdResponse(
				openBd({ ...SUMMARY, author: 5, publisher: null, pubdate: {} }),
				ISBN,
				HOSTS,
			),
		).toMatchObject({
			authors: [],
			publisher: "",
			publishedOn: "",
		});
	});

	it("要求した ISBN と違う本は採用しない", () => {
		expect(
			parseOpenBdResponse(openBd({ ...SUMMARY, isbn: "9784101010014" }), ISBN, HOSTS),
		).toBeNull();
		expect(parseOpenBdResponse(openBd({ ...SUMMARY, isbn: "x" }), ISBN, HOSTS)).toBeNull();
	});

	it("壊れた応答は UpstreamFormatError", () => {
		for (const text of [
			"",
			"{",
			"<html>",
			"null",
			'{"summary":{}}',
			'"text"',
			"[1]",
			'[{"summary":null}]',
			'[{"onix":{}}]',
		]) {
			expect(() => parseOpenBdResponse(text, ISBN, HOSTS), text).toThrow(UpstreamFormatError);
		}
	});

	it("[SEC-20] タイトル・著者・出版社の制御文字を除き、長すぎる文字列を切り詰める", () => {
		const book = parseOpenBdResponse(
			openBd({
				...SUMMARY,
				title: `長い\u202E題名\n${"あ".repeat(1000)}`,
				author: `悪意\u200Bの著者／著 ${"い".repeat(1000)}／訳`,
				publisher: "う".repeat(1000),
			}),
			ISBN,
			HOSTS,
		);
		expect(book?.title.length).toBe(200);
		expect(book?.title.startsWith("長い 題名 あ")).toBe(true);
		expect(book?.authors[0]).toBe("悪意 の著者");
		expect(book?.authors[1]?.length).toBe(100);
		expect(book?.publisher.length).toBe(100);
		expect(JSON.stringify(book)).not.toMatch(/[\u202E\u200B\n]/);
	});

	it("許可リスト外の書影 URL は捨てる", () => {
		for (const cover of [
			"https://evil.example/x.jpg",
			"http://cover.openbd.jp/x.jpg",
			"javascript:alert(1)",
			5,
		]) {
			expect(parseOpenBdResponse(openBd({ ...SUMMARY, cover }), ISBN, HOSTS)?.coverUrl).toBe("");
		}
	});
});

const RSS_HEAD =
	'<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcndl="http://ndl.go.jp/dcndl/terms/" xmlns:openSearch="http://a9.com/-/spec/opensearchrss/1.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><channel><title>検索結果</title><link>https://ndlsearch.ndl.go.jp/</link>';
const RSS_TAIL = "</channel></rss>";

const ITEM = `<item>
  <title>吾輩は猫である</title>
  <link>https://ndlsearch.ndl.go.jp/books/R100000002-I000004121728</link>
  <author>夏目漱石 著,</author>
  <dc:title>吾輩は猫である</dc:title>
  <dcndl:titleTranscription>ワガハイ ワ ネコ デ アル</dcndl:titleTranscription>
  <dc:creator>夏目漱石 著</dc:creator>
  <dc:publisher>新潮社</dc:publisher>
  <dcterms:issued xsi:type="dcterms:W3CDTF">2003</dcterms:issued>
  <dc:date>2003.6</dc:date>
  <dc:identifier xsi:type="dcndl:JPNO">20418888</dc:identifier>
  <dc:identifier xsi:type="dcndl:ISBN">978-4-10-101001-4</dc:identifier>
</item>`;

describe("NDL サーチの応答のパース", () => {
	it("正常な応答（複数の item、ISBN あり・なし、総件数）", () => {
		const xml = `${RSS_HEAD}<openSearch:totalResults>123</openSearch:totalResults>${ITEM}<item><title>古い本</title><dc:title>古い本 &amp; その続き &lt;上&gt;</dc:title><dc:creator>甲 著</dc:creator><dc:creator>乙 訳</dc:creator><dc:date>1950</dc:date></item>${RSS_TAIL}`;
		expect(parseNdlResponse(xml)).toEqual({
			total: 123,
			items: [
				{
					isbn13: "9784101010014",
					title: "吾輩は猫である",
					authors: ["夏目漱石"],
					publisher: "新潮社",
					publishedOn: "2003",
					coverUrl: "",
				},
				{
					isbn13: null,
					title: "古い本 & その続き <上>",
					authors: ["甲", "乙"],
					publisher: "",
					publishedOn: "1950",
					coverUrl: "",
				},
			],
		});
	});

	it("0件、item が1つ、総件数なし", () => {
		expect(
			parseNdlResponse(
				`${RSS_HEAD}<openSearch:totalResults>0</openSearch:totalResults>${RSS_TAIL}`,
			),
		).toEqual({ items: [], total: 0 });
		const one = parseNdlResponse(`${RSS_HEAD}${ITEM}${RSS_TAIL}`);
		expect(one.items).toHaveLength(1);
		expect(one.total).toBeNull();
	});

	it("欠損: タイトルの無い item は捨てる。不正な ISBN は無視する", () => {
		const xml = `${RSS_HEAD}<item><dc:creator>誰か</dc:creator></item><item><title>題</title><dc:identifier xsi:type="dcndl:ISBN">123</dc:identifier><dc:identifier xsi:type="dcndl:ISBN">4-10-101001-3</dc:identifier></item>${RSS_TAIL}`;
		expect(parseNdlResponse(xml).items).toEqual([
			{
				isbn13: "9784101010014",
				title: "題",
				authors: [],
				publisher: "",
				publishedOn: "",
				coverUrl: "",
			},
		]);
	});

	it("壊れた応答、RSS でない応答（エラー XML、HTML）は UpstreamFormatError", () => {
		for (const text of [
			"",
			"not xml",
			"<rss><channel>",
			'<?xml version="1.0"?><error><code>429</code><message>Too Many Requests</message></error>',
			"<html><body>error</body></html>",
			"<rss></rss>",
			"{}",
		]) {
			expect(() => parseNdlResponse(text), text).toThrow(UpstreamFormatError);
		}
	});

	it("実体参照を展開しない: DOCTYPE や ENTITY を含む文書は拒否する", () => {
		const billionLaughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><rss><channel><item><title>&lol3;</title></item></channel></rss>`;
		const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&xxe;</title></item></channel></rss>`;
		expect(() => parseNdlResponse(billionLaughs)).toThrow(UpstreamFormatError);
		expect(() => parseNdlResponse(xxe)).toThrow(UpstreamFormatError);
		expect(() => parseNdlResponse(xxe.replace("DOCTYPE", "doctype"))).toThrow(UpstreamFormatError);
	});

	it("実体参照を展開しない: 未定義の実体はそのままの文字列で残り、定義済みの5つと数値参照だけを戻す", () => {
		const xml = `${RSS_HEAD}<item><title>&xxe; &lol; A&amp;B &#x3042;&#12356; &lt;b&gt; &quot;q&quot; &apos;a&apos; &amp;lt;</title></item>${RSS_TAIL}`;
		expect(parseNdlResponse(xml).items[0]?.title).toBe("&xxe; &lol; A&B あい <b> \"q\" 'a' &lt;");
		expect(decodeXmlText("&#0;&#xD800;&#x110000;&#99999999;x")).toBe("&#99999999;x");
		// 数値参照で作った制御文字は、文字の規則で取り除かれる
		const control = `${RSS_HEAD}<item><title>a&#x202E;b&#10;c</title></item>${RSS_TAIL}`;
		expect(parseNdlResponse(control).items[0]?.title).toBe("a b c");
	});

	it("[SEC-20] 長すぎる文字列を切り詰め、多すぎる著者と item を制限する", () => {
		const creators = Array.from({ length: 50 }, (_, i) => `<dc:creator>著者${i}</dc:creator>`).join(
			"",
		);
		const items = Array.from({ length: 300 }, (_, i) => `<item><title>本${i}</title></item>`).join(
			"",
		);
		const xml = `${RSS_HEAD}<item><title>${"あ".repeat(5000)}</title>${creators}<dc:publisher>${"い".repeat(5000)}</dc:publisher></item>${items}${RSS_TAIL}`;
		const result = parseNdlResponse(xml);
		expect(result.items).toHaveLength(100);
		expect(result.items[0]?.title).toHaveLength(200);
		expect(result.items[0]?.authors).toHaveLength(10);
		expect(result.items[0]?.publisher).toHaveLength(100);
	});
});

describe("NDL サーチの実物の応答（2026-11-30 に取得したもの。fixtures/）", () => {
	const read = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

	it("タイトル検索の応答をパースできる（総件数、複数の著者、ISBN の無い本）", () => {
		const result = parseNdlResponse(read("ndl-title-search.xml"));
		expect(result.total).toBe(989);
		expect(result.items).toHaveLength(2);
		expect(result.items[0]).toEqual({
			isbn13: null,
			title: "青い目の坊っちゃん",
			authors: ["Stocker John", "宇野 輝雄"],
			publisher: "早川書房",
			publishedOn: "1970",
			coverUrl: "",
		});
		for (const item of result.items) {
			expect(item.title.length).toBeGreaterThan(0);
			expect(item.publishedOn).toMatch(/^([0-9]{4}(-[0-9]{2}){0,2})?$/);
		}
	});

	it("ISBN 検索の応答から、要求した ISBN の本が取れる（ISBN-10 やハイフンつきの表記も正規化される）", () => {
		const result = parseNdlResponse(read("ndl-isbn-9784101010014.xml"));
		expect(result.total).toBe(4);
		expect(result.items).toHaveLength(4);
		const book = result.items.find((item) => item.isbn13 === "9784101010014");
		expect(book).toMatchObject({
			title: "吾輩は猫である",
			authors: ["夏目 漱石"],
			publisher: "新潮社",
		});
		expect(book?.publishedOn).toBe("2003-06");
		// 4件とも同じ本（ISBN の表記が違うだけ）
		expect(result.items.map((item) => item.isbn13)).toEqual(Array(4).fill("9784101010014"));
	});
});
