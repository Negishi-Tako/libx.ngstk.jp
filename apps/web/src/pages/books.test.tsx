import type { Reading } from "@libx/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	apiError,
	createMockApi,
	describedText,
	json,
	makeBook,
	makeMe,
	makeReading,
	noContent,
	renderApp,
} from "../test/harness";
import { isbnProblem, parseAuthors } from "./AddBook";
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
		// 読み終えた本は、書影があっても背で棚に並ぶ（厚さ・高さは全部同じ）
		const shelf2026 = await screen.findByRole("list", { name: "2026年に読み終えた本" });
		const withIsbn = within(shelf2026).getByRole("link", { name: /書影のある本/ });
		expect(withIsbn.getAttribute("href")).toBe("/readings/0193a000-0000-7000-8000-000000000011");
		expect(withIsbn.querySelector("img")).toBeNull();
		// 色は出版社ごと。ISBN の無い本は無地
		expect(withIsbn.querySelector(".spine")?.className).toMatch(/tone-\d/);

		const shelf2025 = screen.getByRole("list", { name: "2025年に読み終えた本" });
		const manual = within(shelf2025).getByRole("link", { name: /去年の本.*非公開/ });
		expect(manual.querySelector(".spine")?.className).not.toMatch(/tone-\d/);

		// 読んでいる本は、表紙を見せて並ぶ
		const now = screen.getByRole("region", { name: "読んでいる本" });
		const reading1 = within(now).getByRole("link", { name: /手入力の本/ });
		expect(reading1.getAttribute("href")).toBe(`/readings/${reading.id}`);
		expect(reading1.querySelector(".cover")).not.toBeNull();
		// 並べ方の決まりを示している
		expect(screen.getByText(/背の色は出版社ごと/)).toBeDefined();
		// 図書館が非公開のときは、「公開ページ」リンクの位置に「非公開」とだけ出す
		expect(screen.queryByRole("link", { name: "公開ページ" })).toBeNull();
		const head = screen.getByRole("heading", { level: 1 }).parentElement;
		if (!head) throw new Error("見出しがありません");
		expect(within(head).getByText("非公開", { exact: true })).toBeDefined();
		// 見出しまわりに、ハンドルや冊数の羅列を出さない
		expect(screen.queryByText(/@test_reader/)).toBeNull();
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
		fireEvent.click(await screen.findByRole("button", { name: /選ぶ.*古い本/ }));
		// 選んだだけでは、手入力の本を作らない（記録を登録するときに作る）
		await screen.findByRole("button", { name: "読み始めた本として登録する" });
		expect(api.callsTo("POST /api/v1/books")).toHaveLength(0);
		// 本を選んだ後は、検索フォームと検索結果を出さない（選んだ本と記録の入力だけにする）
		expect(screen.queryByLabelText("題名または著者")).toBeNull();
		expect(screen.queryByRole("region", { name: "検索結果" })).toBeNull();
		expect(screen.queryByRole("button", { name: /選ぶ.*新しい本/ })).toBeNull();
		// 「選び直す」で、検索結果を残したまま戻れる
		fireEvent.click(screen.getByRole("button", { name: "選び直す" }));
		fireEvent.click(screen.getByRole("button", { name: /選ぶ.*古い本/ }));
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
		fireEvent.click(await screen.findByRole("button", { name: /選ぶ.*新しい本/ }));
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
		// どこが違うかを伝える
		expect(screen.getByText(/4 桁になっています。ISBN は 13 桁/)).toBeDefined();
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

