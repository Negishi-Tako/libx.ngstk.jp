import { describe, expect, it } from "vitest";
import {
	bookAuthorSchema,
	bookTitleSchema,
	displayNameSchema,
	passkeyLabelSchema,
} from "../src/schemas/common";
import {
	checkBookAuthor,
	checkBookTitle,
	checkDisplayName,
	checkPasskeyLabel,
	graphemeLength,
	stripForbiddenCharacters,
} from "../src/text";

const checks = [
	["表示名", checkDisplayName, displayNameSchema],
	["パスキーのラベル", checkPasskeyLabel, passkeyLabelSchema],
	["手入力のタイトル", checkBookTitle, bookTitleSchema],
	["手入力の著者", checkBookAuthor, bookAuthorSchema],
] as const;

const forbiddenCharacters: Array<[string, string]> = [
	["NUL", "a\u0000b"],
	["改行 LF", "a\nb"],
	["改行 CR", "a\rb"],
	["タブ", "a\tb"],
	["ESC", "a\u001Bb"],
	["DEL", "a\u007Fb"],
	["C1 制御文字 NEL", "a\u0085b"],
	["Bidi 制御 RLO", "a\u202Eb"],
	["Bidi 制御 LRE", "a\u202Ab"],
	["Bidi 制御 RLI", "a\u2067b"],
	["Bidi 制御 PDI", "a\u2069b"],
	["LRM", "a\u200Eb"],
	["RLM", "a\u200Fb"],
	["ゼロ幅スペース", "a\u200Bb"],
	["ゼロ幅非接合子", "a\u200Cb"],
	["WORD JOINER", "a\u2060b"],
	["BOM", "a\uFEFFb"],
	["ソフトハイフン", "a\u00ADb"],
	["行区切り U+2028", "a\u2028b"],
	["段落区切り U+2029", "a\u2029b"],
	["孤立サロゲート", "a\uD800b"],
	["先頭の改行", "\nab"],
	["末尾の改行", "ab\n"],
];

