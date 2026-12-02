import { EMBED_CSS_VERSION } from "@libx/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { books, readings, users } from "../src/db/schema";
import { bulkInsertReadings, clearDatabase, countRows, db } from "./helpers/db";
import type { UserRow } from "./helpers/fixtures";
import {
	createCatalogBook,
	createLoggedInUser,
	createManualBook,
	createReading,
} from "./helpers/fixtures";
import {
	call,
	errorCode,
	INDEX_TEMPLATE,
	indexAssets,
	nextIp,
	untilRateLimited,
} from "./helpers/worker";

beforeEach(clearDatabase);

const assets = () => ({ ASSETS: indexAssets() });

/** 公開系の3経路。 */
const ROUTES = {
	profileJson: (username: string) => `/api/v1/public/users/${username}`,
	readingsJson: (username: string) => `/api/v1/public/users/${username}/readings`,
	readingsJsonReading: (username: string) =>
		`/api/v1/public/users/${username}/readings?status=reading`,
	embedShelf: (username: string) => `/embed/users/${username}`,
	embedReading: (username: string) => `/embed/users/${username}?view=reading`,
	ogp: (username: string) => `/users/${username}`,
} as const;
type RouteName = keyof typeof ROUTES;
const ROUTE_NAMES = Object.keys(ROUTES) as RouteName[];

/** libx が付けるヘッダ（プラットフォームが付ける cf-ray・date は対象外）。 */
function ownHeaders(response: Response): Record<string, string> {
	const headers: Record<string, string> = {};
	for (const [name, value] of response.headers) {
		if (name === "cf-ray" || name === "date") continue;
		headers[name] = value;
	}
	return headers;
}

async function snapshot(response: Response) {
	return {
		status: response.status,
		body: await response.clone().text(),
		headers: ownHeaders(response),
	};
}

/** 件数つきで記録を作る（非正規化した件数を実数に合わせる）。 */
async function recount(userId: string): Promise<void> {
	const rows = await db().select().from(readings).where(eq(readings.userId, userId));
	await db()
		.update(users)
		.set({
			publicReadingCount: rows.filter(
				(row) => row.visibility === "public" && row.status === "reading",
			).length,
			publicFinishedCount: rows.filter(
				(row) => row.visibility === "public" && row.status === "finished",
			).length,
			readingsTotal: rows.length,
		})
		.where(eq(users.id, userId));
}

interface Scenario {
	owner: UserRow;
	ownerCookie: string;
	otherCookie: string;
}

/**
 * 公開の本2冊（読了・読書中）と、非公開の本2冊（読了・読書中）を持つユーザーを作る。
 * 題名に目印を入れて、応答に出ているかどうかを確かめる。
 */
async function scenario(profileVisibility: "public" | "private"): Promise<Scenario> {
	const owner = await createLoggedInUser({
		username: `test_${profileVisibility}_owner`,
		displayName: "持ち主の表示名",
		profileVisibility,
	});
	const other = await createLoggedInUser();
	const make = async (
		title: string,
		status: "reading" | "finished",
		visibility: "public" | "private",
	) => {
		const book = await createCatalogBook({ title });
		await createReading(owner.user.id, book.id, {
			status,
			visibility,
			startedOn: "2020-01-01",
			...(status === "finished" ? { finishedOn: "2020-02-01" } : {}),
		});
	};
	await make("PUBLIC-FINISHED-BOOK", "finished", "public");
	await make("PUBLIC-READING-BOOK", "reading", "public");
	await make("PRIVATE-FINISHED-BOOK", "finished", "private");
	await make("PRIVATE-READING-BOOK", "reading", "private");
	await recount(owner.user.id);
	return { owner: owner.user, ownerCookie: owner.cookie, otherCookie: other.cookie };
}

const VIEWERS = ["匿名", "他人", "本人"] as const;
function cookieFor(viewer: (typeof VIEWERS)[number], s: Scenario): string | undefined {
	return viewer === "匿名" ? undefined : viewer === "他人" ? s.otherCookie : s.ownerCookie;
}

