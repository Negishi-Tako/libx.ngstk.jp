import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { readings, usageCounters, users } from "../src/db/schema";
import { bulkInsertReadings, clearDatabase, countRows, db } from "./helpers/db";
import {
	createCatalogBook,
	createLoggedInUser,
	createManualBook,
	createReading,
} from "./helpers/fixtures";
import { call, errorCode } from "./helpers/worker";

beforeEach(clearDatabase);

const PATH = "/api/v1/me/readings";
const TODAY = () => new Date().toISOString().slice(0, 10);

type ReadingBody = {
	id: string;
	book: { id: string; title: string };
	status: string;
	visibility: string;
	started_on?: string;
	finished_on?: string;
};

async function create(cookie: string, body: Record<string, unknown>) {
	return call(PATH, { method: "POST", cookie, body });
}

/** 非正規化した件数（users）と、実際に数えた件数。 */
async function counts(userId: string) {
	const user = await db().query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) });
	const rows = await db().select().from(readings).where(eq(readings.userId, userId));
	return {
		stored: {
			publicReading: user?.publicReadingCount,
			publicFinished: user?.publicFinishedCount,
			total: user?.readingsTotal,
		},
		actual: {
			publicReading: rows.filter((row) => row.visibility === "public" && row.status === "reading")
				.length,
			publicFinished: rows.filter((row) => row.visibility === "public" && row.status === "finished")
				.length,
			total: rows.length,
		},
	};
}

async function expectCountsConsistent(userId: string, label: string) {
	const { stored, actual } = await counts(userId);
	expect(stored, label).toEqual(actual);
	return actual;
}

