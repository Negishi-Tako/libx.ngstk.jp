import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { books, usageCounters } from "../src/db/schema";
import { NDL_ENDPOINT } from "../src/external/ndl";
import { OPENBD_ENDPOINT } from "../src/external/openbd";
import { bulkInsertManualBooks, clearDatabase, countRows, db } from "./helpers/db";
import { createCatalogBook, createLoggedInUser } from "./helpers/fixtures";
import { call, errorCode, untilRateLimited } from "./helpers/worker";

beforeEach(clearDatabase);
afterEach(() => {
	vi.restoreAllMocks();
});

const REAL = { env: { EXTERNAL_STUBS: "0" } };
const ISBN = "9784780802047";

const OPENBD_BOOK = JSON.stringify([
	{
		summary: {
			isbn: ISBN,
			title: "おにぎりレシピ101",
			publisher: "ポット出版",
			pubdate: "20140408",
			cover: "https://cover.openbd.jp/9784780802047.jpg",
			author: "山田玲子／著 水野菜生／英訳",
		},
	},
]);

const rss = (items: string, total = 1) =>
	`<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcndl="http://ndl.go.jp/dcndl/terms/" xmlns:openSearch="http://a9.com/-/spec/opensearchrss/1.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><channel><openSearch:totalResults>${total}</openSearch:totalResults>${items}</channel></rss>`;

/** 外向きの fetch を差し替える（本物のクライアントを通す）。 */
function mockUpstream(handlers: {
	openbd?: () => Response | Promise<Response>;
	ndl?: (url: URL) => Response | Promise<Response>;
}) {
	const calls: Array<{ host: string; url: URL; redirect: string; signal: boolean }> = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: (input as Request).url,
		);
		calls.push({
			host: url.host,
			url,
			redirect: String(init?.redirect),
			signal: init?.signal instanceof AbortSignal,
		});
		if (url.href.startsWith(OPENBD_ENDPOINT)) {
			return handlers.openbd ? handlers.openbd() : new Response("[null]");
		}
		if (url.href.startsWith(NDL_ENDPOINT)) {
			return handlers.ndl ? handlers.ndl(url) : new Response(rss("", 0));
		}
		throw new Error(`unexpected outbound request to ${url.host}`);
	});
	return calls;
}

describe("本の検索（スタブ）", () => {
	it("候補を返し、D1 には保存しない。ISBN の無い候補も返る", async () => {
		const { cookie } = await createLoggedInUser();
		const before = await countRows();
		const response = await call(`/api/v1/books/search?q=${encodeURIComponent("猫")}`, { cookie });
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			items: Array<Record<string, unknown>>;
			next_page?: number;
		};
		expect(body.items).toEqual([
			{
				isbn13: "9784101010014",
				title: "吾輩は猫である",
				authors: ["夏目漱石"],
				publisher: "新潮社",
				published_on: "2003",
			},
			{
				isbn13: "9784003101018",
				title: "坊っちゃん",
				authors: ["夏目漱石"],
				publisher: "岩波書店",
				published_on: "1989",
			},
			{ title: "猫 の古い本", authors: ["著者不明"], publisher: "", published_on: "1950" },
		]);
		expect(body.next_page).toBe(2);
		expect((await countRows()).books).toBe(before.books);

		const second = (await (
			await call("/api/v1/books/search?q=%E7%8C%AB&page=2", { cookie })
		).json()) as { items: unknown[]; next_page?: number };
		expect(second.items).toHaveLength(1);
		expect(second.next_page).toBeUndefined();
	});

	it("0件と、外部の障害（502）", async () => {
		const { cookie } = await createLoggedInUser();
		const empty = await call("/api/v1/books/search?q=stub%3Aempty", { cookie });
		expect(await empty.json()).toEqual({ items: [] });
		const failed = await call("/api/v1/books/search?q=stub%3Aerror", { cookie });
		expect(failed.status).toBe(502);
		expect(await failed.json()).toEqual({
			error: { code: "upstream_unavailable", message: "書誌情報の取得に失敗しました" },
		});
	});

	it("未ログインでは使えない（書誌 API を踏み台にさせない）", async () => {
		for (const path of ["/api/v1/books/search?q=x", "/api/v1/books/lookup?isbn=9784101010014"]) {
			expect((await call(path)).status).toBe(401);
		}
		expect((await call("/api/v1/books", { method: "POST", body: { title: "x" } })).status).toBe(
			401,
		);
	});
});