describe("可視性マトリクス", () => {
	const cases = ROUTE_NAMES.flatMap((route) => VIEWERS.map((viewer) => [route, viewer] as const));

	it.each(cases)(
		"[SEC-01] プロフィール公開 × %s × 閲覧者=%s: 公開の記録だけが見え、非公開の記録は見えない",
		async (route, viewer) => {
			const s = await scenario("public");
			const cookie = cookieFor(viewer, s);
			const response = await call(ROUTES[route](s.owner.username), {
				...(cookie ? { cookie } : {}),
				env: assets(),
			});
			expect(response.status).toBe(200);
			const body = await response.text();
			// 非公開の記録は、どの経路・どの閲覧者（本人を含む）にも出ない
			expect(body).not.toContain("PRIVATE-FINISHED-BOOK");
			expect(body).not.toContain("PRIVATE-READING-BOOK");
			// 表示名は出る。一覧系には、対応する状態の公開の記録が出る
			if (route !== "readingsJson" && route !== "readingsJsonReading")
				expect(body).toContain("持ち主の表示名");
			if (route === "readingsJson" || route === "embedShelf") {
				expect(body).toContain("PUBLIC-FINISHED-BOOK");
				expect(body).not.toContain("PUBLIC-READING-BOOK");
			}
			if (route === "readingsJsonReading" || route === "embedReading") {
				expect(body).toContain("PUBLIC-READING-BOOK");
				expect(body).not.toContain("PUBLIC-FINISHED-BOOK");
			}
			// 件数は公開の記録だけ（非公開を含む 2 にならない）
			if (route === "profileJson") {
				expect(JSON.parse(body)).toEqual({
					username: s.owner.username,
					display_name: "持ち主の表示名",
					counts: { reading: 1, finished: 1 },
				});
			}
		},
	);

	it.each(cases)(
		"[SEC-01] プロフィール非公開 × %s × 閲覧者=%s: 404 で、不存在のユーザーと同じ応答（ステータス・本文・ヘッダ）",
		async (route, viewer) => {
			const s = await scenario("private");
			const cookie = cookieFor(viewer, s);
			const options = { ...(cookie ? { cookie } : {}), env: assets() };
			const hidden = await snapshot(await call(ROUTES[route](s.owner.username), options));
			// 同じ長さの、存在しないユーザーネーム
			const missingName = `test_private_ownex`;
			expect(missingName.length).toBe(s.owner.username.length);
			const missing = await snapshot(await call(ROUTES[route](missingName), options));

			expect(hidden.status).toBe(404);
			expect(hidden).toEqual(missing);
			// 中身が一切出ていない
			for (const secret of [
				"持ち主の表示名",
				"PUBLIC-FINISHED-BOOK",
				"PUBLIC-READING-BOOK",
				"PRIVATE-",
				s.owner.username,
				s.owner.id,
			]) {
				expect(hidden.body).not.toContain(secret);
			}
		},
	);

	it("[SEC-01] 非公開と不存在の 404 は、規則に合わない名前・予約語・大文字違いでも同じ応答", async () => {
		const s = await scenario("private");
		for (const route of ROUTE_NAMES) {
			const base = await snapshot(await call(ROUTES[route]("test_nobody_here"), { env: assets() }));
			for (const name of [
				"admin",
				"a",
				"Test_Private_Owner",
				"%E3%81%82",
				"a-b",
				"x".repeat(60),
				"null",
			]) {
				const response = await snapshot(await call(ROUTES[route](name), { env: assets() }));
				expect(response.status, `${route} ${name}`).toBe(404);
				expect(response.body, `${route} ${name}`).toBe(base.body);
				expect(response.headers, `${route} ${name}`).toEqual(base.headers);
			}
		}
		expect(s.owner.profileVisibility).toBe("private");
	});

	it("[SEC-01] 公開系の 404 の本文には、リクエストごとに変わる値（ユーザーネームなど）が入らない", async () => {
		for (const route of ROUTE_NAMES) {
			const first = await call(ROUTES[route]("test_aaaaaaaa"), { env: assets() });
			const second = await call(ROUTES[route]("test_bbbbbbbb"), { env: assets() });
			const body = await first.text();
			expect(body, route).toBe(await second.text());
			expect(body, route).not.toContain("test_aaaaaaaa");
		}
	});

	it("[SEC-01] 公開のユーザーネームは大文字で指定しても同じ内容が返る", async () => {
		const s = await scenario("public");
		const lower = await (await call(ROUTES.profileJson(s.owner.username))).text();
		const upper = await (await call(ROUTES.profileJson(s.owner.username.toUpperCase()))).text();
		expect(upper).toBe(lower);
	});

	it("[SEC-01] 他人の手入力本でも、公開の記録なら題名と著者が出る。非公開なら出ない", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const shown = await createManualBook(owner.user.id, {
			title: "MANUAL-PUBLIC",
			authors: ["手入力の著者"],
		});
		const hidden = await createManualBook(owner.user.id, { title: "MANUAL-PRIVATE" });
		const unused = await createManualBook(owner.user.id, { title: "MANUAL-UNUSED" });
		await createReading(owner.user.id, shown.id, { status: "finished" });
		await createReading(owner.user.id, hidden.id, { status: "finished", visibility: "private" });
		const body = await (await call(ROUTES.readingsJson(owner.user.username))).text();
		expect(body).toContain("MANUAL-PUBLIC");
		expect(body).toContain("手入力の著者");
		expect(body).not.toContain("MANUAL-PRIVATE");
		expect(body).not.toContain(unused.title);
	});
});

