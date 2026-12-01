import { COOKIE_NAMES, decodeCursor, decodePublicCursor } from "@libx/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { passkeys, sessions } from "../src/db/schema";
import { rateLimitKeyForIp } from "../src/lib/client";
import { updatePasskeyUsageStatement } from "../src/repo/passkeys";
import { classifyRejection } from "../src/services/webauthn";
import {
	addPasskey,
	flowCookie,
	loginOptions,
	register,
	registerOptions,
} from "./helpers/auth-flow";
import { SoftAuthenticator } from "./helpers/authenticator";
import { clearDatabase, countRows, db } from "./helpers/db";
import {
	createCatalogBook,
	createLoggedInUser,
	createManualBook,
	createReading,
} from "./helpers/fixtures";
import { call, errorCode, indexAssets, setCookies, untilRateLimited } from "./helpers/worker";

// 実装レビュー（docs/review/impl-review-api.md）の指摘ごとの再発防止テスト。
// レビューが再現に使った入力を、そのまま使っている。

beforeEach(clearDatabase);

const ageAuthentication = () =>
	db()
		.update(sessions)
		.set({ authenticatedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() });

describe("I-01 / I-05: 表示名の禁止語と、見えない文字", () => {
	it.each([
		["ZWJ を挟んだ禁止語", "lib\u200Dx 運\u200D営"],
		["U+034F を挟んだ禁止語", "l͏ibx 公͏式"],
		["異体字セレクタを挟んだ禁止語", "a︎dmin"],
		["HANGUL FILLER だけ（空に見える名前）", "ㅤ"],
		["点字の空白だけ（空に見える名前）", "⠀"],
		["結合文字を400個重ねた文字", `a${"́".repeat(400)}`],
		["私用領域", ""],
		["非文字", "￾"],
	])("[SEC-20] %s は PATCH /me で 422 になり、表示名は変わらない", async (_label, displayName) => {
		const { user, cookie } = await createLoggedInUser();
		const response = await call("/api/v1/me", {
			method: "PATCH",
			cookie,
			body: { display_name: displayName },
		});
		expect(response.status).toBe(422);
		expect((await db().query.users.findFirst())?.displayName).toBe(user.displayName);
	});

	it("[SEC-20] 同じ入力は、登録（register/options）・ラベル・手入力の題名でも拒否される", async () => {
		const { cookie } = await createLoggedInUser();
		for (const value of ["lib\u200Dx", "ㅤ", `a${"́".repeat(400)}`]) {
			const started = await registerOptions({ display_name: value });
			expect(started.response.status, JSON.stringify(value)).toBe(422);
			expect(started.flow).toBeUndefined();
		}
		for (const value of ["ㅤ", "a͏b", `a${"́".repeat(5)}`]) {
			const book = await call("/api/v1/books", { method: "POST", cookie, body: { title: value } });
			expect(book.status, JSON.stringify(value)).toBe(422);
		}
	});
});

