import { describe, expect, it } from "vitest";
import { checkSecurityTests, SECURITY_TEST_IDS, scanTestFile } from "./lib/security-tests";

const allPendingExcept = (...ids: string[]) => SECURITY_TEST_IDS.filter((id) => !ids.includes(id));

function check(content: string, pending: readonly string[], requireEmpty = false) {
	return checkSecurityTests({ files: [{ file: "a.test.ts", content }], pending, requireEmpty })
		.problems;
}

describe("必須セキュリティテストの存在検査", () => {
	it("テスト名に ID を含むテストを数える（it / test / each / 複数 ID）", () => {
		const { counts, problems } = scanTestFile(
			"a.test.ts",
			[
				'it("[SEC-07] Origin 不一致を拒否する", () => {});',
				"test(`[SEC-07] テンプレート文字列`, () => {});",
				'\tit.each(rows)("[SEC-20] %s を拒否する", () => {});',
				'it.each([["a"], ["b"]])("[SEC-22] 配列を直接書く", () => {});',
				"it.each(rows)(`[SEC-11] ${name}: %s`, () => {});",
				'it("[SEC-01] [SEC-03] 2つの ID", () => {});',
				"it.each(rows)(",
				'\t"[SEC-13] 改行したテスト名",',
				"\tasync (a) => {},",
				");",
				"it.each([",
				'\t["a (x)", "http://a"],',
				'\t["b", "c"],',
				'])("[SEC-21] 複数行の表 %s", () => {});',
				"it.each`",
				"\ta | b",
				"\t${1} | ${2}",
				'`("[SEC-14] タグつきテンプレートの表", () => {});',
				'test("[SEC-E1] Playwright の test", async ({ page }) => {});',
			].join("\n"),
		);
		expect(problems).toEqual([]);
		expect(Object.fromEntries(counts)).toEqual({
			"SEC-07": 2,
			"SEC-20": 1,
			"SEC-22": 1,
			"SEC-11": 1,
			"SEC-01": 1,
			"SEC-03": 1,
			"SEC-13": 1,
			"SEC-21": 1,
			"SEC-14": 1,
			"SEC-E1": 1,
		});
	});

	it(".skip / .todo / skipIf のテストは数えない", () => {
		const { counts } = scanTestFile(
			"a.test.ts",
			[
				'it.skip("[SEC-07] a", () => {});',
				'it.todo("[SEC-07] b");',
				'test.skip.each(rows)("[SEC-07] c", () => {});',
				'it.skipIf(true)("[SEC-07] d", () => {});',
				'it.fails("[SEC-07] e", () => {});',
				"it.skip.each(rows)(",
				'\t"[SEC-07] f",',
				");",
			].join("\n"),
		);
		expect(counts.get("SEC-07")).toBeUndefined();
	});

	it("コメントの中の ID は数えない", () => {
		const { counts, problems } = scanTestFile(
			"a.test.ts",
			[
				'// it("[SEC-07] コメントアウトしたテスト", () => {});',
				"/**",
				" * [SEC-07] の説明",
				' * it("[SEC-07] x", () => {});',
				" */",
				'/* it("[SEC-07] y", () => {}); */',
			].join("\n"),
		);
		expect(counts.size).toBe(0);
		expect(problems).toEqual([]);
	});

	it("テスト名以外（describe、変数）に書かれた ID は問題として報告する", () => {
		expect(scanTestFile("a.test.ts", 'describe("[SEC-07] 群", () => {});').problems).toHaveLength(
			1,
		);
		expect(scanTestFile("a.test.ts", 'const name = "[SEC-07] x";').problems).toHaveLength(1);
		expect(scanTestFile("a.test.ts", 'submit("[SEC-07] x");').problems).toHaveLength(1);
		expect(scanTestFile("a.test.ts", 'limit("[SEC-07] x");').problems).toHaveLength(1);
		expect(scanTestFile("a.test.ts", 'obj.it("[SEC-07] x");').problems).toHaveLength(1);
		expect(
			scanTestFile("a.test.ts", 'test.describe("[SEC-07] x", () => {});').problems,
		).toHaveLength(1);
		expect(
			scanTestFile("a.test.ts", 'it("name", () => { expect("[SEC-07]").toBe(1); });').problems,
		).toHaveLength(1);
	});

	it("Playwright の条件つき skip / fixme（テスト本体の中）は問題として報告する", () => {
		const content = [
			'test("[SEC-E1] a", async ({ browserName }) => {',
			'\ttest.skip(browserName === "webkit", "reason");',
			"});",
		].join("\n");
		expect(scanTestFile("a.spec.ts", content).problems).toHaveLength(1);
		expect(
			scanTestFile("a.spec.ts", content.replace("test.skip(", "test.fixme(")).problems,
		).toHaveLength(1);
		expect(
			scanTestFile("a.spec.ts", 'test.describe.skip("x", () => { test("[SEC-E1] a", () => {}); });')
				.problems,
		).toHaveLength(1);
	});

	it("ID を含むファイルに describe.skip などがあれば問題として報告する", () => {
		const content = 'describe.skip("群", () => {\n\tit("[SEC-07] a", () => {});\n});';
		expect(scanTestFile("a.test.ts", content).problems).toHaveLength(1);
		expect(
			scanTestFile("a.test.ts", 'xit("[SEC-07] a", () => {});').problems.length,
		).toBeGreaterThan(0);
	});

	it("pending に無い ID にテストが無ければ失敗する", () => {
		const problems = check('it("[SEC-07] a", () => {});', allPendingExcept("SEC-07", "SEC-13"));
		expect(problems).toEqual([
			"SEC-13: テストがありません（テスト名に [SEC-13] を含むテストが必要）",
		]);
	});

	it("pending にある ID にテストがあれば失敗する（消し忘れ）", () => {
		const problems = check('it("[SEC-07] a", () => {});', [...SECURITY_TEST_IDS]);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("SEC-07: テストがあるのに pending に残っています");
	});

	it("skip したテストしか無い ID は、テストが無い扱いになる", () => {
		const problems = check('it.skip("[SEC-07] a", () => {});', allPendingExcept("SEC-07"));
		expect(problems).toEqual([
			"SEC-07: テストがありません（テスト名に [SEC-07] を含むテストが必要）",
		]);
	});

	it("一覧に無い ID（テスト名・pending）は失敗する", () => {
		expect(check('it("[SEC-99] a", () => {});', [...SECURITY_TEST_IDS])).toEqual([
			"SEC-99: 一覧に無い ID がテスト名に使われています",
		]);
		expect(check("", [...SECURITY_TEST_IDS, "SEC-99"])).toEqual([
			"SEC-99: security-tests.pending.json に一覧に無い ID があります",
		]);
	});

	it("すべての ID にテストがあり pending が空なら合格。--require-empty は pending が残っていると失敗", () => {
		const all = SECURITY_TEST_IDS.map((id) => `it("[${id}] x", () => {});`).join("\n");
		expect(check(all, [], true)).toEqual([]);

		const withoutOne = SECURITY_TEST_IDS.filter((id) => id !== "SEC-E3")
			.map((id) => `it("[${id}] x", () => {});`)
			.join("\n");
		expect(check(withoutOne, ["SEC-E3"], false)).toEqual([]);
		expect(check(withoutOne, ["SEC-E3"], true)).toEqual([
			"--require-empty: pending が空ではありません（SEC-E3）",
		]);
	});

	it("ID の一覧は quality.md 3.3 の25件", () => {
		expect(SECURITY_TEST_IDS).toHaveLength(25);
		expect(new Set(SECURITY_TEST_IDS).size).toBe(25);
	});
});