describe("公開応答のフィールド", () => {
	it("[SEC-02] 公開 JSON のキー集合が固定されている（内部 ID・visibility・時刻・非公開を含む件数を持たない）", async () => {
		const owner = await createLoggedInUser({
			profileVisibility: "public",
			username: "test_golden",
			displayName: "ゴールデン",
		});
		const withCover = await createCatalogBook({
			isbn13: "9784780802047",
			title: "書影のある本",
			authors: ["著者A", "著者B"],
			publisher: "出版社",
			coverUrl: "https://cover.openbd.jp/9784780802047.jpg",
		});
		const manual = await createManualBook(owner.user.id, { title: "手入力の本" });
		await createReading(owner.user.id, withCover.id, {
			status: "finished",
			startedOn: "2020-01-01",
			finishedOn: "2020-02-01",
		});
		await createReading(owner.user.id, manual.id, {
			status: "finished",
			startedOn: null,
			finishedOn: "2020-01-15",
		});
		await recount(owner.user.id);

		const profile = await (await call(ROUTES.profileJson("test_golden"))).json();
		expect(profile).toEqual({
			username: "test_golden",
			display_name: "ゴールデン",
			counts: { reading: 0, finished: 2 },
		});
		expect(Object.keys(profile as object).sort()).toEqual(["counts", "display_name", "username"]);
		expect(Object.keys((profile as { counts: object }).counts).sort()).toEqual([
			"finished",
			"reading",
		]);

		const list = (await (await call(ROUTES.readingsJson("test_golden"))).json()) as {
			items: Array<Record<string, unknown>>;
		};
		expect(list).toEqual({
			items: [
				{
					book: {
						title: "書影のある本",
						authors: ["著者A", "著者B"],
						publisher: "出版社",
						isbn13: "9784780802047",
						cover_url: "https://cover.openbd.jp/9784780802047.jpg",
					},
					status: "finished",
					started_on: "2020-01-01",
					finished_on: "2020-02-01",
				},
				{
					book: { title: "手入力の本", authors: [], publisher: "" },
					status: "finished",
					finished_on: "2020-01-15",
				},
			],
			next_cursor: null,
		});
		expect(Object.keys(list).sort()).toEqual(["items", "next_cursor"]);

		// どの応答にも、内部の値が出ていない
		const raw = JSON.stringify([profile, list]);
		for (const forbidden of [
			owner.user.id,
			withCover.id,
			manual.id,
			owner.user.webauthnUserHandle,
			"visibility",
			"created_at",
			"updated_at",
			"sort_key",
			"user_id",
			"created_by",
			"readings_total",
			'"id"',
		]) {
			expect(raw, forbidden).not.toContain(forbidden);
		}
	});

	it("[SEC-02] 許可リスト外の書影 URL は、DB に入っていても出力しない", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const book = await createCatalogBook({
			title: "悪い書影",
			coverUrl: "https://evil.example/tracker.png",
		});
		await createReading(owner.user.id, book.id, { status: "finished" });
		for (const route of [ROUTES.readingsJson, ROUTES.embedShelf]) {
			const body = await (await call(route(owner.user.username))).text();
			expect(body).toContain("悪い書影");
			expect(body).not.toContain("evil.example");
		}
	});
});

describe("公開系は Cookie を無視する", () => {
	it.each(ROUTE_NAMES.map((name) => [name] as const))(
		"[SEC-03] %s: 本人・他人のセッション Cookie や壊れた Cookie を付けても応答が変わらない",
		async (route) => {
			for (const visibility of ["public", "private"] as const) {
				await clearDatabase();
				const s = await scenario(visibility);
				const path = ROUTES[route](s.owner.username);
				const anonymous = await snapshot(await call(path, { env: assets() }));
				for (const cookie of [
					s.ownerCookie,
					s.otherCookie,
					"__Host-libx_session=garbage",
					"__Host-libx_flow=x; other=1",
				]) {
					const response = await snapshot(await call(path, { cookie, env: assets() }));
					expect(response, `${visibility} ${cookie.slice(0, 30)}`).toEqual(anonymous);
				}
				// Cookie を発行もしない
				expect(anonymous.headers).not.toHaveProperty("set-cookie");
			}
		},
	);

	it("[SEC-03] 公開系は Cookie をアセットの取得にも渡さない", async () => {
		const s = await scenario("public");
		const requests: Request[] = [];
		await call(ROUTES.ogp(s.owner.username), {
			cookie: s.ownerCookie,
			env: { ASSETS: indexAssets(requests) },
		});
		expect(requests).toHaveLength(1);
		expect(requests[0]?.headers.get("Cookie")).toBeNull();
	});
});

/** HTML のタグ（開始タグ）を、引用符の中の > を区切りと見なさずに取り出す。 */
function tagsOf(html: string): string[] {
	const tags: string[] = [];
	let i = 0;
	while (i < html.length) {
		if (html.charAt(i) === "<" && /[a-zA-Z]/.test(html.charAt(i + 1))) {
			let j = i + 1;
			let quote = "";
			while (j < html.length) {
				const char = html.charAt(j);
				if (quote !== "") {
					if (char === quote) quote = "";
				} else if (char === '"' || char === "'") {
					quote = char;
				} else if (char === ">") {
					break;
				}
				j += 1;
			}
			tags.push(html.slice(i, j + 1));
			i = j + 1;
		} else {
			i += 1;
		}
	}
	return tags;
}

