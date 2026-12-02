import { describe, expect, it } from "vitest";
import { ISBN_GROUP_RANGES, ISBN_REGISTRANT_RANGES } from "../src/isbn-ranges";
import {
	authorsText,
	clipText,
	isbnPublisherKey,
	isLatinText,
	SPINE_TONE_COUNT,
	spineText,
	spineTone,
} from "../src/spine";

describe("背の決まり", () => {
	it.each([
		// 日本（978-4）: 桁数の境界
		["9784003101018", "4-00"], // 00–19: 2桁
		["9784199999990", "4-19"],
		["9784200000004", "4-200"], // 200–699: 3桁
		["9784699999998", "4-699"],
		["9784700000001", "4-7000"], // 7000–8499: 4桁
		["9784849999995", "4-8499"],
		["9784850000000", "4-85000"], // 85000–89999: 5桁
		["9784899999999", "4-89999"],
		["9784900000001", "4-900000"], // 900000–949999: 6桁
		["9784949999990", "4-949999"],
		["9784950000006", "4-9500000"], // 9500000–9999999: 7桁
		// 英語圏（978-0、978-1）: 出版者記号は可変長
		["9780441478125", "0-441"],
		["9780441007318", "0-441"],
		["9780141439518", "0-14"],
		["9780062316097", "0-06"],
		["9780228000006", "0-2280"], // 2280–2289 だけ4桁
		["9780229000005", "0-229"],
		["9780900000003", "0-900000"],
		["9781449373320", "1-4493"],
		["9781593279509", "1-59327"],
		["9781000000009", "1-000"], // 000–009: 3桁
		["9781100000008", "1-100"],
		["9780596517748", "0-596"],
		// 表を持たないグループ: グループだけ
		["9783161484100", "3"],
		["9782070360024", "2"],
		["9787020002207", "7"],
		["9788937460470", "89"],
		["9789573317241", "957"],
		["9791032305690", "979-10"],
		["9791162540640", "979-11"],
		// 米国（979-8）: 出版者記号は可変長
		["9798855115550", "979-8-8551"],
		["9798890981882", "979-8-89098"],
		["9798030000004", "979-8-030"], // 030–034: 3桁
		["9798034999996", "979-8-034"],
		["9798140000006", "979-8-1400"], // 1400–1999: 4桁
		["9798199999990", "979-8-1999"],
		["9798200000003", "979-8-200"], // 200–239: 3桁
		["9798239999998", "979-8-239"],
		["9798240000001", "979-8-2400"], // 2400–8849: 4桁
		["9798884999997", "979-8-8849"],
		["9798885000000", "979-8-88500"], // 88500–90999: 5桁
		["9798909999994", "979-8-90999"],
		["9798945000002", "979-8-94500"], // 94500–94999: 5桁
		["9798950000004", "979-8-950000"], // 950000–969999: 6桁
		["9798969999990", "979-8-969999"],
		["9798982000005", "979-8-9820000"], // 9820000–9999999: 7桁
		["9798999999993", "979-8-9999999"],
	])("isbnPublisherKey(%j) = %j", (isbn, expected) => {
		expect(isbnPublisherKey(isbn)).toBe(expected);
	});

	it("ISBN-13 でないもの・未割り当ての範囲は null（無地）", () => {
		for (const value of [
			null,
			undefined,
			"",
			"4003101014",
			"978-4-00-310101-8",
			"9774003101018",
			"97840031010180",
			"9786800000000", // 978 の未割り当て（6700000–6998999）
			"9790000000001", // 979-0 は書籍に使わない
			"9792000000009", // 979 の未割り当て
			"9798000000000", // 979-8 の未割り当て（0000000–0299999）
			"9798035000003", // 979-8 の未割り当て（0350000–1399999）
			"9798910000008", // 979-8 の未割り当て（9100000–9449999）
			"9798970000009", // 979-8 の未割り当て（9700000–9819999）
			"9781060000000", // 978-1 の未割り当て（0600000–0643249）
		]) {
			expect(isbnPublisherKey(value), String(value)).toBeNull();
			expect(spineTone(value), String(value)).toBeNull();
		}
	});

	it("同じ出版社の実在の本は同じ色（日本の文庫）", () => {
		// 岩波文庫: 吾輩は猫である / こころ（出版者記号 00）
		expect(isbnPublisherKey("9784003101018")).toBe("4-00");
		expect(isbnPublisherKey("9784003101117")).toBe("4-00");
		expect(spineTone("9784003101018")).toBe(spineTone("9784003101117"));
		// 新潮文庫: 吾輩は猫である / こころ / 世界の終りとハードボイルド・ワンダーランド（出版者記号 10）
		expect(isbnPublisherKey("9784101010014")).toBe("4-10");
		expect(isbnPublisherKey("9784101010137")).toBe("4-10");
		expect(isbnPublisherKey("9784101001340")).toBe("4-10");
		expect(spineTone("9784101010014")).toBe(spineTone("9784101010137"));
		expect(spineTone("9784101010014")).toBe(spineTone("9784101001340"));
		// 出版者記号 87311: リーダブルコード / プログラミング TypeScript
		expect(isbnPublisherKey("9784873115658")).toBe("4-87311");
		expect(isbnPublisherKey("9784873119045")).toBe("4-87311");
		// 英語圏: 出版者記号 441 の2冊（先頭5桁で切ると別の色になっていた組）
		expect(spineTone("9780441478125")).toBe(spineTone("9780441007318"));
		// 米国（979-8）: 出版者記号 8551 の実在の2冊（Open Library の書誌に載っている ISBN。
		// 確かめたのは ISBN が実在することで、出版社の名前までは確かめていない）
		expect(isbnPublisherKey("9798855115550")).toBe("979-8-8551");
		expect(isbnPublisherKey("9798855115574")).toBe("979-8-8551");
		expect(spineTone("9798855115550")).toBe(spineTone("9798855115574"));
	});

	it("違う出版社は違うキーになる（同じ題名の本でも）", () => {
		// 吾輩は猫である: 岩波文庫と新潮文庫
		expect(isbnPublisherKey("9784003101018")).not.toBe(isbnPublisherKey("9784101010014"));
		expect(spineTone("9784003101018")).not.toBe(spineTone("9784101010014"));
		// 筑摩書房（480）と技術評論社（7741）
		expect(isbnPublisherKey("9784480020475")).toBe("4-480");
		expect(isbnPublisherKey("9784774142043")).toBe("4-7741");
		expect(isbnPublisherKey("9780441478125")).not.toBe(isbnPublisherKey("9780141439518"));
		// 米国（979-8）: 出版者記号 8551 と 89098（どちらも実在の ISBN）
		expect(isbnPublisherKey("9798855115550")).not.toBe(isbnPublisherKey("9798890981882"));
	});

	it("色の番号は、キーの数字部分を色の数で割った余り（0〜5）", () => {
		expect(spineTone("9784003101018")).toBe(400 % SPINE_TONE_COUNT);
		expect(spineTone("9784873119045")).toBe(487311 % SPINE_TONE_COUNT);
		expect(spineTone("9780441172719")).toBe(441 % SPINE_TONE_COUNT);
		expect(spineTone("9783161484100")).toBe(3 % SPINE_TONE_COUNT);
		for (let index = 0; index < 500; index += 1) {
			const tone = spineTone(
				`978${String(index * 19_999_999)
					.padStart(10, "0")
					.slice(0, 10)}`,
			);
			if (tone !== null) {
				expect(tone).toBeGreaterThanOrEqual(0);
				expect(tone).toBeLessThan(SPINE_TONE_COUNT);
			}
		}
	});

	it("範囲表は、開始値の昇順で 0 から始まる（引き方の前提）", () => {
		for (const [name, table] of [
			...Object.entries(ISBN_GROUP_RANGES),
			...Object.entries(ISBN_REGISTRANT_RANGES),
		]) {
			expect(table[0]?.[0], name).toBe(0);
			for (let index = 1; index < table.length; index += 1) {
				expect(table[index]?.[0], name).toBeGreaterThan(table[index - 1]?.[0] ?? -1);
			}
			for (const [start, length] of table) {
				expect(start, name).toBeLessThanOrEqual(9_999_999);
				expect(length, name).toBeLessThanOrEqual(7);
			}
		}
		expect(Object.keys(ISBN_REGISTRANT_RANGES).sort()).toEqual([
			"978-0",
			"978-1",
			"978-4",
			"979-8",
		]);
	});

	it("欧文だけかどうか", () => {
		expect(isLatinText("Dune")).toBe(true);
		expect(isLatinText("Les Misérables, vol. 2")).toBe(true);
		expect(isLatinText("")).toBe(true);
		expect(isLatinText("吾輩は猫である")).toBe(false);
		expect(isLatinText("Rust入門")).toBe(false);
		expect(isLatinText("カタカナ")).toBe(false);
		expect(isLatinText("ＡＢＣ")).toBe(false);
		expect(isLatinText("𠮷野家")).toBe(false);
	});

	it("背の文字: 和文は16文字まで、欧文は40文字まで、著者は先頭の1人を6文字まで", () => {
		expect(spineText("  吾輩は  猫である\n ", ["夏目 漱石", "別の人"])).toEqual({
			title: "吾輩は 猫である",
			latin: false,
			author: "夏目 漱石",
		});
		const long = "あ".repeat(17);
		expect(spineText(long, []).title).toBe(`${"あ".repeat(15)}…`);
		expect(spineText("あ".repeat(16), []).title).toBe("あ".repeat(16));
		expect(spineText("a".repeat(41), []).title).toBe(`${"a".repeat(39)}…`);
		expect(spineText("a".repeat(40), [])).toEqual({
			title: "a".repeat(40),
			latin: true,
			author: "",
		});
		expect(spineText("題名", ["とても長い著者の名前"]).author).toBe("とても長い…");
		expect(spineText("題名", ["六文字の著者"]).author).toBe("六文字の著者");
		// 書記素で数える（絵文字の途中で切らない）
		const family = "👨\u200D👩\u200D👧";
		expect(spineText(`本${family.repeat(20)}`, []).title).toBe(`本${family.repeat(14)}…`);
	});
});