describe("読書記録の作成", () => {
	it("読み始める: 開始日を省略すると今日になり、既定は公開", async () => {
		const { cookie } = await createLoggedInUser();
		const book = await createCatalogBook({ title: "読む本" });
		const response = await create(cookie, { book_id: book.id, status: "reading" });
		expect(response.status).toBe(201);
		const body = (await response.json()) as ReadingBody;
		expect(body).toMatchObject({
			book: { id: book.id, title: "読む本", source: "openbd" },
			status: "reading",
			visibility: "public",
			started_on: TODAY(),
		});
		expect(body).not.toHaveProperty("finished_on");
		const row = await db().query.readings.findFirst();
		expect(row).toMatchObject({ sortKey: TODAY(), finishedOn: null });
	});

	it("読了済みの本を、開始日なしで登録できる", async () => {
		const { cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		const response = await create(cookie, {
			book_id: book.id,
			status: "finished",
			finished_on: "2020-05-05",
			visibility: "private",
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as ReadingBody;
		expect(body).toMatchObject({
			status: "finished",
			finished_on: "2020-05-05",
			visibility: "private",
		});
		expect(body).not.toHaveProperty("started_on");
		expect((await db().query.readings.findFirst())?.sortKey).toBe("2020-05-05");
	});

	it("同じ本が既に読書中なら 409 already_reading。読了済みなら再読できる", async () => {
		const { cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		expect((await create(cookie, { book_id: book.id, status: "reading" })).status).toBe(201);
		const duplicate = await create(cookie, { book_id: book.id, status: "reading" });
		expect(duplicate.status).toBe(409);
		expect(await errorCode(duplicate)).toBe("already_reading");
		expect((await countRows()).readings).toBe(1);

		expect(
			(await create(cookie, { book_id: book.id, status: "finished", finished_on: "2020-01-01" }))
				.status,
		).toBe(201);
		expect(
			(await create(cookie, { book_id: book.id, status: "finished", finished_on: "2021-01-01" }))
				.status,
		).toBe(201);
	});

	it("同時に読み始めても、読書中は1つだけ", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		const responses = await Promise.all(
			Array.from({ length: 4 }, () => create(cookie, { book_id: book.id, status: "reading" })),
		);
		expect(responses.map((response) => response.status).sort()).toEqual([201, 409, 409, 409]);
		expect(await expectCountsConsistent(user.id, "同時作成")).toEqual({
			publicReading: 1,
			publicFinished: 0,
			total: 1,
		});
	});

	it("存在しない本は 404", async () => {
		const { cookie } = await createLoggedInUser();
		const response = await create(cookie, {
			book_id: "0193a5b0-7c3e-7d4a-9b1c-2f3e4d5c6b7a",
			status: "reading",
		});
		expect(response.status).toBe(404);
		expect(await errorCode(response)).toBe("not_found");
	});
});

describe("読書記録の更新", () => {
	it("読了にする（読了日を省略すると今日）。sort_key が読了日に変わる", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		const reading = await createReading(user.id, book.id, { startedOn: "2020-01-01" });
		const response = await call(`${PATH}/${reading.id}`, {
			method: "PATCH",
			cookie,
			body: { status: "finished" },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			status: "finished",
			started_on: "2020-01-01",
			finished_on: TODAY(),
		});
		expect((await db().query.readings.findFirst())?.sortKey).toBe(TODAY());

		const dated = await call(`${PATH}/${reading.id}`, {
			method: "PATCH",
			cookie,
			body: { finished_on: "2020-02-02" },
		});
		expect(await dated.json()).toMatchObject({ finished_on: "2020-02-02" });
		expect((await db().query.readings.findFirst())?.sortKey).toBe("2020-02-02");
	});

	it("日付の制約: 読了日は開始日以降。読書中は読了日を持てず、開始日を消せない", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		const reading = await createReading(user.id, book.id, { startedOn: "2020-03-10" });
		const patch = (body: Record<string, unknown>) =>
			call(`${PATH}/${reading.id}`, { method: "PATCH", cookie, body });
		const before = await db().query.readings.findFirst();
		for (const body of [
			{ status: "finished", finished_on: "2020-03-09" },
			{ finished_on: "2020-04-01" },
			{ started_on: null },
			{ status: "finished", finished_on: null },
			{ status: "finished", finished_on: "2020-02-30" },
			{},
		]) {
			const response = await patch(body);
			expect(response.status, JSON.stringify(body)).toBe(422);
		}
		expect(await db().query.readings.findFirst()).toEqual(before);

		// 同じ日は可。読了後は開始日を消せる
		expect((await patch({ status: "finished", finished_on: "2020-03-10" })).status).toBe(200);
		const cleared = await patch({ started_on: null });
		expect(cleared.status).toBe(200);
		expect(await cleared.json()).not.toHaveProperty("started_on");
		// 開始日を読了日より後にはできない
		expect((await patch({ started_on: "2020-03-11" })).status).toBe(422);
	});

	it("読書中に戻すと読了日が消える。同じ本が別に読書中なら 409", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		const finished = await createReading(user.id, book.id, {
			status: "finished",
			startedOn: null,
			finishedOn: "2020-01-01",
		});
		const back = await call(`${PATH}/${finished.id}`, {
			method: "PATCH",
			cookie,
			body: { status: "reading" },
		});
		expect(back.status).toBe(200);
		const body = (await back.json()) as ReadingBody;
		expect(body).toMatchObject({ status: "reading", started_on: TODAY() });
		expect(body).not.toHaveProperty("finished_on");

		const another = await createReading(user.id, book.id, {
			status: "finished",
			startedOn: null,
			finishedOn: "2021-01-01",
		});
		const conflict = await call(`${PATH}/${another.id}`, {
			method: "PATCH",
			cookie,
			body: { status: "reading" },
		});
		expect(conflict.status).toBe(409);
		expect(await errorCode(conflict)).toBe("already_reading");
		// 失敗した更新は何も変えない
		expect(
			(await db().query.readings.findFirst({ where: (r, { eq }) => eq(r.id, another.id) }))?.status,
		).toBe("finished");
	});
});