/** HTML を解釈して、現れた要素名・属性名・リンク先を集める（HTMLRewriter。ブラウザと同じく属性値の中は属性にしない）。 */
async function parseHtml(
	html: string,
): Promise<{ tags: string[]; attributes: string[]; links: string[]; titles: string[] }> {
	const tags: string[] = [];
	const attributes: string[] = [];
	const links: string[] = [];
	const titles: string[] = [];
	const rewriter = new HTMLRewriter().on("*", {
		element(element) {
			tags.push(element.tagName.toLowerCase());
			for (const [rawName, value] of element.attributes) {
				const name = (rawName ?? "").toLowerCase();
				attributes.push(name);
				if (name === "href" || name === "src") links.push(value ?? "");
				if (name === "title") titles.push(value ?? "");
			}
		},
	});
	await rewriter.transform(new Response(html)).text();
	return { tags, attributes, links, titles };
}

describe("エスケープ", () => {
	const PAYLOADS = [
		"<script>alert(1)</script>",
		'"><img src=x onerror=alert(1)>',
		"</title><script>alert(2)</script>",
		`x" onmouseover="alert(3)`,
		"'><svg onload=alert(4)>",
		"a&b <b>太字</b> &amp; &lt;",
		"</head><body><script>alert(5)</script>",
	];

	it.each(PAYLOADS)(
		"[SEC-12] 表示名 %j を入れても、/users/* の OGP の属性と <title> から抜け出さない",
		async (payload) => {
			const owner = await createLoggedInUser({ profileVisibility: "public", displayName: payload });
			const response = await call(ROUTES.ogp(owner.user.username), { env: assets() });
			expect(response.status).toBe(200);
			const html = await response.text();

			// 要素の数が元のテンプレートから変わっていない（タグを足せていない）
			const count = (text: string, tag: string) =>
				text.split(new RegExp(`<${tag}[\\s>/]`, "i")).length - 1;
			for (const tag of ["script", "img", "svg", "meta", "title", "body", "head", "b"]) {
				expect(count(html, tag), tag).toBe(count(INDEX_TEMPLATE, tag));
			}
			// イベント属性が増えていない（引用符の中を除いた、タグの属性名を調べる）
			for (const tag of tagsOf(html)) {
				const withoutValues = tag.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
				expect(withoutValues, tag).not.toMatch(/\son[a-z]+\s*=/i);
			}
			expect(tagsOf(html).length).toBe(tagsOf(INDEX_TEMPLATE).length);

			// 属性値・title を HTML として読み直すと、元の表示名がそのまま得られる
			const decode = (value: string) =>
				value
					.replaceAll("&lt;", "<")
					.replaceAll("&gt;", ">")
					.replaceAll("&quot;", '"')
					.replaceAll("&#39;", "'")
					.replaceAll("&apos;", "'")
					.replaceAll("&amp;", "&");
			const ogTitle = /<meta property="og:title" content="([^"]*)"/.exec(html)?.[1];
			expect(ogTitle).toBeDefined();
			expect(decode(ogTitle ?? "")).toBe(`${payload} の図書館 | libx`);
			const title = /<title>([\s\S]*?)<\/title>/.exec(html)?.[1];
			expect(decode(title ?? "")).toBe(`${payload} の図書館 | libx`);
			// 生の < や " が属性値・title の中に残っていない
			expect(ogTitle).not.toMatch(/[<>]/);
			expect(title).not.toContain("<");
		},
	);

	it("[SEC-12] /users/* は OGP メタ・noindex を設定し、テンプレートの他の部分を変えない", async () => {
		const owner = await createLoggedInUser({
			profileVisibility: "public",
			username: "test_ogp",
			displayName: "山田",
		});
		const book = await createCatalogBook();
		await createReading(owner.user.id, book.id, { status: "finished" });
		await recount(owner.user.id);
		const html = await (await call(ROUTES.ogp("test_ogp"), { env: assets() })).text();
		expect(html).toContain("<title>山田 の図書館 | libx</title>");
		expect(html).toContain('<meta name="robots" content="noindex"');
		expect(html).toContain('<meta property="og:title" content="山田 の図書館 | libx"');
		expect(html).toContain('<meta property="og:description" content="読了 1 冊、読書中 0 冊"');
		expect(html).toContain(
			'<meta property="og:url" content="http://localhost:8787/users/test_ogp"',
		);
		expect(html).toContain(
			'<meta property="og:image" content="http://localhost:8787/og/default.png"',
		);
		expect(html).toContain('<meta property="og:type" content="profile"');
		expect(html).toContain('<meta name="twitter:card" content="summary"');
		expect(html).toContain('<script type="module" src="/assets/index-abc.js"></script>');
		expect(html).toContain('<div id="root"></div>');

		// 非公開・不存在は汎用メタ + noindex
		const generic = await call(ROUTES.ogp("test_nobody"), { env: assets() });
		const genericHtml = await generic.text();
		expect(generic.status).toBe(404);
		expect(genericHtml).toContain("<title>libx</title>");
		expect(genericHtml).toContain('<meta name="robots" content="noindex"');
		expect(genericHtml).toContain('<meta property="og:title" content="libx"');
		expect(genericHtml).toContain('<meta property="og:url" content="http://localhost:8787/"');
	});

	it("陽性対照: 属性から抜け出した HTML なら、解釈の結果にイベント属性と script が現れる（下の検査が空振りしていない）", async () => {
		const broken = await parseHtml(
			'<ul><li class="embed-item" title="x" onmouseover="alert(1)">a</li><script>1</script></ul>',
		);
		expect(broken.attributes).toContain("onmouseover");
		expect(broken.tags).toContain("script");
		const escaped = await parseHtml(
			'<ul><li class="embed-item" title="x&quot; onmouseover=&quot;alert(1)">a</li></ul>',
		);
		expect(escaped.attributes).toEqual(["class", "title"]);
		// HTMLRewriter は属性値の文字参照を解かずに返す
		expect(escaped.titles).toEqual(["x&quot; onmouseover=&quot;alert(1)"]);
	});

	it.each(PAYLOADS)(
		"[SEC-12] 表示名・題名・著者に %j を入れても、/embed/* の HTML がエスケープされ、スクリプトが入らない",
		async (payload) => {
			const owner = await createLoggedInUser({ profileVisibility: "public", displayName: payload });
			const manual = await createManualBook(owner.user.id, { title: payload, authors: [payload] });
			const catalog = await createCatalogBook({
				title: `${payload} 2`,
				coverUrl: "https://cover.openbd.jp/x.jpg",
			});
			await createReading(owner.user.id, manual.id, { status: "finished" });
			await createReading(owner.user.id, catalog.id, { status: "reading" });
			for (const path of [
				ROUTES.embedShelf(owner.user.username),
				ROUTES.embedReading(owner.user.username),
			]) {
				const html = await (await call(path)).text();
				expect(html).not.toMatch(/<script/i);
				expect(html).not.toMatch(/<svg/i);
				expect(html).not.toMatch(/<b>/i);
				// 【検査を書き換えた理由（2026-12-02。レビューで重点的に見てほしい箇所）】
				// 以前は「タグの中に on...= という文字が無い」ことを正規表現
				// （/<[^>]*\son[a-z]+\s*=/i）で確かめていた。UI の作り直しで、埋め込みの背（<li>）に題名の全文を
				// title 属性で入れるようになった（背の文字は16文字で切るため）。すると、題名が
				// `x" onmouseover="alert(3)` のとき、出力は正しくエスケープされた
				// `<li title="x&quot; onmouseover=&quot;alert(3) ／ ...">` になるが、タグの中に
				// ` onmouseover=` という文字があるので、正規表現は失敗する（誤検知）。
				// そこで、HTML をパーサ（HTMLRewriter）で解釈し、**実際に属性になった名前**を調べる形に替えた。
				// 属性値の中の文字は属性にならないので、エスケープが効いていれば on* は現れない。
				// エスケープが壊れて属性から抜け出した場合に、この検査が反応することは、上の「陽性対照」で確かめている。
				// 検査の範囲は以前より広い（全要素の全属性名、要素名、href / src の行き先）。
				// title 属性そのものが抜け出していないことは、下の `<li class="embed-item" title="[^"]*">` で確かめる
				const parsed = await parseHtml(html);
				expect(parsed.tags).not.toContain("script");
				expect(parsed.tags).not.toContain("svg");
				expect(parsed.tags).not.toContain("b");
				expect(parsed.attributes.filter((name) => /^on/i.test(name))).toEqual([]);
				expect(parsed.attributes).not.toContain("style");
				expect(parsed.attributes).not.toContain("srcdoc");
				expect(parsed.tags.filter((tag) => tag === "img").length).toBeLessThanOrEqual(1);
				// 背の title 属性（題名の全文）は、値の中に引用符があっても属性から抜け出していない
				if (path === ROUTES.embedShelf(owner.user.username)) {
					expect(parsed.titles.length).toBe(1);
					expect(parsed.titles[0]).toContain("／");
					expect(html).toMatch(/<li class="embed-item" title="[^"]*">/);
				}
				expect(parsed.links.every((href) => /^(https?:\/\/|\/)/.test(href))).toBe(true);
				expect(html).not.toMatch(/javascript:/i);
				expect(html).not.toMatch(/\sstyle\s*=/i);
				// img は書影のものだけ（1つ以下）で、src は許可ホスト
				const images = html.match(/<img[^>]*>/gi) ?? [];
				expect(images.length).toBeLessThanOrEqual(1);
				for (const image of images) {
					expect(image).toContain('src="https://cover.openbd.jp/');
					expect(image).toContain('referrerpolicy="no-referrer"');
				}
				// エスケープされた形で入っている
				expect(html).toContain(
					payload
						.replaceAll("&", "&amp;")
						.replaceAll("<", "&lt;")
						.replaceAll(">", "&gt;")
						.replaceAll('"', "&quot;")
						.replaceAll("'", "&#39;"),
				);
			}
		},
	);

	it("[SEC-12] 埋め込み HTML に <script> が無く、外部リンクは rel=noopener noreferrer、非公開は固定の HTML", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public", username: "test_embed" });
		const html = await (await call(ROUTES.embedShelf("test_embed"))).text();
		expect(html.startsWith("<!DOCTYPE html>") || html.startsWith("<html")).toBe(true);
		expect(html).not.toMatch(/<script/i);
		// ハッシュの付かない CSS は、版つきの URL で参照する（1年の immutable キャッシュでも更新が届くように）
		expect(html).toContain(
			`<link rel="stylesheet" href="/assets/embed.css?v=${EMBED_CSS_VERSION}"`,
		);
		const links = html.match(/<a [^>]*>/g) ?? [];
		expect(links.length).toBeGreaterThan(0);
		for (const link of links) {
			expect(link).toContain('target="_blank"');
			expect(link).toContain('rel="noopener noreferrer"');
			expect(link).toMatch(/href="http:\/\/localhost:8787\//);
		}
		const unavailable = await call(ROUTES.embedShelf("test_nobody"));
		expect(unavailable.status).toBe(404);
		const text = await unavailable.text();
		expect(text).toContain("この図書館は表示できません。");
		expect(text).not.toMatch(/<script/i);
		expect(owner.user.username).toBe("test_embed");
	});

	it("埋め込みのクエリ: 未知の値は既定値に丸め、limit は最大30", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const book = await createCatalogBook();
		await bulkInsertReadings(owner.user.id, book.id, 40);
		const count = async (query: string) =>
			(
				(await (await call(`/embed/users/${owner.user.username}${query}`)).text()).match(
					/class="embed-item"/g,
				) ?? []
			).length;
		expect(await count("")).toBe(12);
		expect(await count("?limit=5")).toBe(5);
		expect(await count("?limit=30")).toBe(30);
		expect(await count("?limit=31")).toBe(12);
		expect(await count("?limit=abc&view=zzz&theme=%3Cscript%3E")).toBe(12);
		const dark = await (await call(`/embed/users/${owner.user.username}?theme=dark`)).text();
		expect(dark).toContain('class="theme-dark"');
		const injected = await (
			await call(`/embed/users/${owner.user.username}?theme=%22%3E%3Cscript%3E`)
		).text();
		expect(injected).toContain('class="theme-light"');
		expect(injected).not.toMatch(/<script/i);
	});
});

