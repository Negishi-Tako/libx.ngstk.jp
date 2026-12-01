import type { Reading } from "@libx/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	apiError,
	createMockApi,
	json,
	makeBook,
	makeMe,
	makeReading,
	noContent,
	renderApp,
} from "../test/harness";
import { parseAuthors } from "./AddBook";
import { groupByYear } from "./Library";

describe("本棚", () => {
	it("読書中の本と、読了した本を年ごとの棚に並べる。非公開の記録には印が付く", async () => {
		const reading = makeReading();
		const finished: Reading[] = [
			makeReading({
				id: "0193a000-0000-7000-8000-000000000011",
				book: makeBook({
					id: "0193a000-0000-7000-8000-000000000021",
					title: "書影のある本",
					isbn13: "9784000000000",
					cover_url: "https://cover.openbd.jp/9784000000000.jpg",
					source: "openbd",
				}),
				status: "finished",
				finished_on: "2026-10-01",
			}),
			makeReading({
				id: "0193a000-0000-7000-8000-000000000012",
				book: makeBook({ id: "0193a000-0000-7000-8000-000000000022", title: "去年の本" }),
				status: "finished",
				visibility: "private",
				finished_on: "2025-03-01",
			}),
		];
		const api = createMockApi({
			"GET /api/v1/me": makeMe({ counts: { reading: 1, finished: 2, total: 3 } }),
			"GET /api/v1/me/readings": (call) =>
				call.search.get("status") === "reading"
					? { items: [reading], next_cursor: null }
					: { items: finished, next_cursor: null },
		});
		renderApp({ path: "/", api });

		expect(await screen.findByRole("heading", { name: "テスト読者 の図書館" })).toBeDefined();
		const shelf2026 = await screen.findByRole("list", { name: "2026年に読み終えた本" });
		const cover = within(shelf2026).getByRole("link", { name: /書影のある本/ });
		expect(cover.getAttribute("href")).toBe("/readings/0193a000-0000-7000-8000-000000000011");
		expect(cover.querySelector("img")?.getAttribute("referrerpolicy")).toBe("no-referrer");

		const shelf2025 = screen.getByRole("list", { name: "2025年に読み終えた本" });
		const spine = within(shelf2025).getByRole("link", { name: /去年の本.*非公開/ });
		// 書影の無い本は背表紙で並ぶ
		expect(spine.querySelector(".book--spine")).not.toBeNull();

		expect(screen.getByRole("link", { name: /手入力の本/ }).getAttribute("href")).toBe(
			`/readings/${reading.id}`,
		);
		// ログイン状態の確認は1回だけ（描画のたびに取り直さない）
		expect(api.callsTo("GET /api/v1/me")).toHaveLength(1);
		expect(api.callsTo("GET /api/v1/me/readings")).toHaveLength(2);
	});

	it("年ごとに分ける", () => {
		const groups = groupByYear([
			makeReading({ status: "finished", finished_on: "2026-05-01" }),
			makeReading({ status: "finished", finished_on: "2026-01-01" }),
			makeReading({ status: "finished", finished_on: "2025-12-31" }),
		]);
		expect(groups.map((group) => [group.year, group.items.length])).toEqual([
			["2026", 2],
			["2025", 1],
		]);
	});

	it("セッションが切れていたら（401）、ログイン画面に誘導する", async () => {
		let expired = false;
		const api = createMockApi({
			"GET /api/v1/me": () => (expired ? apiError("unauthenticated") : makeMe()),
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
			"GET /api/v1/books/search": () => apiError("unauthenticated"),
		});
		renderApp({ path: "/add", api });
		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "猫" } });
		expired = true;
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		expect(await screen.findByRole("heading", { name: "ログイン" })).toBeDefined();
		expect(new URLSearchParams(window.location.search).get("next")).toBe("/add");
	});
});