describe("所有者確認", () => {
	it("[SEC-08] 他人の記録の ID に対する GET / PATCH / DELETE は 404 で、何も変わらない", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser({ profileVisibility: "public" });
		const book = await createCatalogBook();
		const theirs = await createReading(bob.user.id, book.id, { visibility: "public" });
		const before = await db().query.readings.findMany();
		const usersBefore = await db().query.users.findMany();

		const responses = [
			await call(`${PATH}/${theirs.id}`, { cookie: alice.cookie }),
			await call(`${PATH}/${theirs.id}`, {
				method: "PATCH",
				cookie: alice.cookie,
				body: { visibility: "private" },
			}),
			await call(`${PATH}/${theirs.id}`, {
				method: "PATCH",
				cookie: alice.cookie,
				body: { status: "finished" },
			}),
			await call(`${PATH}/${theirs.id}`, { method: "DELETE", cookie: alice.cookie }),
		];
		const missing = await call(`${PATH}/0193a5b0-7c3e-7d4a-9b1c-2f3e4d5c6b7a`, {
			cookie: alice.cookie,
		});
		const missingBody = await missing.text();
		for (const response of responses) {
			expect(response.status).toBe(404);
			// 存在しない ID と同じ応答（公開の記録であっても、この API からは見えない）
			expect(await response.text()).toBe(missingBody);
		}
		expect(await db().query.readings.findMany()).toEqual(before);
		expect(await db().query.users.findMany()).toEqual(usersBefore);
		// 本人は操作できる
		expect((await call(`${PATH}/${theirs.id}`, { cookie: bob.cookie })).status).toBe(200);
	});

	it("[SEC-08] 一覧には自分の記録だけが出る（他人の公開記録も出ない）", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser({ profileVisibility: "public" });
		const book = await createCatalogBook();
		const mine = await createReading(alice.user.id, book.id, { visibility: "private" });
		await createReading(bob.user.id, book.id);
		const body = (await (await call(PATH, { cookie: alice.cookie })).json()) as {
			items: ReadingBody[];
		};
		expect(body.items.map((item) => item.id)).toEqual([mine.id]);
	});

	it("[SEC-08] 他人の手入力本の ID では記録を作れない（404。存在を明かさない）", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		const bobsBook = await createManualBook(bob.user.id, { title: "ボブだけの本" });
		const before = await countRows();

		const response = await create(alice.cookie, { book_id: bobsBook.id, status: "reading" });
		expect(response.status).toBe(404);
		const missing = await create(alice.cookie, {
			book_id: "0193a5b0-7c3e-7d4a-9b1c-2f3e4d5c6b7a",
			status: "reading",
		});
		expect(await response.text()).toBe(await missing.text());
		const finished = await create(alice.cookie, {
			book_id: bobsBook.id,
			status: "finished",
			finished_on: "2020-01-01",
		});
		expect(finished.status).toBe(404);
		expect((await countRows()).readings).toBe(before.readings);

		// 自分の手入力本と、共有カタログの本は使える
		const mine = await createManualBook(alice.user.id);
		const catalog = await createCatalogBook();
		expect((await create(alice.cookie, { book_id: mine.id, status: "reading" })).status).toBe(201);
		expect((await create(alice.cookie, { book_id: catalog.id, status: "reading" })).status).toBe(
			201,
		);
		expect((await create(bob.cookie, { book_id: bobsBook.id, status: "reading" })).status).toBe(
			201,
		);
	});

	it("[SEC-08] 記録の本を、更新で他人の本に差し替えることはできない（book_id は変更できない）", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		const catalog = await createCatalogBook();
		const bobsBook = await createManualBook(bob.user.id);
		const reading = await createReading(alice.user.id, catalog.id);
		await call(`${PATH}/${reading.id}`, {
			method: "PATCH",
			cookie: alice.cookie,
			body: { book_id: bobsBook.id, visibility: "private" },
		});
		expect((await db().query.readings.findFirst())?.bookId).toBe(catalog.id);
	});
});

