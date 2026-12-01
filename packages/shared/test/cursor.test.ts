import { describe, expect, it } from "vitest";
import { textToBase64Url } from "../src/base64url";
import { decodeCursor, decodePublicCursor, encodeCursor, encodePublicCursor } from "../src/cursor";

const id = "0193a5b0-7c3e-7d4a-9b1c-2f3e4d5c6b7a";

describe("カーソルの符号化", () => {
	it("往復で元に戻る", () => {
		const cursor = { sortKey: "2026-11-30", id };
		const encoded = encodeCursor(cursor);
		expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(decodeCursor(encoded)).toEqual(cursor);
	});

	it.each([
		[""],
		["!!!"],
		["a"],
		[textToBase64Url("not json")],
		[textToBase64Url(JSON.stringify({ sortKey: "2026-11-30", id }))],
		[textToBase64Url(JSON.stringify(["2026-11-30"]))],
		[textToBase64Url(JSON.stringify(["2026-11-30", id, "extra"]))],
		[textToBase64Url(JSON.stringify(["2026/11/30", id]))],
		[textToBase64Url(JSON.stringify(["2026-11-30", "1 OR 1=1"]))],
		[textToBase64Url(JSON.stringify([20261130, id]))],
		[textToBase64Url(JSON.stringify(["2026-11-30", id.toUpperCase()]))],
		["A".repeat(201)],
	])("不正なカーソル %j は null", (value) => {
		expect(decodeCursor(value)).toBeNull();
	});
});

describe("公開 API 用のカーソル", () => {
	it("日付と読み飛ばす件数だけを持ち、内部 ID を含まない", () => {
		const encoded = encodePublicCursor({ sortKey: "2026-11-30", skip: 3 });
		expect(atob(encoded.replaceAll("-", "+").replaceAll("_", "/"))).toBe('["2026-11-30",3]');
		expect(decodePublicCursor(encoded)).toEqual({ sortKey: "2026-11-30", skip: 3 });
	});

	it.each([
		[""],
		["!!!"],
		[textToBase64Url(JSON.stringify(["2026-11-30", id]))], // 本人用のカーソルの形
		[textToBase64Url(JSON.stringify(["2026-11-30", -1]))],
		[textToBase64Url(JSON.stringify(["2026-11-30", 1.5]))],
		[textToBase64Url(JSON.stringify(["2026-11-30", 3001]))],
		[textToBase64Url(JSON.stringify(["2026-11-30", "3"]))],
		[textToBase64Url(JSON.stringify(["2026/11/30", 0]))],
		[textToBase64Url(JSON.stringify(["2026-11-30", 0, 0]))],
	])("不正なカーソル %j は null", (value) => {
		expect(decodePublicCursor(value)).toBeNull();
	});
});