describe("CORS", () => {
	it("[SEC-14] /api/v1/public/* だけ Access-Control-Allow-Origin: *。Allow-Credentials は付けない（404 も同じ）", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		for (const path of [
			ROUTES.profileJson(owner.user.username),
			ROUTES.readingsJson(owner.user.username),
			ROUTES.profileJson("test_nobody"),
			"/api/v1/public/nope",
		]) {
			const response = await call(path, { headers: { Origin: "https://example.org" } });
			expect(response.headers.get("Access-Control-Allow-Origin"), path).toBe("*");
			expect(response.headers.get("Access-Control-Allow-Credentials"), path).toBeNull();
		}
	});

	it("[SEC-14] 公開 JSON 以外は CORS ヘッダを返さない（別オリジンからの読み取りを許可しない）", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const paths: Array<[string, string]> = [
			["GET", "/api/v1/me"],
			["GET", "/api/v1/auth/config"],
			["GET", "/api/v1/auth/username-available?username=test_x"],
			["GET", "/api/v1/me/readings"],
			["GET", "/api/v1/books/search?q=x"],
			["GET", "/healthz"],
			["GET", "/readyz"],
			["GET", "/api/v1/nope"],
			["GET", ROUTES.ogp(owner.user.username)],
			["GET", ROUTES.embedShelf(owner.user.username)],
			["GET", "/"],
			["OPTIONS", "/api/v1/me"],
			["OPTIONS", "/api/v1/auth/passkey/login/options"],
		];
		for (const [method, path] of paths) {
			const response = await call(path, {
				method,
				cookie: owner.cookie,
				origin: "https://evil.example",
				contentType: null,
				headers: {
					"Access-Control-Request-Method": "POST",
					"Access-Control-Request-Headers": "content-type",
				},
				env: assets(),
			});
			for (const header of [
				"Access-Control-Allow-Origin",
				"Access-Control-Allow-Credentials",
				"Access-Control-Allow-Methods",
				"Access-Control-Allow-Headers",
			]) {
				expect(response.headers.get(header), `${method} ${path} ${header}`).toBeNull();
			}
		}
	});
});