describe("上限と件数", () => {
	it("[SEC-09] 非正規化した件数が、作成・更新・公開設定変更・削除の後に実数と一致する", async () => {
		const { user, cookie } = await createLoggedInUser();
		const other = await createLoggedInUser();
		const [a, b, c] = [
			await createCatalogBook(),
			await createCatalogBook(),
			await createCatalogBook(),
		];
		await create(other.cookie, { book_id: a.id, status: "reading" });

		const first = (await (
			await create(cookie, { book_id: a.id, status: "reading" })
		).json()) as ReadingBody;
		expect(await expectCountsConsistent(user.id, "作成")).toEqual({
			publicReading: 1,
			publicFinished: 0,
			total: 1,
		});
		const second = (await (
			await create(cookie, {
				book_id: b.id,
				status: "finished",
				finished_on: "2020-01-01",
				visibility: "private",
			})
		).json()) as ReadingBody;
		expect(await expectCountsConsistent(user.id, "非公開で作成")).toEqual({
			publicReading: 1,
			publicFinished: 0,
			total: 2,
		});
		await create(cookie, { book_id: c.id, status: "finished", finished_on: "2020-01-02" });
		expect(await expectCountsConsistent(user.id, "読了を作成")).toEqual({
			publicReading: 1,
			publicFinished: 1,
			total: 3,
		});

		await call(`${PATH}/${first.id}`, { method: "PATCH", cookie, body: { status: "finished" } });
		expect(await expectCountsConsistent(user.id, "読了にする")).toEqual({
			publicReading: 0,
			publicFinished: 2,
			total: 3,
		});
		await call(`${PATH}/${second.id}`, { method: "PATCH", cookie, body: { visibility: "public" } });
		expect(await expectCountsConsistent(user.id, "公開にする")).toEqual({
			publicReading: 0,
			publicFinished: 3,
			total: 3,
		});
		await call(`${PATH}/${first.id}`, { method: "PATCH", cookie, body: { visibility: "private" } });
		expect(await expectCountsConsistent(user.id, "非公開にする")).toEqual({
			publicReading: 0,
			publicFinished: 2,
			total: 3,
		});
		await call(`${PATH}/${second.id}`, { method: "DELETE", cookie });
		expect(await expectCountsConsistent(user.id, "削除")).toEqual({
			publicReading: 0,
			publicFinished: 1,
			total: 2,
		});

		// 失敗した操作（404、409、422）の後も一致している
		await create(cookie, { book_id: "0193a5b0-7c3e-7d4a-9b1c-2f3e4d5c6b7a", status: "reading" });
		await call(`${PATH}/${first.id}`, {
			method: "PATCH",
			cookie,
			body: { finished_on: "1999-01-01", started_on: "2000-01-01" },
		});
		await expectCountsConsistent(user.id, "失敗の後");
		// 他人の件数は影響を受けない
		expect(await expectCountsConsistent(other.user.id, "他人")).toEqual({
			publicReading: 1,
			publicFinished: 0,
			total: 1,
		});
	});

	it("[SEC-09] 件数がずれていても、次の変更で数え直される（差分加算ではない）", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		await createReading(user.id, book.id, { status: "finished" });
		await db()
			.update(users)
			.set({ publicReadingCount: 99, publicFinishedCount: 99, readingsTotal: 99 })
			.where(eq(users.id, user.id));
		const other = await createCatalogBook();
		await create(cookie, { book_id: other.id, status: "reading" });
		expect(await expectCountsConsistent(user.id, "数え直し")).toEqual({
			publicReading: 1,
			publicFinished: 1,
			total: 2,
		});
	});

	it("[SEC-09] 記録は1ユーザー合計3,000件。3,001件目は 409 reading_limit_reached", async () => {
		const { user, cookie } = await createLoggedInUser();
		const other = await createLoggedInUser();
		const book = await createCatalogBook();
		await bulkInsertReadings(user.id, book.id, 2999, "private");
		await db().update(users).set({ readingsTotal: 2999 }).where(eq(users.id, user.id));

		const last = await create(cookie, {
			book_id: book.id,
			status: "finished",
			finished_on: "2020-01-01",
		});
		expect(last.status).toBe(201);
		const over = await create(cookie, {
			book_id: book.id,
			status: "finished",
			finished_on: "2020-01-02",
		});
		expect(over.status).toBe(409);
		expect(await over.json()).toEqual({
			error: { code: "reading_limit_reached", message: "読書記録の上限に達しています" },
		});
		expect((await counts(user.id)).actual.total).toBe(3000);
		expect((await counts(user.id)).stored.total).toBe(3000);
		// 他のユーザーは作れる。1件消せばまた作れる
		expect((await create(other.cookie, { book_id: book.id, status: "reading" })).status).toBe(201);
		const victim = (await last.json()) as ReadingBody;
		expect((await call(`${PATH}/${victim.id}`, { method: "DELETE", cookie })).status).toBe(204);
		expect(
			(await create(cookie, { book_id: book.id, status: "finished", finished_on: "2020-01-03" }))
				.status,
		).toBe(201);
	});

	it("[SEC-09] 上限の直前で同時に作っても 3,000件を超えない", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		await bulkInsertReadings(user.id, book.id, 2998);
		await db().update(users).set({ readingsTotal: 2998 }).where(eq(users.id, user.id));
		const responses = await Promise.all(
			Array.from({ length: 6 }, (_, i) =>
				create(cookie, { book_id: book.id, status: "finished", finished_on: `2020-01-0${i + 1}` }),
			),
		);
		expect(responses.map((response) => response.status).sort()).toEqual([
			201, 201, 409, 409, 409, 409,
		]);
		expect((await counts(user.id)).actual.total).toBe(3000);
	});

	it("[SEC-09] 作成・更新・削除は合わせて 300回/日（手入力本の作成と合算）。超えると 429 で、何も変わらない", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		const created = (await (
			await create(cookie, { book_id: book.id, status: "reading" })
		).json()) as ReadingBody;
		await call(`${PATH}/${created.id}`, {
			method: "PATCH",
			cookie,
			body: { visibility: "private" },
		});
		await call("/api/v1/books", { method: "POST", cookie, body: { title: "手入力" } });
		expect(await db().query.usageCounters.findFirst()).toMatchObject({
			subject: `user:${user.id}`,
			metric: "reading_write",
			count: 3,
		});

		await db().update(usageCounters).set({ count: 300 });
		const before = await db().query.readings.findMany();
		const attempts = [
			await create(cookie, { book_id: book.id, status: "finished", finished_on: "2020-01-01" }),
			await call(`${PATH}/${created.id}`, {
				method: "PATCH",
				cookie,
				body: { visibility: "public" },
			}),
			await call(`${PATH}/${created.id}`, { method: "DELETE", cookie }),
		];
		for (const response of attempts) {
			expect(response.status).toBe(429);
			expect(await errorCode(response)).toBe("rate_limited");
			expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
		}
		expect(await db().query.readings.findMany()).toEqual(before);
		// 読み取りは制限されない
		expect((await call(PATH, { cookie })).status).toBe(200);
		expect((await call(`${PATH}/${created.id}`, { cookie })).status).toBe(200);
	});
});

