import { describe, expect, it } from "vitest";
import { sha256Base64Url } from "./hash";
import { describeError } from "./log";
import { randomBytes, randomToken, uuidv7 } from "./random";
import { addSeconds, toIso, utcDate } from "./time";

describe("hash", () => {
	it("SHA-256 を base64url（パディングなし）で返す", async () => {
		// echo -n "abc" | openssl dgst -sha256 -binary | basenc --base64url
		expect(await sha256Base64Url("abc")).toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
		expect(await sha256Base64Url("")).toBe("47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU");
		expect(await sha256Base64Url("abc")).not.toBe(await sha256Base64Url("abd"));
	});
});

describe("random", () => {
	it("randomToken(32) は 43文字の base64url で、毎回違う", () => {
		const tokens = new Set(Array.from({ length: 100 }, () => randomToken(32)));
		expect(tokens.size).toBe(100);
		for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(randomBytes(16)).toHaveLength(16);
	});

	it("uuidv7 は RFC 9562 の形式で、時刻の順に並ぶ", () => {
		const id = uuidv7(Date.UTC(2026, 10, 30));
		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		// 先頭48ビットがミリ秒の時刻
		expect(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16)).toBe(Date.UTC(2026, 10, 30));
		const earlier = uuidv7(1_000_000_000_000);
		const later = uuidv7(1_000_000_000_001);
		expect(earlier < later).toBe(true);
		expect(new Set(Array.from({ length: 1000 }, () => uuidv7())).size).toBe(1000);
	});
});

describe("time", () => {
	it("タイムスタンプは固定長の RFC 3339 UTC で、文字列のまま比較できる", () => {
		const base = new Date(Date.UTC(2026, 10, 30, 23, 59, 59, 5));
		expect(toIso(base)).toBe("2026-11-30T23:59:59.005Z");
		expect(toIso(addSeconds(base, 1))).toBe("2026-12-01T00:00:00.005Z");
		expect(toIso(base) < toIso(addSeconds(base, 1))).toBe(true);
		expect(toIso(addSeconds(base, -15 * 60))).toBe("2026-11-30T23:44:59.005Z");
		expect(utcDate(base)).toBe("2026-11-30");
	});
});

describe("log", () => {
	it("例外のメッセージから、クエリの引数（入力値を含みうる）を落とす", () => {
		const cause = new Error(
			"D1_ERROR: UNIQUE constraint failed: users.username: SQLITE_CONSTRAINT",
		);
		const error = new Error(
			'Failed query: insert into "users" ("id", "username") values (?, ?)\nparams: 0193-secret-id,test_secret_name',
			{ cause },
		);
		const fields = describeError(error);
		expect(JSON.stringify(fields)).not.toContain("test_secret_name");
		expect(JSON.stringify(fields)).not.toContain("0193-secret-id");
		expect(fields.error_message).toBe(
			'Failed query: insert into "users" ("id", "username") values (?, ?)',
		);
		expect(fields.cause_message).toContain("UNIQUE constraint failed: users.username");

		expect(JSON.stringify(describeError(new Error("x params: a,b")))).not.toContain("a,b");
		expect(describeError("string thrown")).toEqual({ error_name: "non_error" });
		expect(String(describeError(new Error("a".repeat(500))).error_message)).toHaveLength(200);
	});
});