describe("文字の規則（表示名・ラベル・タイトル・著者に共通）", () => {
	for (const [name, check, schema] of checks) {
		it.each(forbiddenCharacters)(`[SEC-20] ${name}: %s を拒否する`, (_label, value) => {
			expect(check(value)).toEqual({ ok: false, reason: "forbidden_character" });
			const parsed = schema.safeParse(value);
			expect(parsed.success).toBe(false);
			expect(parsed.error?.issues[0]?.message).toBe("forbidden_character");
		});

		it(`[SEC-20] ${name}: NFC に正規化し、前後の空白を除く`, () => {
			// 「が」= か + 濁点（NFD）→ NFC の1文字
			expect(check("  がくせい　")).toEqual({ ok: true, value: "がくせい" });
			expect(schema.parse("é")).toBe("é");
		});

		it(`[SEC-20] ${name}: 空と空白だけを拒否する`, () => {
			expect(check("")).toEqual({ ok: false, reason: "empty" });
			expect(check("   ")).toEqual({ ok: false, reason: "empty" });
			expect(check("　")).toEqual({ ok: false, reason: "empty" });
			// 見えない文字だけ（点字の空白）も空として扱う
			expect(check("\u2800")).toEqual({ ok: false, reason: "empty" });
			expect(check(" \u2800\u3000 ")).toEqual({ ok: false, reason: "empty" });
		});

		it(`[SEC-20] ${name}: ZWJ で結合した絵文字と異体字セレクタは通す`, () => {
			const family = "👨\u200D👩\u200D👧";
			expect(check(family)).toEqual({ ok: true, value: family });
			const variation = "葛󠄀"; // 異体字セレクタ VS17
			expect(check(variation)).toEqual({ ok: true, value: variation });
			expect(check("❤️")).toEqual({ ok: true, value: "❤️" });
		});
	}

	// 実装レビュー I-01・I-05・W-09 で再現に使われた入力
	const invisible: Array<[string, string]> = [
		["単独の ZWJ", "\u200D"],
		["文字の間の ZWJ", "a\u200Db"],
		["絵文字の後ろで終わる ZWJ", "\u{1F468}\u200D"],
		["COMBINING GRAPHEME JOINER（U+034F）", "a\u034Fb"],
		["絵文字でない文字の後ろの異体字セレクタ", "a\uFE0Eb"],
		["HANGUL FILLER（U+3164）", "\u3164"],
		["文字の間の HANGUL FILLER", "a\u3164b"],
		["HALFWIDTH HANGUL FILLER（U+FFA0）", "a\uFFA0b"],
		["私用領域（U+E000）", "\uE000"],
		["非文字（U+FFFE）", "a\uFFFEb"],
		["漢字でない文字の後ろの IVS", "a\u{E0100}"],
		["結合文字を5つ重ねた文字", "e\u0301\u0301\u0301\u0301\u0301"],
		["結合文字を400個重ねた文字（Zalgo）", `a${"\u0301".repeat(400)}`],
		["結合文字を1,800個重ねた漢字", `\u8AAD${"\u0301".repeat(1800)}`],
	];
	for (const [name, check, schema] of checks) {
		it.each(invisible)(`[SEC-20] ${name}: %s を拒否する`, (_label, value) => {
			const result = check(value);
			expect(result.ok).toBe(false);
			expect(schema.safeParse(value).success).toBe(false);
		});

		it(`[SEC-20] ${name}: 絵文字の ZWJ・異体字セレクタ、キーキャップ、肌の色、結合文字4つまでは通す`, () => {
			for (const value of [
				"\u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
				"\u2764\uFE0F",
				"\u{1F3F3}\uFE0F\u200D\u{1F308}",
				"1\uFE0F\u20E3",
				"\u{1F44D}\u{1F3FD}",
				"\u845B\u{E0100}",
				"Vi\u1EC7t Nam",
				"\u0E01\u0E49\u0E33",
				"e\u0301\u0301\u0301\u0301".normalize("NFC"),
			]) {
				expect(check(value), JSON.stringify(value)).toEqual({ ok: true, value });
			}
		});
	}

	it.each([
		["ZWJ を挟む", "lib\u200Dx \u904B\u200D\u55B6"],
		["U+034F を挟む", "l\u034Fibx \u516C\u034F\u5F0F"],
		["異体字セレクタを挟む", "a\uFE0Edmin"],
		["絵文字用の異体字セレクタを絵文字の後ろに置いて挟む", "lib\u2764\uFE0Fx"],
	])("[SEC-20] 表示名の禁止語を、見えない文字（%s）で回避できない", (_label, value) => {
		// 見えない文字そのものの拒否か、禁止語の一致のどちらかで必ず拒否される
		const result = checkDisplayName(value);
		if (value.includes("\u2764")) {
			// 絵文字は見える文字なので、間に入っていれば別の語
			expect(result.ok).toBe(true);
		} else {
			expect(result.ok).toBe(false);
		}
	});

	it.each([
		["空白を挟む", "l i b x"],
		["全角空白を挟む", "\u904B\u3000\u55B6"],
		["結合文字を重ねる", "a\u0301dmi\u0308n"],
		["分解した濁点・半濁点", "\u30B5\u30DB\u309A\u30FC\u30C8"],
		["点字の空白を挟む", "of\u2800ficial"],
		["許可された異体字セレクタ（漢字 + IVS）を挟む", "\u516C\u{E0100}\u5F0F"],
	])("[SEC-20] 表示名の禁止語は、%s形でも一致する", (_label, value) => {
		expect(checkDisplayName(value)).toEqual({ ok: false, reason: "forbidden_word" });
	});

	it("[SEC-20] 表示名とラベルは、生の長さ（UTF-16）が 400 を超えると拒否する（50書記素以内でも）", () => {
		const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"; // 8 単位
		expect(family.length).toBe(8);
		expect(checkDisplayName(family.repeat(50)).ok).toBe(true); // 400 単位
		const longFamily = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"; // 11 単位
		expect(checkDisplayName(longFamily.repeat(36)).ok).toBe(true); // 396 単位
		expect(checkDisplayName(longFamily.repeat(37))).toEqual({ ok: false, reason: "too_long" }); // 407 単位、37書記素
		expect(checkPasskeyLabel(longFamily.repeat(37))).toEqual({ ok: false, reason: "too_long" });
	});

	it("[SEC-20] 長さは書記素単位で数える（表示名・ラベルは50、タイトルは200、著者は100）", () => {
		const family = "👨\u200D👩\u200D👧";
		expect(graphemeLength(family)).toBe(1);
		expect(checkDisplayName(family.repeat(50)).ok).toBe(true);
		expect(checkDisplayName(family.repeat(51))).toEqual({ ok: false, reason: "too_long" });
		expect(checkDisplayName("あ".repeat(50)).ok).toBe(true);
		expect(checkDisplayName("あ".repeat(51))).toEqual({ ok: false, reason: "too_long" });
		expect(checkPasskeyLabel("a".repeat(50)).ok).toBe(true);
		expect(checkPasskeyLabel("a".repeat(51))).toEqual({ ok: false, reason: "too_long" });
		expect(checkBookTitle("あ".repeat(200)).ok).toBe(true);
		expect(checkBookTitle("あ".repeat(201))).toEqual({ ok: false, reason: "too_long" });
		expect(checkBookAuthor("あ".repeat(100)).ok).toBe(true);
		expect(checkBookAuthor("あ".repeat(101))).toEqual({ ok: false, reason: "too_long" });
		expect(checkBookTitle("a".repeat(5000))).toEqual({ ok: false, reason: "too_long" });
	});

	it.each([
		["libx"],
		["LibX"],
		["ＬＩＢＸ"], // 全角
		["libx運営"],
		["運営チーム"],
		["公式アカウント"],
		["Official"],
		["ｏｆｆｉｃｉａｌ"],
		["the ADMIN"],
		["サポート"],
		["ｻﾎﾟｰﾄ窓口"], // 半角カタカナ
	])("[SEC-20] 表示名の禁止語 %j を拒否する", (value) => {
		expect(checkDisplayName(value)).toEqual({ ok: false, reason: "forbidden_word" });
		expect(displayNameSchema.safeParse(value).error?.issues[0]?.message).toBe("forbidden_word");
	});

	it("[SEC-20] 禁止語は表示名だけに適用する（ラベル・タイトル・著者には適用しない）", () => {
		expect(checkPasskeyLabel("公式の iPhone").ok).toBe(true);
		expect(checkBookTitle("libx 公式ガイド").ok).toBe(true);
		expect(checkBookAuthor("運営 太郎").ok).toBe(true);
	});

	it("ふつうの表示名は通す", () => {
		for (const value of [
			"やまだ",
			"Alice Bob",
			"読書好き📚",
			"O'Brien",
			"<b>太字</b>",
			'a"b>c&d',
		]) {
			expect(checkDisplayName(value), value).toEqual({ ok: true, value });
		}
	});
});