describe("非公開化・削除の即時反映", () => {
	async function visible(username: string, title: string) {
		const results: Record<string, { status: number; hasTitle: boolean }> = {};
		for (const route of ROUTE_NAMES) {
			const response = await call(ROUTES[route](username), { env: assets() });
			results[route] = {
				status: response.status,
				hasTitle: (await response.text()).includes(title),
			};
		}
		return results;
	}

	it("[SEC-19] プロフィールを非公開にした直後のリクエストから、公開 JSON・埋め込み・OGP が 404 になる", async () => {
		const owner = await createLoggedInUser({
			profileVisibility: "public",
			displayName: "消える表示名",
		});
		const book = await createCatalogBook({ title: "SHOWN-BOOK" });
		await call("/api/v1/me/readings", {
			method: "POST",
			cookie: owner.cookie,
			body: { book_id: book.id, status: "finished", finished_on: "2020-01-01" },
		});
		const before = await visible(owner.user.username, "SHOWN-BOOK");
		expect(Object.values(before).every((entry) => entry.status === 200)).toBe(true);
		expect(before.readingsJson?.hasTitle).toBe(true);
		expect(before.embedShelf?.hasTitle).toBe(true);

		const patched = await call("/api/v1/me", {
			method: "PATCH",
			cookie: owner.cookie,
			body: { profile_visibility: "private" },
		});
		expect(patched.status).toBe(200);

		for (const route of ROUTE_NAMES) {
			const response = await call(ROUTES[route](owner.user.username), { env: assets() });
			expect(response.status, route).toBe(404);
			const body = await response.text();
			expect(body, route).not.toContain("SHOWN-BOOK");
			expect(body, route).not.toContain("消える表示名");
		}
		// 公開に戻すと、すぐ見える
		await call("/api/v1/me", {
			method: "PATCH",
			cookie: owner.cookie,
			body: { profile_visibility: "public" },
		});
		expect((await visible(owner.user.username, "SHOWN-BOOK")).readingsJson).toEqual({
			status: 200,
			hasTitle: true,
		});
	});

	it("[SEC-19] 記録を非公開にした直後・削除した直後のリクエストから、その記録が出なくなり、件数も減る", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const [a, b] = [
			await createCatalogBook({ title: "BOOK-A" }),
			await createCatalogBook({ title: "BOOK-B" }),
		];
		const post = async (bookId: string) =>
			(
				(await (
					await call("/api/v1/me/readings", {
						method: "POST",
						cookie: owner.cookie,
						body: { book_id: bookId, status: "finished", finished_on: "2020-01-01" },
					})
				).json()) as { id: string }
			).id;
		const idA = await post(a.id);
		const idB = await post(b.id);
		const profile = async () =>
			(
				(await (await call(ROUTES.profileJson(owner.user.username))).json()) as {
					counts: { finished: number };
				}
			).counts.finished;
		const shows = async (title: string) => {
			const json = (await (await call(ROUTES.readingsJson(owner.user.username))).text()).includes(
				title,
			);
			const embed = (await (await call(ROUTES.embedShelf(owner.user.username))).text()).includes(
				title,
			);
			expect(json).toBe(embed);
			return json;
		};
		expect([await shows("BOOK-A"), await shows("BOOK-B"), await profile()]).toEqual([
			true,
			true,
			2,
		]);

		await call(`/api/v1/me/readings/${idA}`, {
			method: "PATCH",
			cookie: owner.cookie,
			body: { visibility: "private" },
		});
		expect([await shows("BOOK-A"), await shows("BOOK-B"), await profile()]).toEqual([
			false,
			true,
			1,
		]);

		await call(`/api/v1/me/readings/${idB}`, { method: "DELETE", cookie: owner.cookie });
		expect([await shows("BOOK-A"), await shows("BOOK-B"), await profile()]).toEqual([
			false,
			false,
			0,
		]);
		const ogp = await (await call(ROUTES.ogp(owner.user.username), { env: assets() })).text();
		expect(ogp).toContain('content="読了 0 冊、読書中 0 冊"');
	});

	it("[SEC-19] 公開系の応答は Cache-Control: public, max-age=60 だけで、サーバー側にキャッシュが無い", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		for (const route of ROUTE_NAMES) {
			const response = await call(ROUTES[route](owner.user.username), { env: assets() });
			expect(response.headers.get("Cache-Control"), route).toBe("public, max-age=60");
			expect(response.headers.get("X-Robots-Tag"), route).toBe("noindex");
			expect(response.headers.get("CF-Cache-Status"), route).toBeNull();
		}
		// 404 はブラウザにもキャッシュさせない
		for (const route of ROUTE_NAMES) {
			const response = await call(ROUTES[route]("test_nobody"), { env: assets() });
			expect(response.headers.get("Cache-Control"), route).not.toContain("max-age=60");
		}
	});
});

