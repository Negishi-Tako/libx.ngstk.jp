import { describe, expect, it } from "vitest";
import { usernameSchema } from "../src/schemas/common";
import { checkUsername, RESERVED_USERNAMES } from "../src/username";

describe("ユーザーネームの規則", () => {
	it.each([
		["abc", "abc"],
		["test_user_1", "test_user_1"],
		["Test_User", "test_user"],
		["ABC", "abc"],
		["a23456789012345678_0", "a23456789012345678_0"],
		["0ab", "0ab"],
		["a_1", "a_1"],
	])("%j を受け付けて %j に正規化する", (raw, expected) => {
		expect(checkUsername(raw)).toEqual({ ok: true, username: expected });
		expect(usernameSchema.parse(raw)).toBe(expected);
	});

	it.each([
		["ab"],
		["a".repeat(21)],
		["_abc"],
		["___"],
		["123"],
		["0000000"],
		["abc-def"],
		["abc.def"],
		["abc def"],
		[" abc"],
		["abc\n"],
		[""],
		["あいう"],
		["ａｂｃ"],
		["Kyle"], // ケルビン記号（小文字化すると ASCII の k になる）
		["abc\u200D"],
		["İstanbul"],
	])("%j を invalid として拒否する", (raw) => {
		expect(checkUsername(raw)).toEqual({ ok: false, reason: "invalid" });
		expect(usernameSchema.safeParse(raw).success).toBe(false);
	});

	it("予約語を大文字小文字によらず拒否する", () => {
		for (const word of RESERVED_USERNAMES) {
			if (word.length < 3) continue; // 短すぎる語は invalid が先に立つ
			expect(checkUsername(word), word).toEqual({ ok: false, reason: "reserved" });
			expect(checkUsername(word.toUpperCase()), word).toEqual({ ok: false, reason: "reserved" });
		}
		expect(checkUsername("x")).toEqual({ ok: false, reason: "invalid" });
		expect(checkUsername("u")).toEqual({ ok: false, reason: "invalid" });
	});

	it("予約語の一覧が api.md 3.1 と一致する", () => {
		// 追加・削除は api.md と同時に行う。順序は問わない。
		expect([...RESERVED_USERNAMES].sort()).toMatchInlineSnapshot(`
			[
			  "about",
			  "abuse",
			  "account",
			  "accounts",
			  "admin",
			  "administrator",
			  "all",
			  "anonymous",
			  "api",
			  "assets",
			  "atom",
			  "auth",
			  "blog",
			  "book",
			  "books",
			  "cdn",
			  "contact",
			  "css",
			  "delete",
			  "docs",
			  "edit",
			  "embed",
			  "embeds",
			  "everyone",
			  "explore",
			  "false",
			  "favicon",
			  "feed",
			  "fonts",
			  "ftp",
			  "healthz",
			  "help",
			  "hostmaster",
			  "images",
			  "img",
			  "info",
			  "js",
			  "legal",
			  "library",
			  "libx",
			  "login",
			  "logout",
			  "mail",
			  "manifest",
			  "me",
			  "moderator",
			  "new",
			  "news",
			  "none",
			  "noreply",
			  "null",
			  "oembed",
			  "official",
			  "owner",
			  "postmaster",
			  "privacy",
			  "private",
			  "profile",
			  "public",
			  "reading",
			  "readings",
			  "readyz",
			  "register",
			  "robots",
			  "root",
			  "rss",
			  "search",
			  "security",
			  "settings",
			  "shelf",
			  "signin",
			  "signout",
			  "signup",
			  "sitemap",
			  "staff",
			  "static",
			  "status",
			  "support",
			  "system",
			  "terms",
			  "test",
			  "true",
			  "twitter",
			  "u",
			  "undefined",
			  "user",
			  "users",
			  "webmaster",
			  "widget",
			  "www",
			  "x",
			]
		`);
	});

	it("スキーマは失敗理由を issue の message に入れる", () => {
		const reserved = usernameSchema.safeParse("admin");
		expect(reserved.success).toBe(false);
		expect(reserved.error?.issues[0]?.message).toBe("reserved");
		const invalid = usernameSchema.safeParse("a b");
		expect(invalid.error?.issues[0]?.message).toBe("invalid");
	});
});