describe("本の追加", () => {
	it("著者の入力を区切る", () => {
		expect(parseAuthors("夏目漱石、 森鷗外,芥川龍之介，")).toEqual([
			"夏目漱石",
			"森鷗外",
			"芥川龍之介",
		]);
		expect(parseAuthors("  ")).toEqual([]);
	});

	it("ISBN の無い検索結果を選ぶと、題名と著者を引き継いで手入力の本として登録し、読み始められる", async () => {
		const book = makeBook({ title: "古い本", authors: ["昔の人"] });
		const created = makeReading({ book });
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": {
				items: [
					{ title: "古い本", authors: ["昔の人"], publisher: "", published_on: "1950" },
					{
						isbn13: "9784000000000",
						title: "新しい本",
						authors: ["今の人"],
						publisher: "版元",
						published_on: "2024",
					},
				],
			},
			"POST /api/v1/books": () => json(book, 201),
			"POST /api/v1/me/readings": () => json(created, 201),
			"GET /api/v1/me/readings/0193a000-0000-7000-8000-0000000000aa": created,
		});
		renderApp({ path: "/add", api });

		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "本" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		fireEvent.click(await screen.findByRole("button", { name: "この本を選ぶ（古い本）" }));
		// 選んだだけでは、手入力の本を作らない（記録を登録するときに作る）
		await screen.findByRole("button", { name: "読み始めた本として登録する" });
		expect(api.callsTo("POST /api/v1/books")).toHaveLength(0);
		// 「別の本を選ぶ」で、検索結果を残したまま選び直せる
		fireEvent.click(screen.getByRole("button", { name: "別の本を選ぶ" }));
		fireEvent.click(screen.getByRole("button", { name: "この本を選ぶ（古い本）" }));
		expect(api.callsTo("GET /api/v1/books/search")).toHaveLength(1);
		expect(api.callsTo("POST /api/v1/books")).toHaveLength(0);

		// 記録のフォームに進む（既定は「読み始める」、公開）
		fireEvent.click(await screen.findByRole("button", { name: "読み始めた本として登録する" }));

		expect(await screen.findByText("読み始めた本として登録しました。")).toBeDefined();
		expect(api.callsTo("GET /api/v1/books/search")[0]?.search.get("q")).toBe("本");
		expect(api.callsTo("POST /api/v1/books")).toHaveLength(1);
		expect(api.callsTo("POST /api/v1/books")[0]?.body).toEqual({
			title: "古い本",
			authors: ["昔の人"],
		});
		expect(api.callsTo("POST /api/v1/me/readings")[0]?.body).toMatchObject({
			book_id: book.id,
			status: "reading",
			visibility: "public",
		});
		expect(window.location.pathname).toBe(`/readings/${created.id}`);
		// 登録した直後の画面に共有ボタンがある（図書館が非公開なので URL なし）
		const share = screen.getByRole("link", { name: /X に投稿/ });
		expect(new URL(share.getAttribute("href") ?? "").searchParams.has("url")).toBe(false);
	});

	it("ISBN のある候補は ISBN で取得する。読了済みの本は開始日なしで登録できる", async () => {
		const book = makeBook({ title: "新しい本", isbn13: "9784000000000", source: "openbd" });
		const created = makeReading({
			book,
			status: "finished",
			finished_on: "2026-11-30",
		});
		delete created.started_on;
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": {
				items: [
					{
						isbn13: "9784000000000",
						title: "新しい本",
						authors: [],
						publisher: "",
						published_on: "",
					},
				],
			},
			"GET /api/v1/books/lookup": book,
			"POST /api/v1/me/readings": () => json(created, 201),
			[`GET /api/v1/me/readings/${created.id}`]: created,
		});
		renderApp({ path: "/add", api });

		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "新" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		fireEvent.click(await screen.findByRole("button", { name: "この本を選ぶ（新しい本）" }));
		fireEvent.click(await screen.findByLabelText(/読み終えた本として登録する/));
		fireEvent.change(screen.getByLabelText("読み終えた日"), { target: { value: "2026-11-30" } });
		fireEvent.click(screen.getByRole("button", { name: "読み終えた本として登録する" }));

		expect(await screen.findByText(/読み終えた本として登録しました/)).toBeDefined();
		expect(api.callsTo("GET /api/v1/books/lookup")[0]?.search.get("isbn")).toBe("9784000000000");
		const body = api.callsTo("POST /api/v1/me/readings")[0]?.body as Record<string, unknown>;
		expect(body).toMatchObject({ status: "finished", finished_on: "2026-11-30" });
		expect("started_on" in body).toBe(false);
	});

	it("ISBN の形式が違えばサーバーに送らない。見つからなければ手入力を案内する", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/lookup": () => apiError("not_found"),
		});
		renderApp({ path: "/add", api });
		fireEvent.click(await screen.findByRole("button", { name: "ISBN で探す" }));
		fireEvent.change(screen.getByLabelText("ISBN"), { target: { value: "1234" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		expect(screen.getByText(/ISBN の形式が正しくありません/)).toBeDefined();
		expect(api.callsTo("GET /api/v1/books/lookup")).toHaveLength(0);

		fireEvent.change(screen.getByLabelText("ISBN"), { target: { value: "4-00-000000-4" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		expect((await screen.findByRole("alert")).textContent).toContain("見つかりませんでした");
		// ISBN-10 は ISBN-13 に正規化して送る
		expect(api.callsTo("GET /api/v1/books/lookup")[0]?.search.get("isbn")).toBe("9784000000000");
	});

	it("手入力: 題名が空・制御文字を含むときは送らない", async () => {
		const api = createMockApi({ "GET /api/v1/me": makeMe() });
		renderApp({ path: "/add", api });
		fireEvent.click(await screen.findByRole("button", { name: "手で入力する" }));
		fireEvent.click(screen.getByRole("button", { name: "この内容で進む" }));
		expect(screen.getByText("題名を入力してください")).toBeDefined();
		fireEvent.change(screen.getByLabelText("題名"), { target: { value: "a\u202Eb" } });
		expect(screen.getByText(/使えない文字/)).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: "この内容で進む" }));
		expect(api.callsTo("POST /api/v1/books")).toHaveLength(0);
	});

	it("すでに読書中の本を読み始めようとしたら、その旨を出す", async () => {
		const book = makeBook();
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"POST /api/v1/books": () => json(book, 201),
			"POST /api/v1/me/readings": () => apiError("already_reading"),
		});
		renderApp({ path: "/add", api });
		fireEvent.click(await screen.findByRole("button", { name: "手で入力する" }));
		fireEvent.change(screen.getByLabelText("題名"), { target: { value: "手入力の本" } });
		fireEvent.change(screen.getByLabelText("著者（任意）"), { target: { value: "甲、乙" } });
		fireEvent.click(screen.getByRole("button", { name: "この内容で進む" }));
		fireEvent.click(await screen.findByRole("button", { name: "読み始めた本として登録する" }));
		expect((await screen.findByRole("alert")).textContent).toContain("すでに読書中です");
		expect(api.callsTo("POST /api/v1/books")[0]?.body).toEqual({
			title: "手入力の本",
			authors: ["甲", "乙"],
		});
		// やり直しても、同じ本をもう一度は作らない
		fireEvent.click(screen.getByRole("button", { name: "読み始めた本として登録する" }));
		await waitFor(() => expect(api.callsTo("POST /api/v1/me/readings")).toHaveLength(2));
		expect(api.callsTo("POST /api/v1/books")).toHaveLength(1);
	});
});