describe("本の追加: ISBN の無い候補", () => {
	it("選んだ本の要約には、保存されるもの（題名と著者）だけを出す", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": {
				items: [
					{ title: "古い本", authors: ["昔の人"], publisher: "消える出版社", published_on: "1950" },
				],
			},
		});
		renderApp({ path: "/add", api });
		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "本" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		// 検索結果には書誌の出版社と年を出す
		expect(await screen.findByText("消える出版社 ・ 1950")).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: /選ぶ.*古い本/ }));
		await screen.findByRole("button", { name: "選び直す" });
		expect(screen.getAllByText("古い本").length).toBeGreaterThan(0);
		expect(screen.getAllByText("昔の人").length).toBeGreaterThan(0);
		expect(screen.queryByText(/消える出版社/)).toBeNull();
	});

	it("題名や著者に登録できない文字がある候補は、選んだ時点で手入力の画面に移し、直してもらう", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": {
				items: [
					{
						title: "壊れた\u202E題名",
						authors: ["著者\u0000甲"],
						publisher: "",
						published_on: "",
					},
				],
			},
		});
		renderApp({ path: "/add", api });
		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "本" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		fireEvent.click(await screen.findByRole("button", { name: /選ぶ/ }));

		// 記録の入力には進まず、理由と、直す欄（題名・著者が入った状態）を出す
		expect((await screen.findByRole("alert")).textContent).toContain(
			"選んだ本の題名か著者に、登録できない文字が含まれています",
		);
		expect(screen.queryByRole("button", { name: "選び直す" })).toBeNull();
		const title = screen.getByLabelText("題名") as HTMLInputElement;
		expect(title.value).toBe("壊れた\u202E題名");
		expect(screen.getAllByText(/使えない文字/).length).toBeGreaterThan(0);

		// 直せば進める
		fireEvent.change(title, { target: { value: "壊れた題名" } });
		fireEvent.change(screen.getByLabelText("著者（任意）"), { target: { value: "著者甲" } });
		fireEvent.click(screen.getByRole("button", { name: "この内容で進む" }));
		await screen.findByRole("button", { name: "選び直す" });
		expect(api.callsTo("POST /api/v1/books")).toHaveLength(0);
	});
});