describe("公開系の一覧", () => {
	it("ページネーションで重複も欠落もなく辿れる。不正なカーソルは 400", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const book = await createCatalogBook();
		for (const day of ["2020-01-05", "2020-01-05", "2020-01-04", "2020-01-03", "2020-01-03"]) {
			await createReading(owner.user.id, book.id, {
				status: "finished",
				startedOn: null,
				finishedOn: day,
			});
		}
		await createReading(owner.user.id, book.id, {
			status: "finished",
			startedOn: null,
			finishedOn: "2020-01-04",
			visibility: "private",
		});
		const days: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const query: string = `?limit=2${cursor ? `&cursor=${cursor}` : ""}`;
			const body = (await (
				await call(`${ROUTES.readingsJson(owner.user.username)}${query}`)
			).json()) as { items: Array<{ finished_on: string }>; next_cursor: string | null };
			days.push(...body.items.map((item) => item.finished_on));
			cursor = body.next_cursor;
			pages += 1;
		} while (cursor !== null && pages < 10);
		expect(days).toEqual(["2020-01-05", "2020-01-05", "2020-01-04", "2020-01-03", "2020-01-03"]);
		expect(pages).toBe(3);

		const invalid = await call(`${ROUTES.readingsJson(owner.user.username)}?cursor=!!!`);
		expect(invalid.status).toBe(400);
		expect(await errorCode(invalid)).toBe("invalid_cursor");
		for (const query of ["?limit=0", "?limit=101", "?status=paused"]) {
			expect(
				(await call(`${ROUTES.readingsJson(owner.user.username)}${query}`)).status,
				query,
			).toBe(422);
		}
	});

	it("公開プロフィール1回の表示で D1 が読む行数は、記録の数に比例しない", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const book = await createCatalogBook();
		await bulkInsertReadings(owner.user.id, book.id, 1500, "public");
		await createReading(owner.user.id, book.id, { status: "finished", visibility: "private" });
		const { env } = await import("cloudflare:workers");
		// 公開系が実行するのと同じ形のクエリの rows_read を確かめる
		const list = await env.DB.prepare(
			`SELECT r.id FROM users u
			 JOIN readings r ON r.user_id = u.id
			 JOIN books b ON b.id = r.book_id
			 WHERE u.username = ? AND u.profile_visibility = 'public' AND r.visibility = 'public' AND r.status = ?
			 ORDER BY r.sort_key DESC, r.id DESC LIMIT ?`,
		)
			.bind(owner.user.username, "finished", 21)
			.all();
		expect(list.results).toHaveLength(21);
		expect(list.meta.rows_read).toBeLessThan(100);
		const profile = await env.DB.prepare(
			"SELECT username FROM users WHERE username = ? AND profile_visibility = 'public' LIMIT 1",
		)
			.bind(owner.user.username)
			.all();
		expect(profile.meta.rows_read).toBeLessThan(5);

		// 実際の応答も 20件で、D1 に書き込まない
		const before = await countRows();
		const body = (await (await call(ROUTES.readingsJson(owner.user.username))).json()) as {
			items: unknown[];
			next_cursor: string | null;
		};
		expect(body.items).toHaveLength(20);
		expect(body.next_cursor).not.toBeNull();
		expect(await countRows()).toEqual(before);
		expect((await db().select().from(books)).length).toBe(1);
	});
});