// 画面側（apps/web/src/lib/spine.test.ts）と同じ入力。画面と埋め込みで結果が食い違わないことの確認
describe("背の色（出版社ごと）", () => {
	it("日本の ISBN から、桁数の違う出版者記号を切り出す", () => {
		expect(isbnPublisherKey("9784003101018")).toBe("4-00"); // 2桁
		expect(isbnPublisherKey("9784101010014")).toBe("4-10"); // 2桁
		expect(isbnPublisherKey("9784480021472")).toBe("4-480"); // 3桁
		expect(isbnPublisherKey("9784774142043")).toBe("4-7741"); // 4桁
		expect(isbnPublisherKey("9784873115658")).toBe("4-87311"); // 5桁
		expect(isbnPublisherKey("9784908736001")).toBe("4-908736"); // 6桁
	});

	it("同じ出版社の本は同じ色、ISBN の無い本（手入力）は無地", () => {
		expect(spineTone("9784003101018")).toBe(spineTone("9784003102015"));
		expect(spineTone("9784101010014")).toBe(spineTone("9784101001340"));
		expect(spineTone(undefined)).toBeNull();
		expect(spineTone(null)).toBeNull();
		expect(spineTone("")).toBeNull();
		expect(spineTone("not-an-isbn")).toBeNull();
	});

	it("色の番号は、用意した色の数に収まる", () => {
		for (const isbn of ["9784003101018", "9784873115658", "9780441478125", "9791032305690"]) {
			const tone = spineTone(isbn);
			expect(tone).not.toBeNull();
			expect(tone).toBeGreaterThanOrEqual(0);
			expect(tone).toBeLessThan(SPINE_TONE_COUNT);
		}
	});

	it("日本以外の ISBN も、同じ出版社なら同じ色になる", () => {
		expect(isbnPublisherKey("9780441478125")).toBe("0-441");
		expect(spineTone("9780441478125")).toBe(spineTone("9780441007318"));
	});
});

