import { describe, expect, it } from "vitest";
import { normalizeIsbn } from "../src/isbn";
import { bookLookupQuerySchema } from "../src/schemas/books";

describe("ISBN の正規化", () => {
	it.each([
		["9784101010014", "9784101010014"],
		["978-4-10-101001-4", "9784101010014"],
		[" 978 4 10 101001 4 ", "9784101010014"],
		["4101010013", "9784101010014"],
		["4-10-101001-3", "9784101010014"],
		["080442957X", "9780804429573"],
		["080442957x", "9780804429573"],
		["9791234567896", "9791234567896"],
	])("%j → %j", (input, expected) => {
		expect(normalizeIsbn(input)).toBe(expected);
		expect(bookLookupQuerySchema.parse({ isbn: input })).toEqual({ isbn: expected });
	});

	it.each([
		[""],
		["9784101010015"], // チェックディジット違い
		["4101010014"],
		["1234567890123"], // 978/979 以外
		["978410101001"],
		["97841010100144"],
		["978410101001X"],
		["X101010013"],
		["abcdefghij"],
		["9784101010014; DROP TABLE books"],
		["9".repeat(40)],
	])("%j は不正", (input) => {
		expect(normalizeIsbn(input)).toBeNull();
		expect(bookLookupQuerySchema.safeParse({ isbn: input }).success).toBe(false);
	});
});

describe("日付の範囲", () => {
	it("1900-01-01 から明日までを受け付ける（実装レビュー I-11）", async () => {
		const { dateSchema, maxAcceptedDate } = await import("../src/schemas/common");
		const today = new Date().toISOString().slice(0, 10);
		for (const value of ["1900-01-01", "2020-02-29", today, maxAcceptedDate()]) {
			expect(dateSchema.safeParse(value).success, value).toBe(true);
		}
		const dayAfterTomorrow = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString().slice(0, 10);
		for (const value of [
			"0001-01-01",
			"1899-12-31",
			"9999-12-31",
			dayAfterTomorrow,
			"2021-02-29",
			"2020-13-01",
		]) {
			expect(dateSchema.safeParse(value).success, value).toBe(false);
		}
		expect(dateSchema.safeParse("9999-12-31").error?.issues[0]?.message).toBe("out_of_range");
	});
});
