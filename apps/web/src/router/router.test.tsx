import { describe, expect, it } from "vitest";
import { matchPath } from "./router";

describe("matchPath", () => {
	it("固定のパスと照合する（末尾のスラッシュは無視）", () => {
		expect(matchPath("/settings", "/settings")).toEqual({});
		expect(matchPath("/settings", "/settings/")).toEqual({});
		expect(matchPath("/settings", "/settings/x")).toBeNull();
		expect(matchPath("/recovery", "/recovery/passkey")).toBeNull();
	});

	it("パラメータを取り出してデコードする", () => {
		expect(matchPath("/users/:username", "/users/test_reader")).toEqual({
			username: "test_reader",
		});
		expect(matchPath("/users/:username", "/users/a%20b")).toEqual({ username: "a b" });
		expect(matchPath("/users/:username", "/users")).toBeNull();
	});

	it("壊れたパーセント符号化は一致しない扱いにする", () => {
		expect(matchPath("/users/:username", "/users/%E0%A4%A")).toBeNull();
	});
});