describe("背の題名", () => {
	it("和文は2行ぶん（16文字）まで。あふれたら省略する", () => {
		expect(spineText("吾輩は猫である", ["夏目漱石"])).toEqual({
			title: "吾輩は猫である",
			latin: false,
			author: "夏目漱石",
		});
		const long = spineText("とても長い題名の本は背表紙の途中で省略される", []);
		expect(long.title).toBe("とても長い題名の本は背表紙の途…");
		expect(long.author).toBe("");
	});

	it("欧文だけの題名は、横倒しの1行として扱う", () => {
		expect(spineText("The Left Hand of Darkness", ["Ursula K. Le Guin"])).toEqual({
			title: "The Left Hand of Darkness",
			latin: true,
			author: "Ursul…",
		});
		expect(isLatinText("SQL 第2版")).toBe(false);
		expect(isLatinText("Café — numéro 5")).toBe(true);
	});

	it("書記素単位で数える（絵文字の途中で切らない）", () => {
		const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
		const text = spineText(`本${family.repeat(20)}`, []);
		expect(text.title).toBe(`本${family.repeat(14)}…`);
	});
});

describe("補助の関数", () => {
	it("clipText と authorsText", () => {
		expect(clipText("abcdef", 6)).toBe("abcdef");
		expect(clipText("abcdefg", 6)).toBe("abcde…");
		expect(authorsText(["夏目 漱石", "森 鷗外"])).toBe("夏目 漱石、森 鷗外");
		expect(authorsText([])).toBe("");
	});
});