describe("公開系のレート制限と readyz", () => {
	it("[SEC-17] 公開 JSON・埋め込み・/users/* は IP あたり 120回/分を超えると 429 と Retry-After", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const ip = nextIp();
		const paths = [
			ROUTES.profileJson(owner.user.username),
			ROUTES.readingsJson(owner.user.username),
			ROUTES.embedShelf(owner.user.username),
			ROUTES.ogp(owner.user.username),
			ROUTES.profileJson("test_nobody"),
		];
		const { limited, allowed } = await untilRateLimited(120, (index) =>
			call(paths[index % paths.length] ?? "", {
				ip,
				headers: { "X-Forwarded-For": `198.51.100.${index % 250}` },
				env: assets(),
			}),
		);
		expect(allowed).toBeGreaterThanOrEqual(1);
		expect(limited.headers.get("Retry-After")).toBe("60");
		expect(await errorCode(limited)).toBe("rate_limited");
		// 制限中は、どの公開系の経路も 429
		for (const path of paths) {
			const again = await untilRateLimited(120, () => call(path, { ip, env: assets() }));
			expect(again.limited.status).toBe(429);
		}
		expect((await call(paths[0] ?? "", { ip: nextIp() })).status).toBe(200);
	});

	it("GET /readyz は D1 に SELECT 1 を実行して 200、D1 に届かなければ 503", async () => {
		const ok = await call("/readyz");
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({ status: "ok" });
		const broken = await call("/readyz", {
			env: {
				DB: {
					prepare: () => {
						throw new Error("D1 is down");
					},
				} as unknown as D1Database,
			},
		});
		expect(broken.status).toBe(503);
		expect(await broken.json()).toEqual({ status: "unavailable" });
	});
});