describe("一覧とページネーション", () => {
	async function seed(userId: string, bookId: string) {
		// sort_key が同じものを含む7件（同じ日は ID の降順で並ぶ）
		const days = [
			"2020-01-05",
			"2020-01-05",
			"2020-01-04",
			"2020-01-03",
			"2020-01-03",
			"2020-01-03",
			"2020-01-01",
		];
		for (const day of days) {
			await createReading(userId, bookId, { status: "finished", startedOn: null, finishedOn: day });
		}
		const rows = await db().select().from(readings).where(eq(readings.userId, userId));
		return rows
			.sort((a, b) =>
				a.sortKey === b.sortKey ? (a.id < b.id ? 1 : -1) : a.sortKey < b.sortKey ? 1 : -1,
			)
			.map((row) => row.id);
	}

	it("sort_key の新しい順に、重複も欠落もなく最後まで辿れる（境界: 同じ日付、ちょうど割り切れる件数）", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		const expected = await seed(user.id, book.id);

		for (const limit of [1, 2, 3, 7, 8, 100]) {
			const seen: string[] = [];
			let cursor: string | null = null;
			let pages = 0;
			do {
				const query: string = `?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`;
				const body = (await (await call(`${PATH}${query}`, { cookie })).json()) as {
					items: ReadingBody[];
					next_cursor: string | null;
				};
				expect(body.items.length).toBeLessThanOrEqual(limit);
				seen.push(...body.items.map((item) => item.id));
				cursor = body.next_cursor;
				pages += 1;
			} while (cursor !== null && pages < 20);
			expect(seen, `limit=${limit}`).toEqual(expected);
			expect(pages, `limit=${limit}`).toBe(Math.ceil(7 / limit));
		}
	});

	it("status で絞り込める。既定の件数は20", async () => {
		const { user, cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		await seed(user.id, book.id);
		const active = await createReading(user.id, book.id, {
			status: "reading",
			startedOn: "2019-01-01",
		});
		const reading = (await (await call(`${PATH}?status=reading`, { cookie })).json()) as {
			items: ReadingBody[];
			next_cursor: string | null;
		};
		expect(reading.items.map((item) => item.id)).toEqual([active.id]);
		expect(reading.next_cursor).toBeNull();
		const finished = (await (await call(`${PATH}?status=finished`, { cookie })).json()) as {
			items: ReadingBody[];
		};
		expect(finished.items).toHaveLength(7);

		await bulkInsertReadings(user.id, book.id, 30);
		const all = (await (await call(PATH, { cookie })).json()) as {
			items: ReadingBody[];
			next_cursor: string | null;
		};
		expect(all.items).toHaveLength(20);
		expect(all.next_cursor).not.toBeNull();
	});

	it("不正なカーソルは 400 invalid_cursor。書き換えても他人の記録は見えない", async () => {
		const alice = await createLoggedInUser();
		const bob = await createLoggedInUser();
		const book = await createCatalogBook();
		await seed(bob.user.id, book.id);
		for (const cursor of ["abc", "!!!", btoa(JSON.stringify(["2020-01-01"]))]) {
			const response = await call(`${PATH}?cursor=${encodeURIComponent(cursor)}`, {
				cookie: alice.cookie,
			});
			expect(response.status, cursor).toBe(400);
			expect(await errorCode(response)).toBe("invalid_cursor");
		}
		// 形式の正しいカーソルを自作しても、WHERE の user_id で絞られる
		const forged = btoa(
			JSON.stringify(["2099-01-01", "ffffffff-ffff-7fff-bfff-ffffffffffff"]),
		).replace(/=+$/, "");
		const body = (await (
			await call(`${PATH}?cursor=${forged}`, { cookie: alice.cookie })
		).json()) as { items: unknown[] };
		expect(body.items).toEqual([]);
	});
});