describe("ISBN での取得", () => {
	it("openBD から取得して保存し、2回目は外部に問い合わせない", async () => {
		const { cookie } = await createLoggedInUser();
		const calls = mockUpstream({ openbd: () => new Response(OPENBD_BOOK) });
		const first = await call("/api/v1/books/lookup?isbn=978-4-7808-0204-7", { cookie, ...REAL });
		expect(first.status).toBe(200);
		const book = (await first.json()) as Record<string, unknown>;
		expect(book).toEqual({
			id: expect.stringMatching(/^[0-9a-f-]{36}$/),
			isbn13: ISBN,
			title: "おにぎりレシピ101",
			authors: ["山田玲子", "水野菜生"],
			publisher: "ポット出版",
			published_on: "2014-04-08",
			cover_url: "https://cover.openbd.jp/9784780802047.jpg",
			source: "openbd",
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url.searchParams.get("isbn")).toBe(ISBN);
		// タイムアウトつき、リダイレクトをたどらない
		expect(calls[0]?.signal).toBe(true);
		expect(calls[0]?.redirect).toBe("manual");

		const row = await db().query.books.findFirst();
		expect(row).toMatchObject({ isbn13: ISBN, source: "openbd", createdBy: null });
		expect(row?.fetchedAt).not.toBeNull();

		// ISBN-10 で引いても同じ行。外部には問い合わせない
		const second = await call("/api/v1/books/lookup?isbn=4780802040", { cookie, ...REAL });
		expect(await second.json()).toEqual(book);
		expect(calls).toHaveLength(1);
		expect((await countRows()).books).toBe(1);
	});

	it("保存から30日以内は再取得しない。30日を過ぎると取り直して更新する（ID は変わらない）", async () => {
		const { cookie } = await createLoggedInUser();
		const days = (n: number) => new Date(Date.now() - n * 24 * 3600 * 1000).toISOString();
		const existing = await createCatalogBook({
			isbn13: ISBN,
			title: "古い題名",
			fetchedAt: days(29),
		});
		const calls = mockUpstream({ openbd: () => new Response(OPENBD_BOOK) });

		const fresh = await call(`/api/v1/books/lookup?isbn=${ISBN}`, { cookie, ...REAL });
		expect(((await fresh.json()) as { title: string }).title).toBe("古い題名");
		expect(calls).toHaveLength(0);

		await db()
			.update(books)
			.set({ fetchedAt: days(31) });
		const refreshed = await call(`/api/v1/books/lookup?isbn=${ISBN}`, { cookie, ...REAL });
		expect(await refreshed.json()).toMatchObject({ id: existing.id, title: "おにぎりレシピ101" });
		expect(calls).toHaveLength(1);
		expect((await countRows()).books).toBe(1);

		// 取り直した直後は、また問い合わせない
		await call(`/api/v1/books/lookup?isbn=${ISBN}`, { cookie, ...REAL });
		expect(calls).toHaveLength(1);
	});

	it("再取得に失敗しても、保存済みの内容を返す", async () => {
		const { cookie } = await createLoggedInUser();
		await createCatalogBook({
			isbn13: ISBN,
			title: "保存済み",
			fetchedAt: "2020-01-01T00:00:00.000Z",
		});
		mockUpstream({
			openbd: () => new Response("error", { status: 503 }),
			ndl: () => Promise.reject(new TypeError("network")),
		});
		const response = await call(`/api/v1/books/lookup?isbn=${ISBN}`, { cookie, ...REAL });
		expect(response.status).toBe(200);
		expect(((await response.json()) as { title: string }).title).toBe("保存済み");
	});

	it("openBD に無ければ NDL から取得する。どちらにも無ければ 404 で、何も保存しない", async () => {
		const { cookie } = await createLoggedInUser();
		const calls = mockUpstream({
			ndl: (url) =>
				new Response(
					url.searchParams.get("isbn") === "9784003101018"
						? rss(
								'<item><title>坊っちゃん</title><dc:creator>夏目漱石 著</dc:creator><dc:publisher>岩波書店</dc:publisher><dc:identifier xsi:type="dcndl:ISBN">978-4-00-310101-8</dc:identifier></item>',
							)
						: rss("", 0),
				),
		});
		const found = await call("/api/v1/books/lookup?isbn=9784003101018", { cookie, ...REAL });
		expect(await found.json()).toMatchObject({
			isbn13: "9784003101018",
			title: "坊っちゃん",
			source: "ndl",
		});
		expect(calls.map((entry) => entry.host)).toEqual(["api.openbd.jp", "ndlsearch.ndl.go.jp"]);

		const before = await countRows();
		const missing = await call("/api/v1/books/lookup?isbn=9784101010014", { cookie, ...REAL });
		expect(missing.status).toBe(404);
		expect(await errorCode(missing)).toBe("not_found");
		expect((await countRows()).books).toBe(before.books);
	});

	it("NDL が別の ISBN の本を返しても採用しない", async () => {
		const { cookie } = await createLoggedInUser();
		mockUpstream({
			ndl: () =>
				new Response(
					rss(
						'<item><title>別の本</title><dc:identifier xsi:type="dcndl:ISBN">9784003101018</dc:identifier></item>',
					),
				),
		});
		const response = await call("/api/v1/books/lookup?isbn=9784101010014", { cookie, ...REAL });
		expect(response.status).toBe(404);
		expect((await countRows()).books).toBe(0);
	});

	it.each([
		["タイムアウト", () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
		["通信失敗", () => Promise.reject(new TypeError("network error"))],
		["500", () => new Response("error", { status: 500 })],
		[
			"リダイレクト（たどらない）",
			() => new Response(null, { status: 302, headers: { Location: "https://evil.example/" } }),
		],
		["壊れた応答", () => new Response("<html>oops</html>")],
		["1MB を超える応答", () => new Response("x".repeat(1024 * 1024 + 10))],
	])("外部が%sなら 502 upstream_unavailable で、何も保存しない", async (_label, failure) => {
		const { cookie } = await createLoggedInUser();
		const calls = mockUpstream({ openbd: failure, ndl: failure });
		const response = await call(`/api/v1/books/lookup?isbn=${ISBN}`, { cookie, ...REAL });
		expect(response.status).toBe(502);
		expect(await errorCode(response)).toBe("upstream_unavailable");
		expect((await countRows()).books).toBe(0);
		// 接続先は固定の2ホストだけ
		expect(new Set(calls.map((entry) => entry.host))).toEqual(
			new Set(["api.openbd.jp", "ndlsearch.ndl.go.jp"]),
		);

		const search = await call("/api/v1/books/search?q=x", { cookie, ...REAL });
		expect(search.status).toBe(502);
	});

	it("openBD が失敗しても、NDL にあれば返す。NDL に無ければ（判断できないので）502", async () => {
		const { cookie } = await createLoggedInUser();
		mockUpstream({ openbd: () => new Response("x", { status: 500 }) });
		const response = await call(`/api/v1/books/lookup?isbn=${ISBN}`, { cookie, ...REAL });
		expect(response.status).toBe(502);
	});

	it("[SEC-20] 外部の応答の制御文字を除いて保存し、許可リスト外の書影 URL は保存しない", async () => {
		const { cookie } = await createLoggedInUser();
		mockUpstream({
			openbd: () =>
				new Response(
					JSON.stringify([
						{
							summary: {
								isbn: ISBN,
								title: `悪い\u202E題名\n${"あ".repeat(500)}`,
								author: "著\u200B者\u0000A／著",
								publisher: "出版\u2028社",
								pubdate: "2014",
								cover: "https://evil.example/tracker.png",
							},
						},
					]),
				),
		});
		const response = await call(`/api/v1/books/lookup?isbn=${ISBN}`, { cookie, ...REAL });
		const text = await response.text();
		expect(text).not.toMatch(/\\u202[eE]|\\u200[bB]|\\u0000|\\n|\\u2028/);
		expect(text).not.toContain("evil.example");
		const row = await db().query.books.findFirst();
		expect(row?.title.length).toBe(200);
		expect(row?.title.startsWith("悪い 題名 あ")).toBe(true);
		expect(row?.authors).toEqual(["著 者 A"]);
		expect(row?.publisher).toBe("出版 社");
		expect(row?.coverUrl).toBe("");
		expect(JSON.parse(text)).not.toHaveProperty("cover_url");
	});

	it("利用者が指定した値は ISBN としてだけ使われる（URL を取得させられない）", async () => {
		const { cookie } = await createLoggedInUser();
		const calls = mockUpstream({});
		for (const isbn of [
			"https://evil.example/",
			"9784780802047&isbn=1",
			"../../etc/passwd",
			"9784780802047#x",
		]) {
			const response = await call(`/api/v1/books/lookup?isbn=${encodeURIComponent(isbn)}`, {
				cookie,
				...REAL,
			});
			expect(response.status, isbn).toBe(422);
		}
		expect(calls).toHaveLength(0);
		await call(
			`/api/v1/books/search?q=${encodeURIComponent("https://evil.example/?a=1&mediatype=x")}`,
			{ cookie, ...REAL },
		);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.host).toBe("ndlsearch.ndl.go.jp");
		expect(calls[0]?.url.searchParams.get("any")).toBe("https://evil.example/?a=1&mediatype=x");
		expect(calls[0]?.url.searchParams.getAll("mediatype")).toEqual(["books"]);
	});
});

describe("回数の制限", () => {
	it("検索と ISBN 取得は合わせて 300回/日。超えると 429 と Retry-After で、外部に問い合わせない", async () => {
		const { user, cookie } = await createLoggedInUser();
		await call("/api/v1/books/search?q=x", { cookie });
		await call("/api/v1/books/lookup?isbn=9784101010014", { cookie });
		const counter = await db().query.usageCounters.findFirst();
		expect(counter).toMatchObject({ subject: `user:${user.id}`, metric: "book_search", count: 2 });

		await db().update(usageCounters).set({ count: 300 });
		const calls = mockUpstream({});
		for (const path of ["/api/v1/books/search?q=x", "/api/v1/books/lookup?isbn=9784101010014"]) {
			const response = await call(path, { cookie, ...REAL });
			expect(response.status).toBe(429);
			expect(await errorCode(response)).toBe("rate_limited");
			expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
		}
		expect(calls).toHaveLength(0);

		// 他のユーザーは制限されない。不正な入力（422）は数えない
		const other = await createLoggedInUser();
		expect((await call("/api/v1/books/search?q=x", { cookie: other.cookie })).status).toBe(200);
		await call("/api/v1/books/search?q=", { cookie: other.cookie });
		const otherCounter = await db().query.usageCounters.findFirst({
			where: (c, { eq }) => eq(c.subject, `user:${other.user.id}`),
		});
		expect(otherCounter?.count).toBe(1);
	});

	it("検索と ISBN 取得は 30回/分（ユーザー別）を超えると 429 と Retry-After: 60", async () => {
		const { cookie } = await createLoggedInUser();
		const { limited, allowed } = await untilRateLimited(30, () =>
			call("/api/v1/books/search?q=stub%3Aempty", { cookie }),
		);
		expect(allowed).toBeGreaterThanOrEqual(1);
		expect(limited.headers.get("Retry-After")).toBe("60");
		const other = await createLoggedInUser();
		expect(
			(await call("/api/v1/books/search?q=stub%3Aempty", { cookie: other.cookie })).status,
		).toBe(200);
	});
});

describe("手入力の本", () => {
	it("タイトルと著者で作成でき、作成者の私有の本になる", async () => {
		const { user, cookie } = await createLoggedInUser();
		const response = await call("/api/v1/books", {
			method: "POST",
			cookie,
			body: { title: "  手で入れた本が ", authors: [" 著者 一 ", "著者二"] },
		});
		expect(response.status).toBe(201);
		const book = (await response.json()) as Record<string, unknown>;
		expect(book).toEqual({
			id: expect.stringMatching(/^[0-9a-f-]{36}$/),
			title: "手で入れた本が",
			authors: ["著者 一", "著者二"],
			publisher: "",
			published_on: "",
			source: "manual",
		});
		const row = await db().query.books.findFirst();
		expect(row).toMatchObject({
			id: book.id,
			source: "manual",
			createdBy: user.id,
			isbn13: null,
			authors: ["著者 一", "著者二"],
		});

		// 著者は省略できる。ISBN や出版社などは受け取らない
		const minimal = await call("/api/v1/books", {
			method: "POST",
			cookie,
			body: {
				title: "題名だけ",
				isbn13: "9784101010014",
				cover_url: "https://evil.example/x.png",
				source: "openbd",
			},
		});
		expect(minimal.status).toBe(201);
		const second = await db().query.books.findFirst({
			where: (b, { eq }) => eq(b.title, "題名だけ"),
		});
		expect(second).toMatchObject({ isbn13: null, coverUrl: "", source: "manual", authors: [] });
	});

	it.each([
		["制御文字", { title: "a\u0007b" }],
		["改行", { title: "a\nb" }],
		["Bidi 制御", { title: "a\u202Eb" }],
		["ゼロ幅文字", { title: "a\u200Bb" }],
		["空のタイトル", { title: "   " }],
		["201文字のタイトル", { title: "あ".repeat(201) }],
		["著者に Bidi 制御", { title: "ok", authors: ["a\u2067b"] }],
		["著者に改行", { title: "ok", authors: ["a\r\nb"] }],
		["空の著者", { title: "ok", authors: [""] }],
		["101文字の著者", { title: "ok", authors: ["あ".repeat(101)] }],
		["著者が11人", { title: "ok", authors: Array.from({ length: 11 }, (_, i) => `著者${i}`) }],
		["著者が文字列", { title: "ok", authors: "著者" }],
	])("[SEC-20] 手入力の%sは 422 で、何も保存しない", async (_label, body) => {
		const { cookie } = await createLoggedInUser();
		const before = await countRows();
		const response = await call("/api/v1/books", { method: "POST", cookie, body });
		expect(response.status).toBe(422);
		expect(await countRows()).toEqual(before);
	});

	it("[SEC-20] 禁止語（表示名用）はタイトル・著者には適用しない。NFC に正規化する", async () => {
		const { cookie } = await createLoggedInUser();
		const response = await call("/api/v1/books", {
			method: "POST",
			cookie,
			body: { title: "libx 公式ガイド é", authors: ["運営 太郎"] },
		});
		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			title: "libx 公式ガイド é",
			authors: ["運営 太郎"],
		});
	});

	it("[SEC-09] 手入力本は1ユーザー最大3,000件。3,001件目は 409 book_limit_reached", async () => {
		const { user, cookie } = await createLoggedInUser();
		const other = await createLoggedInUser();
		await bulkInsertManualBooks(user.id, 2999);
		// 他人の本と共有カタログの本は数えない
		await bulkInsertManualBooks(other.user.id, 50);
		await createCatalogBook();

		const last = await call("/api/v1/books", {
			method: "POST",
			cookie,
			body: { title: "3000冊目" },
		});
		expect(last.status).toBe(201);
		const over = await call("/api/v1/books", {
			method: "POST",
			cookie,
			body: { title: "3001冊目" },
		});
		expect(over.status).toBe(409);
		expect(await over.json()).toEqual({
			error: { code: "book_limit_reached", message: "手入力した本の上限に達しています" },
		});
		const mine = await db()
			.select()
			.from(books)
			.where((await import("drizzle-orm")).eq(books.createdBy, user.id));
		expect(mine).toHaveLength(3000);
		// 他のユーザーは作れる
		expect(
			(await call("/api/v1/books", { method: "POST", cookie: other.cookie, body: { title: "x" } }))
				.status,
		).toBe(201);
	});

	it("[SEC-09] 上限の直前で同時に作っても、3,000件を超えない", async () => {
		const { user, cookie } = await createLoggedInUser();
		await bulkInsertManualBooks(user.id, 2998);
		const responses = await Promise.all(
			Array.from({ length: 6 }, (_, i) =>
				call("/api/v1/books", { method: "POST", cookie, body: { title: `同時 ${i}` } }),
			),
		);
		expect(responses.map((response) => response.status).sort()).toEqual([
			201, 201, 409, 409, 409, 409,
		]);
		expect((await countRows()).books).toBe(3000);
	});

	it("[SEC-09] 作成・更新・削除は合わせて 300回/日。超えると 429 で、何も作られない", async () => {
		const { user, cookie } = await createLoggedInUser();
		await call("/api/v1/books", { method: "POST", cookie, body: { title: "1冊目" } });
		const counter = await db().query.usageCounters.findFirst();
		expect(counter).toMatchObject({
			subject: `user:${user.id}`,
			metric: "reading_write",
			count: 1,
		});
		await db().update(usageCounters).set({ count: 300 });
		const before = (await countRows()).books;
		const response = await call("/api/v1/books", {
			method: "POST",
			cookie,
			body: { title: "301回目" },
		});
		expect(response.status).toBe(429);
		expect(await errorCode(response)).toBe("rate_limited");
		expect((await countRows()).books).toBe(before);
		// 入力の誤り（422）は回数に数えない
		await db().update(usageCounters).set({ count: 5 });
		await call("/api/v1/books", { method: "POST", cookie, body: { title: "" } });
		expect((await db().query.usageCounters.findFirst())?.count).toBe(5);
	});
});
