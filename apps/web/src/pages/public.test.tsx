import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ANONYMOUS, createMockApi, makeMe, renderApp } from "../test/harness";

const PUBLIC_USER = {
	username: "test_reader",
	display_name: '<b>読者</b> "A"',
	counts: { reading: 1, finished: 2 },
};

const FINISHED = [
	{
		book: {
			title: "書影のある本",
			authors: ["甲"],
			publisher: "版元",
			isbn13: "9784000000000",
			cover_url: "https://cover.openbd.jp/9784000000000.jpg",
		},
		status: "finished",
		finished_on: "2026-10-01",
	},
	{
		book: { title: '<script>alert("x")</script>', authors: [], publisher: "" },
		status: "finished",
		started_on: "2026-01-01",
		finished_on: "2026-02-01",
	},
];

describe("公開ページ", () => {
	it("公開 API だけを使って表示する。本人が見ても /me の内容は使わない", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe({ display_name: "本人の内部の名前" }),
			"GET /api/v1/public/users/test_reader": PUBLIC_USER,
			"GET /api/v1/public/users/test_reader/readings": (call) =>
				call.search.get("status") === "finished"
					? { items: FINISHED, next_cursor: null }
					: { items: [], next_cursor: null },
		});
		const { container } = renderApp({ path: "/users/test_reader", api });

		// 表示名の HTML は文字として表示される
		expect(await screen.findByRole("heading", { name: '<b>読者</b> "A" の図書館' })).toBeDefined();
		expect(container.querySelector("main b")).toBeNull();
		expect(container.querySelector("main script")).toBeNull();
		expect(screen.getByText(/読了 2 冊/)).toBeDefined();
		expect(screen.queryByText(/本人の内部の名前/)).toBeNull();

		// 読み終えた本は、読了日の年ごとの棚に、背で並ぶ
		const shelf = await screen.findByRole("list", { name: "2026年に読み終えた本" });
		expect(within(shelf).getAllByRole("listitem")).toHaveLength(2);
		expect(shelf.querySelectorAll(".spine")).toHaveLength(2);
		expect(shelf.querySelector("img")).toBeNull();
		// 外部由来の文字列はリンクにしない（本はボタンで、押すと情報が開く）
		expect(within(shelf).queryAllByRole("link")).toHaveLength(0);
		fireEvent.click(within(shelf).getByRole("button", { name: /書影のある本/ }));
		const dialog = await screen.findByRole("dialog", { name: "本の情報" });
		expect(within(dialog).getByText("2026年10月1日 読了")).toBeDefined();
		expect(dialog.querySelector("img")?.getAttribute("referrerpolicy")).toBe("no-referrer");

		const paths = api.calls.map((call) => call.path);
		expect(paths.filter((path) => path.startsWith("/api/v1/me/"))).toEqual([]);
	});

	it.each([
		"/users/..%2F..%2Fme",
		"/users/%2e%2e%2F%2e%2e%2Fme",
		"/users/a%2Fb",
		"/users/me%3Fx",
		"/users/%E3%81%82%E3%81%84%E3%81%86",
	])(
		"ユーザーネームの規則に合わない %s は、公開 API も /api/v1/me/* も呼ばずに「表示できません」",
		async (path) => {
			// ログイン中の本人が、細工された URL を開いた場合
			const api = createMockApi({
				"GET /api/v1/me": makeMe({ display_name: "本人の内部の名前" }),
				"GET /api/v1/me/readings": {
					items: [],
					next_cursor: null,
				},
			});
			renderApp({ path, api });
			expect(
				await screen.findByRole("heading", { name: "この図書館は表示できません" }),
			).toBeDefined();
			expect(screen.getByText("図書館が非公開になっているか、存在しません。")).toBeDefined();
			// ログイン状態の確認（1回）以外に、API を呼んでいない
			expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /api/v1/me"]);
			expect(screen.queryByText(/本人の内部の名前/)).toBeNull();
		},
	);

	it("大文字のユーザーネームは、小文字に正規化して公開 API を呼ぶ", async () => {
		const api = createMockApi({
			...ANONYMOUS,
			"GET /api/v1/public/users/test_reader": PUBLIC_USER,
			"GET /api/v1/public/users/test_reader/readings": { items: [], next_cursor: null },
		});
		renderApp({ path: "/users/Test_Reader", api });
		expect(await screen.findByText(/読了 2 冊/)).toBeDefined();
	});

	it("非公開・不存在（404）は、区別のない「表示できません」", async () => {
		const api = createMockApi(ANONYMOUS);
		renderApp({ path: "/users/test_nobody", api });
		expect(
			await screen.findByRole("heading", { name: "この図書館は表示できません" }),
		).toBeDefined();
		expect(screen.getByText("図書館が非公開になっているか、存在しません。")).toBeDefined();
	});
});