describe("記録の詳細", () => {
	const id = "0193a000-0000-7000-8000-0000000000aa";

	it("読了にすると PATCH し、読了の共有ボタン（図書館が公開なら URL つき）が出る", async () => {
		const reading = makeReading();
		const api = createMockApi({
			"GET /api/v1/me": makeMe({ profile_visibility: "public" }),
			[`GET /api/v1/me/readings/${id}`]: reading,
			[`PATCH /api/v1/me/readings/${id}`]: (call) => ({
				...reading,
				status: "finished",
				finished_on: (call.body as { finished_on: string }).finished_on,
			}),
		});
		renderApp({ path: `/readings/${id}`, api });

		const started = new URL(
			(await screen.findByRole("link", { name: /X に投稿/ })).getAttribute("href") ?? "",
		);
		expect(started.searchParams.get("text")).toContain("読み始めました");

		fireEvent.change(screen.getByLabelText("読み終えた日"), { target: { value: "2026-11-20" } });
		fireEvent.click(screen.getByRole("button", { name: "読了にする" }));

		expect(await screen.findByText(/読み終えた本として登録しました/)).toBeDefined();
		expect(api.callsTo(`PATCH /api/v1/me/readings/${id}`)[0]?.body).toEqual({
			status: "finished",
			finished_on: "2026-11-20",
		});
		const finished = new URL(
			screen.getByRole("link", { name: /X に投稿/ }).getAttribute("href") ?? "",
		);
		expect(finished.searchParams.get("text")).toBe("『手入力の本』を読み終わりました #libx");
		expect(finished.searchParams.get("url")).toBe("https://libx.ngstk.jp/users/test_reader");
	});

	it("未来の日付・1900年より前の日付では読了にできない（サーバーの範囲と同じ）", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			[`GET /api/v1/me/readings/${id}`]: makeReading({ started_on: "2020-01-01" }),
		});
		renderApp({ path: `/readings/${id}`, api });
		const input = await screen.findByLabelText("読み終えた日");
		for (const value of ["2999-01-01", "1899-12-31"]) {
			fireEvent.change(input, { target: { value } });
			expect(screen.getAllByText(/1900年1月1日 から今日までの範囲/).length).toBeGreaterThan(0);
			expect(screen.getByRole("button", { name: "読了にする" }).hasAttribute("disabled")).toBe(
				true,
			);
		}
		expect(api.callsTo(`PATCH /api/v1/me/readings/${id}`)).toHaveLength(0);
	});

	it("読み始めた日より前の日では読了にできない", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			[`GET /api/v1/me/readings/${id}`]: makeReading({ started_on: "2026-11-10" }),
		});
		renderApp({ path: `/readings/${id}`, api });
		fireEvent.change(await screen.findByLabelText("読み終えた日"), {
			target: { value: "2026-11-01" },
		});
		expect(screen.getByText(/読み始めた日より後にしてください/)).toBeDefined();
		expect(screen.getByRole("button", { name: "読了にする" }).hasAttribute("disabled")).toBe(true);
	});

	it("公開設定は選んだだけでは保存されず、「保存する」で PATCH する。非公開にすると共有ボタンが消える", async () => {
		const reading = makeReading();
		const api = createMockApi({
			"GET /api/v1/me": makeMe({ profile_visibility: "public" }),
			[`GET /api/v1/me/readings/${id}`]: reading,
			[`PATCH /api/v1/me/readings/${id}`]: (call) => ({ ...reading, ...(call.body as object) }),
		});
		renderApp({ path: `/readings/${id}`, api });
		await screen.findByRole("link", { name: /X に投稿/ });
		const section = screen.getByRole("region", { name: "公開設定" });
		// 公開設定の説明（60秒）が出ている
		expect(within(section).getByText(/最大60秒残ることがあります/)).toBeDefined();
		const save = within(section).getByRole("button", { name: "公開設定を保存する" });
		expect(save.getAttribute("aria-disabled")).toBe("true");

		// 選ぶ（キーボードの矢印キーでも同じ change が起きる）だけでは、何も送らない
		fireEvent.click(within(section).getByRole("radio", { name: /非公開/ }));
		expect(api.callsTo(`PATCH /api/v1/me/readings/${id}`)).toHaveLength(0);
		expect(screen.getByRole("link", { name: /X に投稿/ })).toBeDefined();
		// 保存中に選択肢を無効にしない（フォーカスを失わせない）
		expect(section.querySelector("fieldset")?.hasAttribute("disabled")).toBe(false);

		fireEvent.click(save);
		await waitFor(() => expect(screen.queryByRole("link", { name: /X に投稿/ })).toBeNull());
		expect(api.callsTo(`PATCH /api/v1/me/readings/${id}`)[0]?.body).toEqual({
			visibility: "private",
		});

		// 非公開 → 公開に変えるときは、何が公開されるかを保存の前に示す
		fireEvent.click(within(section).getByRole("radio", { name: /^公開/ }));
		expect(
			within(section).getByText("保存すると、この本が誰にでも見えるようになります"),
		).toBeDefined();
		expect(api.callsTo(`PATCH /api/v1/me/readings/${id}`)).toHaveLength(1);
		fireEvent.click(within(section).getByRole("button", { name: "公開設定を保存する" }));
		await screen.findByRole("link", { name: /X に投稿/ });
		expect(api.callsTo(`PATCH /api/v1/me/readings/${id}`)[1]?.body).toEqual({
			visibility: "public",
		});
	});

	it("削除は確認してから DELETE し、本棚に戻る", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			[`GET /api/v1/me/readings/${id}`]: makeReading(),
			[`DELETE /api/v1/me/readings/${id}`]: () => noContent(),
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
		});
		renderApp({ path: `/readings/${id}`, api });
		fireEvent.click(await screen.findByRole("button", { name: "この記録を削除する" }));
		expect(api.callsTo(`DELETE /api/v1/me/readings/${id}`)).toHaveLength(0);
		fireEvent.click(screen.getByRole("button", { name: "削除する" }));
		expect(await screen.findByRole("heading", { name: "テスト読者 の図書館" })).toBeDefined();
		expect(api.callsTo(`DELETE /api/v1/me/readings/${id}`)).toHaveLength(1);
	});

	it.each([
		"/readings/..%2F..%2Fme",
		"/readings/%2e%2e%2F%2e%2e%2Fme",
		"/readings/not-a-uuid",
		"/readings/0193a000-0000-7000-8000-0000000000aa%2F..%2F..",
	])("ID の形に合わない %s は、API を呼ばずに「見つかりません」", async (path) => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
		});
		renderApp({ path, api });
		expect(await screen.findByText(/この記録は見つかりませんでした/)).toBeDefined();
		// ログイン状態の確認（1回）以外に、API を呼んでいない
		expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /api/v1/me"]);
	});

	it("応答の形が違っても白い画面にならず、別の画面へ移れば元に戻る", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			// 記録の形をしていない応答（book が無い）
			[`GET /api/v1/me/readings/${id}`]: makeMe(),
			"GET /api/v1/me/readings": { items: [], next_cursor: null },
		});
		// React が描画時の例外をコンソールに出すのを、このテストの間だけ止める
		const consoleError = vi.spyOn(globalThis.console, "error").mockImplementation(() => {});
		try {
			renderApp({ path: `/readings/${id}`, api });
			expect(await screen.findByRole("heading", { name: "表示できませんでした" })).toBeDefined();
			// ヘッダーとフッターは残っている
			fireEvent.click(screen.getByRole("link", { name: "本棚" }));
			expect(await screen.findByRole("heading", { name: "テスト読者 の図書館" })).toBeDefined();
		} finally {
			consoleError.mockRestore();
		}
	});

	it("非公開の記録の題名は、タブの題名に出さない", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			[`GET /api/v1/me/readings/${id}`]: makeReading({ visibility: "private" }),
		});
		renderApp({ path: `/readings/${id}`, api });
		await screen.findByRole("heading", { level: 1, name: "手入力の本" });
		expect(document.title).toBe("記録 | libx");
	});

	it("他人の記録・存在しない記録（404）は「見つかりません」", async () => {
		const api = createMockApi({ "GET /api/v1/me": makeMe() });
		renderApp({ path: `/readings/${id}`, api });
		expect(await screen.findByText(/この記録は見つかりませんでした/)).toBeDefined();
	});
});