describe("I-02: IP 単位の制限のキー（IPv6 は /64）", () => {
	it("IPv6 は先頭 64 ビットに丸め、IPv4 と IPv4 射影アドレスは IPv4 のまま", () => {
		expect(rateLimitKeyForIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
		expect(rateLimitKeyForIp("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
		expect(rateLimitKeyForIp("2001:DB8:1:2:FFFF:FFFF:FFFF:FFFF")).toBe("2001:db8:1:2::/64");
		expect(rateLimitKeyForIp("2001:db8::1")).toBe("2001:db8:0:0::/64");
		expect(rateLimitKeyForIp("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
		expect(rateLimitKeyForIp("::1")).toBe("0:0:0:0::/64");
		expect(rateLimitKeyForIp("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
		expect(rateLimitKeyForIp("203.0.113.7")).toBe("203.0.113.7");
		expect(rateLimitKeyForIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
		expect(rateLimitKeyForIp("::ffff:cb00:7107")).toBe("203.0.113.7");
		// 形が不正なものは、そのままの文字列をキーにする（制限が外れることは無い）
		expect(rateLimitKeyForIp("unknown")).toBe("unknown");
		expect(rateLimitKeyForIp("1:2:3")).toBe("1:2:3");
		expect(rateLimitKeyForIp("1::2::3")).toBe("1::2::3");
	});

	it("[SEC-17] 同じ /64 の中でアドレスを替えても、レート制限を回避できない", async () => {
		// 重複チェック（上限 30回/分）に、同じ /64 の別アドレスから1回ずつ送る
		const { limited, allowed } = await untilRateLimited(30, (index) =>
			call("/api/v1/auth/username-available?username=test_free", {
				ip: `2001:db8:64:1:0:0:1:${(index + 1).toString(16)}`,
			}),
		);
		expect(limited.status).toBe(429);
		expect(allowed).toBeLessThanOrEqual(60);
		// 別の /64 は制限されない
		const other = await call("/api/v1/auth/username-available?username=test_free", {
			ip: "2001:db8:64:2::1",
		});
		expect(other.status).toBe(200);
	});

	it("[SEC-17] 登録数のカウンタ（5件/日）も /64 単位で数える", async () => {
		await register({}, { ip: "2001:db8:65:1::a" });
		await register({}, { ip: "2001:db8:65:1:ffff:ffff:ffff:ffff" });
		const counters = await db().query.usageCounters.findMany();
		expect(counters).toHaveLength(1);
		expect(counters[0]?.count).toBe(2);
		await register({}, { ip: "2001:db8:65:2::a" });
		expect(await db().query.usageCounters.findMany()).toHaveLength(2);
	});
});

describe("I-04: パスキーの追加は、通常セッションでは再認証が必要", () => {
	it("[SEC-05] 認証から10分を過ぎた通常セッションでは、passkeys/options と verify が 403 reauth_required", async () => {
		const account = await register();
		// 10分以内は追加できる
		expect((await addPasskey(account.cookie)).response.status).toBe(201);

		await ageAuthentication();
		const before = await countRows();
		const options = await call("/api/v1/me/passkeys/options", {
			method: "POST",
			body: {},
			cookie: account.cookie,
		});
		expect(options.status).toBe(403);
		expect(await errorCode(options)).toBe("reauth_required");
		expect(setCookies(options)[COOKIE_NAMES.flow]).toBeUndefined();

		const authenticator = await SoftAuthenticator.create();
		const verify = await call("/api/v1/me/passkeys/verify", {
			method: "POST",
			cookie: account.cookie,
			body: {
				label: "第三者の鍵",
				response: await authenticator.register({ challenge: "eA", user: { id: "eA" } }),
			},
		});
		expect(verify.status).toBe(403);
		expect(await errorCode(verify)).toBe("reauth_required");
		expect(await countRows()).toEqual(before);
	});

	it("[SEC-05] options の後で10分を過ぎた場合も、verify は 403（開始時だけの検査にしない）", async () => {
		const account = await register();
		const started = await call("/api/v1/me/passkeys/options", {
			method: "POST",
			body: {},
			cookie: account.cookie,
		});
		expect(started.status).toBe(200);
		const flow = setCookies(started)[COOKIE_NAMES.flow]?.value;
		const options = (await started.json()) as { challenge: string; user: { id: string } };
		await ageAuthentication();
		const authenticator = await SoftAuthenticator.create();
		const verify = await call("/api/v1/me/passkeys/verify", {
			method: "POST",
			cookie: `${account.cookie}; ${flowCookie(flow)}`,
			body: { label: "x", response: await authenticator.register(options) },
		});
		expect(verify.status).toBe(403);
		expect((await countRows()).passkeys).toBe(1);
	});

	it("[SEC-06] 復旧セッションからのパスキー追加は、再認証なしで通る（復旧の経路）", async () => {
		const account = await register();
		const recovered = await call("/api/v1/auth/recovery", {
			method: "POST",
			body: { recovery_code: account.recoveryCodes[0] },
		});
		const token = setCookies(recovered)[COOKIE_NAMES.session]?.value ?? "";
		// 復旧セッションの authenticated_at を古くしても、追加できる（15分の期限で守られている）
		await db()
			.update(sessions)
			.set({ authenticatedAt: new Date(Date.now() - 14 * 60 * 1000).toISOString() })
			.where(eq(sessions.scope, "recovery"));
		const added = await addPasskey(`${COOKIE_NAMES.session}=${token}`);
		expect(added.response.status).toBe(201);
		expect(added.newSessionToken).toBeDefined();
	});
});

describe("I-06: verify が手前で弾かれても、フロー Cookie を消す", () => {
	it("[SEC-16] 入力の検証で弾かれた verify（422）の応答にも、フロー Cookie の削除が含まれる", async () => {
		const account = await register();
		const started = await loginOptions();
		const cases: Array<[string, string | undefined]> = [
			["/api/v1/auth/passkey/login/verify", undefined],
			["/api/v1/auth/passkey/register/verify", undefined],
			["/api/v1/auth/reauth/verify", account.cookie],
			["/api/v1/me/passkeys/verify", account.cookie],
		];
		for (const [path, session] of cases) {
			const response = await call(path, {
				method: "POST",
				cookie: [session, flowCookie(started.flow)].filter(Boolean).join("; "),
				body: { response: "not an object" },
			});
			expect(response.status, path).toBe(422);
			const cleared = setCookies(response)[COOKIE_NAMES.flow];
			expect(cleared?.value, path).toBe("");
			expect(cleared?.attributes, path).toMatch(/Max-Age=0/);
		}
	});

	it("[SEC-16] セッションの検査（401）やレート制限（429）で弾かれた verify でも消す", async () => {
		const started = await loginOptions();
		for (const path of ["/api/v1/auth/reauth/verify", "/api/v1/me/passkeys/verify"]) {
			const response = await call(path, {
				method: "POST",
				cookie: flowCookie(started.flow),
				body: {},
			});
			expect(response.status, path).toBe(401);
			expect(setCookies(response)[COOKIE_NAMES.flow]?.value, path).toBe("");
		}
		const { limited } = await untilRateLimited(20, () =>
			call("/api/v1/auth/passkey/login/verify", {
				method: "POST",
				ip: "2001:db8:66:1::1",
				cookie: flowCookie(started.flow),
				body: {},
			}),
		);
		expect(limited.status).toBe(429);
		expect(setCookies(limited)[COOKIE_NAMES.flow]?.value).toBe("");
	});
});

describe("I-07: 長い表示名", () => {
	it("50書記素以内でも生の長さが 400 を超える表示名は、options の時点で 422（認証器にパスキーを作らせない）", async () => {
		const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"; // 11 単位
		const rejected = await registerOptions({ display_name: family.repeat(50) });
		expect(rejected.response.status).toBe(422);
		expect(rejected.flow).toBeUndefined();

		// 上限いっぱい（36個 = 396 単位）なら、登録が最後まで通る
		const account = await register({ display_name: family.repeat(36) });
		expect((await db().query.users.findFirst())?.displayName).toBe(family.repeat(36));
		expect((await call("/api/v1/me", { cookie: account.cookie })).status).toBe(200);
	});
});

describe("I-08: 登録での credential ID の衝突", () => {
	it("同じ認証器で2回登録しようとすると 401（500 にならない）で、何も残らない", async () => {
		const authenticator = await SoftAuthenticator.create();
		const first = await registerOptions();
		const ok = await call("/api/v1/auth/passkey/register/verify", {
			method: "POST",
			cookie: flowCookie(first.flow),
			body: { response: await authenticator.register(first.options) },
		});
		expect(ok.status).toBe(201);
		const before = await countRows();

		const second = await registerOptions();
		const response = await call("/api/v1/auth/passkey/register/verify", {
			method: "POST",
			cookie: flowCookie(second.flow),
			body: { response: await authenticator.register(second.options) },
		});
		expect(response.status).toBe(401);
		expect(await errorCode(response)).toBe("authentication_failed");
		expect(await countRows()).toEqual(before);
	});
});

describe("I-09: 公開 API のカーソル", () => {
	it("[SEC-02] next_cursor を復号しても、内部の記録 ID（作成時刻入りの UUIDv7）が出ない", async () => {
		const owner = await createLoggedInUser({ profileVisibility: "public" });
		const book = await createCatalogBook();
		const created = [];
		for (const day of ["2020-01-03", "2020-01-03", "2020-01-03", "2020-01-02", "2020-01-01"]) {
			created.push(
				await createReading(owner.user.id, book.id, {
					status: "finished",
					startedOn: null,
					finishedOn: day,
				}),
			);
		}
		const path = `/api/v1/public/users/${owner.user.username}/readings`;
		const seen: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const query: string = `?limit=2${cursor ? `&cursor=${cursor}` : ""}`;
			const body = (await (await call(`${path}${query}`)).json()) as {
				items: Array<{ finished_on: string }>;
				next_cursor: string | null;
			};
			seen.push(...body.items.map((item) => item.finished_on));
			cursor = body.next_cursor;
			if (cursor !== null) {
				const text = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
				// 日付と件数だけ
				expect(text).toMatch(/^\["[0-9]{4}-[0-9]{2}-[0-9]{2}",[0-9]+\]$/);
				for (const row of created) expect(text).not.toContain(row.id);
				expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
				expect(decodePublicCursor(cursor)).not.toBeNull();
				// 本人用のカーソル（ID 入り）としては解釈できない
				expect(decodeCursor(cursor)).toBeNull();
			}
			pages += 1;
		} while (cursor !== null && pages < 10);
		// 同じ日付の記録が複数ページにまたがっても、重複も欠落もない
		expect(seen).toEqual(["2020-01-03", "2020-01-03", "2020-01-03", "2020-01-02", "2020-01-01"]);
		expect(pages).toBe(3);

		// 本人用のカーソルの形（ID 入り）を公開 API に渡すと 400
		const forged = btoa(JSON.stringify(["2020-01-03", created[0]?.id])).replace(/=+$/, "");
		expect((await call(`${path}?cursor=${forged}`)).status).toBe(400);
	});
});

describe("I-10: 他サイトからの GET で、利用者の枠を消費させない", () => {
	it.each([["cross-site"], ["same-site"]])(
		"Sec-Fetch-Site: %s の GET は 403 で、日次カウンタも書誌の保存も起きない",
		async (site) => {
			const { cookie } = await createLoggedInUser();
			const before = await countRows();
			for (const path of [
				"/api/v1/books/lookup?isbn=9784101010014",
				"/api/v1/books/search?q=x",
				"/api/v1/me",
			]) {
				const response = await call(path, { cookie, headers: { "Sec-Fetch-Site": site } });
				expect(response.status, path).toBe(403);
				expect(await errorCode(response), path).toBe("origin_mismatch");
			}
			expect(await countRows()).toEqual(before);
		},
	);

	it("同一オリジン・利用者の直接操作（none）・ヘッダなしの GET は通る。公開系は対象外", async () => {
		const { cookie } = await createLoggedInUser({
			profileVisibility: "public",
			username: "test_fetch_site",
		});
		for (const site of ["same-origin", "none", undefined]) {
			const response = await call("/api/v1/me", {
				cookie,
				...(site ? { headers: { "Sec-Fetch-Site": site } } : {}),
			});
			expect(response.status, String(site)).toBe(200);
		}
		// 公開 JSON と埋め込みは、他サイトから読まれる前提
		for (const path of ["/api/v1/public/users/test_fetch_site", "/embed/users/test_fetch_site"]) {
			const response = await call(path, { headers: { "Sec-Fetch-Site": "cross-site" } });
			expect(response.status, path).toBe(200);
		}
	});
});

describe("I-11: 日付の範囲", () => {
	it("遠い未来・過去の日付は 422（本棚の先頭に固定できない）", async () => {
		const { cookie } = await createLoggedInUser();
		const book = await createCatalogBook();
		for (const body of [
			{ book_id: book.id, status: "finished", finished_on: "9999-12-31" },
			{ book_id: book.id, status: "finished", finished_on: "0001-01-01" },
			{ book_id: book.id, status: "reading", started_on: "2999-01-01" },
			{ book_id: book.id, status: "finished", started_on: "1899-12-31", finished_on: "2020-01-01" },
		]) {
			const response = await call("/api/v1/me/readings", { method: "POST", cookie, body });
			expect(response.status, JSON.stringify(body)).toBe(422);
		}
		expect((await countRows()).readings).toBe(0);
		const today = new Date().toISOString().slice(0, 10);
		const ok = await call("/api/v1/me/readings", {
			method: "POST",
			cookie,
			body: { book_id: book.id, status: "finished", started_on: "1900-01-01", finished_on: today },
		});
		expect(ok.status).toBe(201);
	});
});

describe("I-12: WebAuthn の検証失敗のログ", () => {
	it("例外メッセージ（期待したチャレンジ、相手が送ったオリジン）を出さず、固定の分類だけにする", () => {
		const cases: Array<[string, string]> = [
			[
				'Unexpected authentication response challenge "ATTACKER", expected "SECRET-CHALLENGE"',
				"challenge_mismatch",
			],
			[
				'Unexpected authentication response origin "https://evil.example", expected "https://libx.ngstk.jp"',
				"origin_mismatch",
			],
			["Unexpected RP ID hash", "rp_id_mismatch"],
			["User verification required, but user could not be verified", "user_verification"],
			["Response counter value 1 was lower than expected 5", "counter"],
			["something else entirely", "other"],
		];
		for (const [message, expected] of cases) {
			const reason = classifyRejection(new Error(message));
			expect(reason).toBe(expected);
			expect(reason).not.toContain("SECRET");
			expect(reason).not.toContain("evil");
		}
		expect(classifyRejection("not an error")).toBe("other");
	});
});

describe("I-14: 書き込みルートのレート制限", () => {
	it("PATCH /me などは 20回/分（ユーザー別）を超えると 429", async () => {
		const { cookie } = await createLoggedInUser();
		const { limited, allowed } = await untilRateLimited(20, (index) =>
			call("/api/v1/me", { method: "PATCH", cookie, body: { display_name: `名前${index}` } }),
		);
		expect(allowed).toBeGreaterThanOrEqual(1);
		expect(limited.headers.get("Retry-After")).toBe("60");
		// 同じ枠を、他の書き込みルートも使う
		for (const [method, path, body] of [
			["DELETE", "/api/v1/me/sessions", undefined],
			["POST", "/api/v1/me/passkeys/options", {}],
			["POST", "/api/v1/me/recovery-codes", {}],
		] as const) {
			const again = await untilRateLimited(20, () => call(path, { method, cookie, body }));
			expect(again.limited.status, path).toBe(429);
		}
		// 読み取りと、他のユーザーは制限されない
		expect((await call("/api/v1/me", { cookie })).status).toBe(200);
		const other = await createLoggedInUser();
		expect(
			(
				await call("/api/v1/me", {
					method: "PATCH",
					cookie: other.cookie,
					body: { display_name: "別人" },
				})
			).status,
		).toBe(200);
	});
});

describe("I-15: 署名カウンタ", () => {
	it("後から小さい値で更新しても、カウンタは戻らない", async () => {
		const account = await register();
		const row = await db().query.passkeys.findFirst();
		const id = row?.id ?? "";
		const now = new Date().toISOString();
		await updatePasskeyUsageStatement(db(), id, 7, now);
		await updatePasskeyUsageStatement(db(), id, 3, now);
		expect((await db().select().from(passkeys).where(eq(passkeys.id, id)))[0]?.counter).toBe(7);
		await updatePasskeyUsageStatement(db(), id, 8, now);
		expect((await db().query.passkeys.findFirst())?.counter).toBe(8);
		expect(account.username).toBeDefined();
	});
});

describe("I-16: 末尾スラッシュと大文字違いのパス", () => {
	it("/users/{name}/ と /embed/users/{name}/ は、スラッシュなしへ 308（クエリを保つ。外部へは飛ばない）", async () => {
		const first = await call("/users/test_alice/");
		expect(first.status).toBe(308);
		expect(first.headers.get("Location")).toBe("/users/test_alice");
		const embed = await call("/embed/users/test_alice/?view=reading&limit=5");
		expect(embed.status).toBe(308);
		expect(embed.headers.get("Location")).toBe("/embed/users/test_alice?view=reading&limit=5");
		expect(embed.headers.get("X-Robots-Tag")).toBe("noindex");
	});

	it("大文字違いの公開ページ（/Users/alice、/EMBED/Users/alice）は、正しい表記へ 308。SPA の HTML を返さない", async () => {
		await createLoggedInUser({ profileVisibility: "public", username: "test_case" });
		const cases: Array<[string, string]> = [
			["/Users/test_case", "/users/test_case"],
			["/USERS/test_case", "/users/test_case"],
			["/Embed/users/test_case?view=reading", "/embed/users/test_case?view=reading"],
			["/EMBED/Users/test_case", "/embed/users/test_case"],
		];
		for (const [path, location] of cases) {
			const response = await call(path, { env: { ASSETS: indexAssets() } });
			expect(response.status, path).toBe(308);
			expect(response.headers.get("Location"), path).toBe(location);
			expect(await response.text(), path).not.toContain('<div id="root">');
		}
		// リダイレクト先は公開ページ用のヘッダ（noindex）つきで返る
		const page = await call("/users/test_case", { env: { ASSETS: indexAssets() } });
		expect(page.status).toBe(200);
		expect(page.headers.get("X-Robots-Tag")).toBe("noindex");
		// 外部へは飛ばせない
		const tricky = await call("/Users//evil.example", { env: { ASSETS: indexAssets() } });
		expect(tricky.headers.get("Location") ?? "/users").toMatch(/^\/users/);
	});

	it("大文字違いの API・アセットのパス（/API/v1/me、/Assets/x.js、/OG/...）は JSON の 404", async () => {
		const { cookie } = await createLoggedInUser();
		for (const path of [
			"/API/v1/me",
			"/Api/v1/public/users/test_case",
			"/Assets/x.js",
			"/OG/default.png",
		]) {
			const response = await call(path, { cookie, env: { ASSETS: indexAssets() } });
			expect(response.status, path).toBe(404);
			expect(await errorCode(response), path).toBe("not_found");
		}
	});
});

// ここから下は、最終 E2E レビュー（docs/review/e2e-review.md）の所見ごとの再発防止テスト。

describe("F-15: 1書記素に数えられる長い文字列", () => {
	const ZWJ = String.fromCodePoint(0x200d);
	const MAN = String.fromCodePoint(0x1f468);

	it("[SEC-20] 絵文字を ZWJ で 130 個つないだ表示名は PATCH /me で 422。家族の絵文字は通る", async () => {
		const { cookie } = await createLoggedInUser({ displayName: "もとの名前" });
		const chain = Array.from({ length: 130 }, () => MAN).join(ZWJ);
		expect(chain.length).toBe(389);
		const rejected = await call("/api/v1/me", {
			method: "PATCH",
			cookie,
			body: { display_name: chain, profile_visibility: "public" },
		});
		expect(rejected.status).toBe(422);
		const body = (await rejected.json()) as { error: { fields?: Array<{ code: string }> } };
		expect(body.error.fields?.[0]?.code).toBe("forbidden_character");
		const me = (await (await call("/api/v1/me", { cookie })).json()) as {
			display_name: string;
			profile_visibility: string;
		};
		expect(me.display_name).toBe("もとの名前");
		expect(me.profile_visibility).toBe("private");

		const family = [MAN, String.fromCodePoint(0x1f469), String.fromCodePoint(0x1f467)].join(ZWJ);
		const accepted = await call("/api/v1/me", {
			method: "PATCH",
			cookie,
			body: { display_name: `${family} の本棚` },
		});
		expect(accepted.status).toBe(200);
	});

	it("[SEC-20] Mc を 1,990 個連ねた題名の手入力本は 422 で、保存されない", async () => {
		const { cookie } = await createLoggedInUser();
		const title = `${String.fromCodePoint(0x093e)}${String.fromCodePoint(0x0bbe).repeat(1990)}`;
		const response = await call("/api/v1/books", {
			method: "POST",
			cookie,
			body: { title, authors: [] },
		});
		expect(response.status).toBe(422);
		expect((await countRows()).books).toBe(0);
	});
});

describe("F-17: 公開ページのパスの揺れ", () => {
	const assets = () => ({ env: { ASSETS: indexAssets() } });

	it("/embed/Users/{name} と /users/{name}// は、正しい表記へ 308（noindex つき）", async () => {
		await createLoggedInUser({ profileVisibility: "public", username: "test_f17" });
		const cases: Array<[string, string]> = [
			["/embed/Users/test_f17", "/embed/users/test_f17"],
			["/embed/USERS/test_f17?view=reading&limit=5", "/embed/users/test_f17?view=reading&limit=5"],
			["/users/test_f17//", "/users/test_f17"],
			["/users/test_f17///?x=1", "/users/test_f17?x=1"],
			["/embed/users/test_f17//", "/embed/users/test_f17"],
			["/Users/test_f17/", "/users/test_f17"],
		];
		for (const [path, location] of cases) {
			const response = await call(path, assets());
			expect(response.status, path).toBe(308);
			expect(response.headers.get("Location"), path).toBe(location);
			expect(response.headers.get("X-Robots-Tag"), path).toBe("noindex");
		}
		// 行き先は実在のページ
		expect((await call("/embed/users/test_f17", assets())).status).toBe(200);
	});

	it("/%55sers/{name} は /usersrs/... へ飛ばさない（JSON の 404。SPA の HTML も返さない）", async () => {
		await createLoggedInUser({ profileVisibility: "public", username: "test_f17" });
		for (const path of ["/%55sers/test_f17", "/%55SERS/test_f17", "/%45mbed/users/test_f17"]) {
			const response = await call(path, assets());
			expect(response.status, path).toBe(404);
			expect(response.headers.get("Location"), path).toBeNull();
			expect(await errorCode(response), path).toBe("not_found");
			expect(response.headers.get("X-Robots-Tag"), path).toBe("noindex");
		}
	});

	it("公開ページの形でないパスの揺れは 404（リダイレクトしない）。外部へは飛ばない", async () => {
		for (const path of [
			"/Users",
			"/users/",
			"/users//",
			"/users/a/b",
			"/users/a/b/",
			"/embed/Users",
			"/embed/other/test_f17",
			"/embed/users/a/b",
		]) {
			const response = await call(path, assets());
			expect(response.status, path).toBe(404);
			expect(await errorCode(response), path).toBe("not_found");
		}
		for (const path of ["/Users//evil.example", "/users//evil.example/", "/embed//evil.example"]) {
			const response = await call(path, assets());
			expect(response.headers.get("Location") ?? "/users/", path).toMatch(/^\/(embed\/)?users\//);
		}
		// GET 以外は送らない
		const post = await call("/users/test_f17/", { method: "POST", body: {}, ...assets() });
		expect(post.status).not.toBe(308);
	});

	it("/API/v1/me は JSON の 404 で、API 用の CSP が付く（アプリ用の CSP ではない）", async () => {
		const { cookie } = await createLoggedInUser();
		const response = await call("/API/v1/me", { cookie, ...assets() });
		expect(response.status).toBe(404);
		expect(await errorCode(response)).toBe("not_found");
		const lower = await call("/api/v1/nope", { cookie, ...assets() });
		expect(response.headers.get("Content-Security-Policy")).toBe(
			lower.headers.get("Content-Security-Policy"),
		);
		expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
		expect(response.headers.get("Cache-Control")).toBe(lower.headers.get("Cache-Control"));
	});
});

describe("F-19: 本人用の API も、書影 URL を検証してから返す", () => {
	it("[SEC-02] D1 の cover_url が許可ホスト以外なら、/me/readings の一覧・詳細・更新・ISBN 照会の応答に出さない", async () => {
		const { user, cookie } = await createLoggedInUser();
		const bad = await createCatalogBook({
			isbn13: "9784780802047",
			title: "悪い書影",
			coverUrl: "https://evil.example/x.png",
		});
		const good = await createCatalogBook({
			title: "よい書影",
			coverUrl: "https://cover.openbd.jp/9784000000000.jpg",
		});
		const script = await createManualBook(user.id, {
			title: "スキームの違う書影",
			coverUrl: "javascript:alert(1)",
		});
		const reading = await createReading(user.id, bad.id);
		await createReading(user.id, good.id);
		await createReading(user.id, script.id);

		const list = await call("/api/v1/me/readings", { cookie });
		expect(list.status).toBe(200);
		const listText = await list.text();
		expect(listText).toContain("悪い書影");
		expect(listText).not.toContain("evil.example");
		expect(listText).not.toContain("javascript:");
		expect(listText).toContain("https://cover.openbd.jp/9784000000000.jpg");

		const detail = await call(`/api/v1/me/readings/${reading.id}`, { cookie });
		expect(detail.status).toBe(200);
		const detailBody = (await detail.json()) as { book: { title: string; cover_url?: string } };
		expect(detailBody.book.title).toBe("悪い書影");
		expect(detailBody.book).not.toHaveProperty("cover_url");

		const patched = await call(`/api/v1/me/readings/${reading.id}`, {
			method: "PATCH",
			cookie,
			body: { visibility: "private" },
		});
		expect(patched.status).toBe(200);
		expect(await patched.text()).not.toContain("evil.example");

		// ISBN の照会（D1 に30日以内の行があれば、それを返す経路）
		const lookup = await call("/api/v1/books/lookup?isbn=9784780802047", { cookie });
		expect(lookup.status).toBe(200);
		expect(await lookup.text()).not.toContain("evil.example");
	});
});