describe("本の追加: 読み込み中と失敗時の案内", () => {
	it("探している間は、押したボタンと結果の場所で進行中と分かる。終わると結果に置き換わる", async () => {
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		// 検索の応答だけ、合図があるまで待たせる
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": async () => {
				await gate;
				return { items: [{ title: "古い本", authors: [], publisher: "", published_on: "" }] };
			},
		});
		const { container } = renderApp({ path: "/add", api });

		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "本" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));

		const button = await screen.findByRole("button", { name: "探しています" });
		expect(button.getAttribute("aria-busy")).toBe("true");
		expect(screen.getByText("本を探しています…")).toBeDefined();
		expect(container.querySelector(".results .skeleton")).not.toBeNull();
		// 進行中にもう一度押しても、二重には送らない
		fireEvent.click(button);

		release?.();
		expect(await screen.findByRole("button", { name: /選ぶ.*古い本/ })).toBeDefined();
		expect(container.querySelector(".skeleton")).toBeNull();
		expect(api.callsTo("GET /api/v1/books/search")).toHaveLength(1);
	});

	it("0件のとき: 言い換えを促し、ISBN で探す・入力した語を引き継いで手入力する、へ進める", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": { items: [] },
		});
		renderApp({ path: "/add", api });
		fireEvent.change(await screen.findByLabelText("題名または著者"), {
			target: { value: "まぼろしの本" },
		});
		fireEvent.click(screen.getByRole("button", { name: "探す" }));

		expect(
			await screen.findByText("「まぼろしの本」に一致する本は見つかりませんでした"),
		).toBeDefined();
		expect(screen.getByText(/題名の一部だけ、または著者名だけで探す/)).toBeDefined();
		expect(screen.getByRole("button", { name: "ISBN で探してみる" })).toBeDefined();

		fireEvent.click(screen.getByRole("button", { name: "この題名で手入力する" }));
		expect((screen.getByLabelText("題名") as HTMLInputElement).value).toBe("まぼろしの本");
	});

	it("外部サービスの障害（502）のとき: もう一度試す・手で入力する、を示す", async () => {
		let healthy = false;
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": () =>
				healthy
					? { items: [{ title: "古い本", authors: [], publisher: "", published_on: "" }] }
					: apiError("upstream_unavailable"),
		});
		renderApp({ path: "/add", api });
		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "本" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("本の情報を取得できませんでした");
		expect(alert.textContent).toContain("書誌の検索サービスが応答しませんでした");
		expect(within(alert).getByRole("button", { name: "この題名で手入力する" })).toBeDefined();

		healthy = true;
		fireEvent.click(within(alert).getByRole("button", { name: "もう一度試す" }));
		expect(await screen.findByRole("button", { name: /選ぶ.*古い本/ })).toBeDefined();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("回数の上限（429）のとき: 待ち時間を伝える", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/search": () => apiError("rate_limited", { "Retry-After": "42" }),
		});
		renderApp({ path: "/add", api });
		fireEvent.change(await screen.findByLabelText("題名または著者"), { target: { value: "本" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("検索の回数が上限に達しました");
		expect(alert.textContent).toContain("42 秒ほど待ってから");
		expect(within(alert).queryByRole("button", { name: "もう一度試す" })).toBeNull();
	});

	it("ISBN の形式違いは、どこが違うかを伝える", () => {
		expect(isbnProblem("9784003101018")).toBeNull();
		expect(isbnProblem("4-00-310101-4")).toBeNull();
		expect(isbnProblem("")).toBe("ISBN を入力してください");
		expect(isbnProblem("97840031010ab")).toContain("数字以外の文字");
		expect(isbnProblem("978400310101")).toContain("12 桁になっています");
		expect(isbnProblem("1234003101018")).toContain("978 または 979 で始まります");
		expect(isbnProblem("9784003101019")).toContain("最後の1桁");
	});

	it("ISBN で見つからないとき: 題名で探す・手で入力する、を示す", async () => {
		const api = createMockApi({
			"GET /api/v1/me": makeMe(),
			"GET /api/v1/books/lookup": () => apiError("not_found"),
		});
		renderApp({ path: "/add", api });
		fireEvent.click(await screen.findByRole("button", { name: "ISBN で探す" }));
		fireEvent.change(screen.getByLabelText("ISBN"), { target: { value: "9784003101018" } });
		fireEvent.click(screen.getByRole("button", { name: "探す" }));
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("この ISBN の本は見つかりませんでした");
		fireEvent.click(within(alert).getByRole("button", { name: "題名で探してみる" }));
		expect(screen.getByLabelText("題名または著者")).toBeDefined();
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
		// 公開設定は「編集」の中。告知（60秒）は常時は出さず、選んだ時点で出す
		expect(section.closest("details")).not.toBeNull();
		expect(section.textContent).not.toContain("最大60秒");
		const save = within(section).getByRole("button", { name: "公開設定を保存する" });
		expect(save.getAttribute("aria-disabled")).toBe("true");

		// 選ぶ（キーボードの矢印キーでも同じ change が起きる）だけでは、何も送らない
		fireEvent.click(within(section).getByRole("radio", { name: /非公開/ }));
		expect(api.callsTo(`PATCH /api/v1/me/readings/${id}`)).toHaveLength(0);
		expect(screen.getByRole("link", { name: /X に投稿/ })).toBeDefined();
		expect(within(section).getByText(/最大60秒残ることがあります/)).toBeDefined();
		// 告知は保存ボタンの説明にもなっている
		expect(describedText(save)).toContain("最大60秒残ることがあります");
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
		expect(
			describedText(within(section).getByRole("button", { name: "公開設定を保存する" })),
		).toContain("この本が誰にでも見えるようになります");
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
		// 「元に戻せません」は、ダイアログの説明として読み上げられる
		expect(describedText(screen.getByRole("dialog", { name: "記録を削除しますか" }))).toContain(
			"元に戻せません",
		);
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