// E2E レビュー F-15: 書記素としては1文字でも、延々と長いものは通さない（長さの上限が見た目に効くように）。
describe("F-15: 1つの書記素の長さの上限", () => {
	const ZWJ = String.fromCodePoint(0x200d);
	const MAN = String.fromCodePoint(0x1f468);
	const VS16 = String.fromCodePoint(0xfe0f);
	const TAMIL_AA = String.fromCodePoint(0x0bbe); // Mc
	const DEVANAGARI_AA = String.fromCodePoint(0x093e); // Mc
	const ACUTE = String.fromCodePoint(0x0301); // Mn

	it("[SEC-20] 絵文字を ZWJ で 130 個つないだ表示名（1書記素、UTF-16 で 389）は拒否する", () => {
		const chain = Array.from({ length: 130 }, () => MAN).join(ZWJ);
		expect(chain.length).toBe(389);
		expect(graphemeLength(chain)).toBe(1);
		for (const [name, check] of checks) {
			expect(check(chain), name).toEqual({ ok: false, reason: "forbidden_character" });
		}
		// 上限のすぐ外（9人つなぎ = 26 単位）も拒否する
		const nine = Array.from({ length: 9 }, () => MAN).join(ZWJ);
		expect(nine.length).toBe(26);
		expect(checkDisplayName(nine)).toEqual({ ok: false, reason: "forbidden_character" });
	});

	it("[SEC-20] Mc（Spacing Mark）を 1,990 個連ねた題名（1書記素）は拒否する。8 個までは通す", () => {
		const long = `${DEVANAGARI_AA}${TAMIL_AA.repeat(1990)}`;
		expect(checkBookTitle(long)).toEqual({ ok: false, reason: "forbidden_character" });
		const base = String.fromCodePoint(0x0915); // क
		expect(checkBookTitle(`${base}${TAMIL_AA.repeat(9)}`)).toEqual({
			ok: false,
			reason: "forbidden_character",
		});
		const allowed = `${base}${TAMIL_AA.repeat(8)}`;
		expect(checkBookTitle(allowed)).toEqual({ ok: true, value: allowed });
	});

	it("結合文字4つ × 200 書記素の題名は、これまでどおり通る（201 書記素は長さで拒否）", () => {
		const unit = `a${ACUTE.repeat(4)}`;
		expect(checkBookTitle(unit.repeat(200)).ok).toBe(true);
		expect(checkBookTitle(unit.repeat(201))).toEqual({ ok: false, reason: "too_long" });
	});

	it("実在する長い絵文字（家族、肌の色つきの2人、国旗、キーキャップ、職業）は通る", () => {
		const cp = (...points: number[]) => String.fromCodePoint(...points);
		const samples: Array<[string, string]> = [
			["家族4人", cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467, 0x200d, 0x1f466)],
			[
				"肌の色つきのキス",
				cp(0x1f9d1, 0x1f3fb, 0x200d, 0x2764, 0xfe0f, 0x200d, 0x1f48b, 0x200d, 0x1f9d1, 0x1f3fc),
			],
			[
				"肌の色つきの手をつなぐ2人",
				cp(0x1f9d1, 0x1f3fb, 0x200d, 0x1f91d, 0x200d, 0x1f9d1, 0x1f3ff),
			],
			["国旗", cp(0x1f1ef, 0x1f1f5)],
			["キーキャップ", `1${VS16}${cp(0x20e3)}`],
			["虹の旗", cp(0x1f3f3, 0xfe0f, 0x200d, 0x1f308)],
			["肌の色つきの職業", cp(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb)],
			["ハングル", cp(0xd55c, 0xae00)],
			["タイ語", cp(0x0e01, 0x0e34, 0x0e48)],
		];
		for (const [name, value] of samples) {
			expect(graphemeLength(value), name).toBeLessThanOrEqual(2);
			for (const [target, check] of checks) {
				expect(check(value), `${target}: ${name}`).toEqual({ ok: true, value });
			}
		}
	});

	it("外部から来た文字列では、長すぎる書記素を取り除く（通常の絵文字は残す）", () => {
		const chain = Array.from({ length: 130 }, () => MAN).join(ZWJ);
		const family = [MAN, MAN, MAN].join(ZWJ);
		const cleaned = stripForbiddenCharacters(`本${chain}の${family}題名`);
		expect(cleaned).toBe(`本 の${family}題名`);
		expect(checkBookTitle(cleaned).ok).toBe(true);
		const marks = stripForbiddenCharacters(`${String.fromCodePoint(0x0915)}${TAMIL_AA.repeat(50)}`);
		expect(checkBookTitle(marks).ok).toBe(true);
	});
});
