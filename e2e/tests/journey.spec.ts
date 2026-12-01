import type { BrowserContext, Page } from "@playwright/test";
import { countRows, expireRecentAuthentication, overwriteDisplayTexts } from "./db";
import { expect, expectNoProblems, test } from "./fixtures";
import {
	addVirtualAuthenticator,
	expectAccessible,
	finishOnboarding,
	logIn,
	signUp,
	uniqueUsername,
	waitForTurnstile,
} from "./support";

/**
 * 登録からアカウント削除までの一連の流れ（quality.md 3.5 のシナリオ 1〜9、11 の CSP）。
 * パスキーは CDP の仮想認証器、外部サービス（Turnstile の siteverify、NDL、openBD）はサーバー側のスタブ。
 * Turnstile のウィジェットそのものは、公式のテスト用サイトキーで本物を動かす。
 *
 * 1つのアカウントを使い回すので、直列に実行する（登録は IP あたり 5件/日 の上限がある）。
 */

/** サーバー側のスタブ（apps/api/src/external/stubs）が返す本。 */
const STUB = {
	query: "猫",
	/** どの検索語でも1ページ目に出る、ISBN のある本 */
	withIsbn: { title: "吾輩は猫である" },
	/** 「{検索語} の古い本」。ISBN が無い */
	withoutIsbn: { title: "猫 の古い本" },
	/** ISBN で取得できる、書影 URL つき・題名に記号を含む本 */
	withCover: { isbn13: "9784062764131", title: 'スタブの本 <b>記号</b> & "引用"' },
};

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 検索結果の「この本を選ぶ（題名）」ボタンの名前。 */
function pickButton(title: string): RegExp {
	return new RegExp(`この本を選ぶ\\s*（${escapeRegExp(title)}）`);
}

const DISPLAY_NAME = 'E2E <b>読者</b> "A"';

test.describe
	.serial("登録からアカウント削除まで", () => {
		const username = uniqueUsername();
		let context: BrowserContext;
		let page: Page;
		let recoveryCodes: string[] = [];
		// 復旧コードでログインする、別の端末
		let otherContext: BrowserContext;
		let otherPage: Page;

		test.beforeAll(async ({ browser }) => {
			context = await browser.newContext();
			page = await context.newPage();
			await addVirtualAuthenticator(page);

			otherContext = await browser.newContext();
			otherPage = await otherContext.newPage();
			await addVirtualAuthenticator(otherPage);
		});

		test.afterAll(async () => {
			await context?.close();
			await otherContext?.close();
		});

		const publicPaths = () => ({
			page: `/users/${username}`,
			profile: `/api/v1/public/users/${username}`,
			readings: `/api/v1/public/users/${username}/readings`,
			embed: `/embed/users/${username}`,
		});

		async function shareHref(target: Page): Promise<URL> {
			const href = await target.getByRole("link", { name: /X に投稿/ }).getAttribute("href");
			return new URL(href ?? "");
		}

		/** 設定画面で図書館の公開設定を選び、「保存する」で確定する。 */
		async function setProfileVisibility(target: Page, visibility: "public" | "private") {
			await target.goto("/settings");
			const section = target.getByRole("region", { name: "公開設定" });
			const choice = section.getByRole("radio", {
				name: visibility === "public" ? /公開する/ : /非公開にする/,
			});
			// すでにその設定なら、保存するものが無い（保存ボタンは押せない状態）
			if (!(await choice.isChecked())) {
				await choice.check();
				await section.getByRole("button", { name: "公開設定を保存する" }).click();
			}
			await expect(
				section.getByText(visibility === "public" ? "公開中です。" : "いまは非公開です。"),
			).toBeVisible();
		}

		/** そのページが開いているあいだに呼んだ API（`/api/...`）のパスを集める。 */
		function recordApiCalls(target: Page): string[] {
			const calls: string[] = [];
			target.on("request", (request) => {
				const url = new URL(request.url());
				if (url.pathname.startsWith("/api/")) calls.push(`${request.method()} ${url.pathname}`);
			});
			return calls;
		}

		test("1. パスキーで登録 → 復旧コードの表示 → ログアウト → パスキーでログイン", async () => {
			await page.goto("/login");
			await expect(page.getByRole("heading", { name: "ログイン", exact: true })).toBeVisible();
			await expectAccessible(page, "ログイン");
			await page.goto("/signup");
			await expect(page.getByRole("heading", { name: "図書館をつくる" })).toBeVisible();
			await expectAccessible(page, "登録");

			recoveryCodes = await signUp(page, { username, displayName: DISPLAY_NAME });
			await expectAccessible(page, "復旧コード");

			// 復旧コードを表示しているあいだは、画面を離れる前に確認する（取りやめると、コードは残る）
			const messages: string[] = [];
			page.once("dialog", (dialog) => {
				messages.push(dialog.message());
				void dialog.dismiss();
			});
			await page.getByRole("link", { name: "本棚", exact: true }).click();
			expect(messages).toHaveLength(1);
			expect(messages[0]).toContain("復旧コードは二度と表示されません");
			await expect(
				page.getByRole("heading", { name: "復旧コードを保管してください" }),
			).toBeVisible();
			await expect(
				page.getByRole("list", { name: "復旧コード" }).getByRole("listitem"),
			).toHaveCount(8);
			// コードは URL・履歴の state・Web Storage に出ていない
			const leaked = await page.evaluate((code) => {
				const stores = [
					location.href,
					JSON.stringify(history.state),
					JSON.stringify({ ...localStorage }),
					JSON.stringify({ ...sessionStorage }),
				];
				return stores.some((value) => value.includes(code));
			}, recoveryCodes[0] ?? "missing");
			expect(leaked).toBe(false);
			// 復旧コードの保管の注意を強調している
			const body = page.locator("main");
			await expect(body).toContainText("パスワードと同等以上に厳重に保管してください");
			await expect(body).toContainText("復旧コードを盗まれると、アカウントを奪われます");
			await expect(body).toContainText(
				"パスキーと復旧コードを両方失うと、アカウントは復旧できません",
			);
			// 保管を確かめるまで先へ進めない
			await expect(page.getByRole("button", { name: "次へ進む" })).toBeDisabled();
			await finishOnboarding(page);
			await expect(page.getByRole("heading", { name: `${DISPLAY_NAME} の図書館` })).toBeVisible();

			await page.getByRole("button", { name: "ログアウト" }).click();
			await expect(page.getByRole("link", { name: "図書館をつくる" })).toBeVisible();
			await page.goto("/settings");
			await expect(page.getByRole("heading", { name: "ログイン", exact: true })).toBeVisible();

			// 戻り先（検証済みのパス）つきでログインする
			await page.getByRole("button", { name: "パスキーでログイン" }).click();
			await expect(page.getByRole("heading", { name: "設定", exact: true })).toBeVisible();
		});

		test("2. 本を検索 → 読み始める → 読了にする → 本棚に並ぶ", async () => {
			await page.goto("/add");
			await page.getByLabel("題名または著者").fill(STUB.query);
			await page.getByRole("button", { name: "探す", exact: true }).click();
			await expect(page.getByRole("region", { name: "検索結果" })).toBeVisible();
			await expectAccessible(page, "本を追加（検索結果）");
			await page.getByRole("button", { name: pickButton(STUB.withIsbn.title) }).click();
			await expectAccessible(page, "本を追加（記録のフォーム）");
			await page.getByRole("button", { name: "読み始めた本として登録する" }).click();

			await expect(page.getByText("読み始めた本として登録しました。")).toBeVisible();
			await expect(
				page.getByRole("heading", { level: 1, name: STUB.withIsbn.title }),
			).toBeVisible();
			await expectAccessible(page, "記録の詳細");

			// 6. 共有ボタン: 記録は公開・図書館は非公開 → URL なし
			const started = await shareHref(page);
			expect(started.origin + started.pathname).toBe("https://x.com/intent/tweet");
			expect(started.searchParams.get("text")).toBe(
				`『${STUB.withIsbn.title}』を読み始めました #libx`,
			);
			expect(started.searchParams.has("url")).toBe(false);
			await expect(page.getByRole("link", { name: /X に投稿/ })).toHaveAttribute(
				"rel",
				"noopener noreferrer",
			);

			// 読書中の一覧に出る
			await page.goto("/");
			await page
				.getByRole("region", { name: "いま読んでいる本" })
				.getByRole("link", { name: new RegExp(STUB.withIsbn.title) })
				.click();

			await page.getByRole("button", { name: "読了にする" }).click();
			await expect(page.getByText(/読み終えた本として登録しました/)).toBeVisible();
			const finished = await shareHref(page);
			expect(finished.searchParams.get("text")).toBe(
				`『${STUB.withIsbn.title}』を読み終わりました #libx`,
			);

			await page.goto("/");
			const year = new Date().getFullYear();
			await expect(
				page
					.getByRole("list", { name: `${year}年に読み終えた本` })
					.getByRole("link", { name: new RegExp(STUB.withIsbn.title) }),
			).toBeVisible();
		});

		test("3. ISBN の無い検索結果を、開始日なしの読了として登録できる", async () => {
			await page.goto("/add");
			await page.getByLabel("題名または著者").fill(STUB.query);
			await page.getByRole("button", { name: "探す", exact: true }).click();
			await page.getByRole("button", { name: pickButton(STUB.withoutIsbn.title) }).click();
			await page.getByLabel(/読み終えた本として登録する/).check();
			await expect(page.getByLabel("読み始めた日（任意）")).toHaveValue("");
			await page.getByRole("button", { name: "読み終えた本として登録する" }).click();

			await expect(page.getByText(/読み終えた本として登録しました/)).toBeVisible();
			await expect(page.getByText("手入力の本")).toBeVisible();
			await expect(page.getByText("読み始めた日", { exact: true })).toHaveCount(0);

			// 書影の無い本は、背表紙のデザインで棚に並ぶ
			await page.goto("/");
			const book = page.getByRole("link", { name: new RegExp(STUB.withoutIsbn.title) });
			await expect(book).toBeVisible();
			await expect(book.locator(".book--spine")).toBeVisible();

			// ISBN を入力して登録する（書影 URL つき、題名に記号を含む本）。読書中にしておく
			await page.goto("/add");
			await page.getByRole("button", { name: "ISBN で探す" }).click();
			await page.getByLabel("ISBN").fill(STUB.withCover.isbn13);
			await page.getByRole("button", { name: "探す", exact: true }).click();
			await page.getByRole("button", { name: "読み始めた本として登録する" }).click();
			// 題名の HTML は文字として表示される
			await expect(
				page.getByRole("heading", { level: 1, name: STUB.withCover.title }),
			).toBeVisible();
			expect(await page.locator("main h1 b").count()).toBe(0);
			// 書影が表示されている（img-src の CSP に止められていない）
			const cover = page.locator(".reading-head__figure img");
			await expect(cover).toHaveAttribute(
				"src",
				`https://cover.openbd.jp/${STUB.withCover.isbn13}.jpg`,
			);
			await expect(cover).toHaveAttribute("referrerpolicy", "no-referrer");
			await expect
				.poll(() => cover.evaluate((image: HTMLImageElement) => image.naturalWidth))
				.toBeGreaterThan(0);

			await page.goto("/");
			await expect(
				page.getByRole("list", { name: /年に読み終えた本$/ }).getByRole("listitem"),
			).toHaveCount(2);
			await expect(
				page.getByRole("region", { name: "いま読んでいる本" }).getByRole("listitem"),
			).toHaveCount(1);
			await expectAccessible(page, "本棚");
		});

		test("細工した URL（/users/..%2F..%2Fme など）を開いても、本人用の API は呼ばれず、白い画面にもならない", async () => {
			// ログイン中の本人が、攻撃者に渡された URL を開く（実装レビュー W-01: クライアント側のパストラバーサル）
			const cases: Array<[path: string, heading: string | RegExp]> = [
				["/users/..%2F..%2Fme", "この図書館は表示できません"],
				["/users/%2e%2e%2F%2e%2e%2Fme", "この図書館は表示できません"],
				["/users/..%2F..%2Fme%2Freadings", "この図書館は表示できません"],
				["/readings/..%2F..%2Fme", "記録"],
				["/readings/%2e%2e%2F%2e%2e%2Fme", "記録"],
			];
			for (const [path, heading] of cases) {
				const target = await context.newPage();
				const calls = recordApiCalls(target);
				await target.goto(path);
				await expect(target.getByRole("heading", { level: 1, name: heading }), path).toBeVisible();
				await expect(target.locator("main")).toContainText(
					path.startsWith("/users/")
						? "図書館が非公開になっているか、存在しません。"
						: "この記録は見つかりませんでした",
				);
				// 呼んだのは、ログイン状態の確認（GET /api/v1/me を1回）だけ。
				// 記録の一覧（/api/v1/me/readings）や公開 API は呼んでいない
				expect(calls, path).toEqual(["GET /api/v1/me"]);
				// 本人の表示名や件数が「公開ページ」の見た目で出ていない
				await expect(target.locator("main")).not.toContainText("読了");
				await target.close();
			}

			// ログイン直後の戻り先に指定されても同じ（遷移先の検証で弾かれて、本棚に移る）
			await page.goto("/login?next=%2Fusers%2F..%252F..%252Fme");
			await expect(page.getByRole("heading", { name: `${DISPLAY_NAME} の図書館` })).toBeVisible();
			expect(new URL(page.url()).pathname).toBe("/");
		});

		test("4. 公開にすると、未ログインの別コンテキストから公開ページ・公開 JSON・埋め込みが見える", async ({
			browser,
			request,
		}) => {
			const paths = publicPaths();
			// 公開する前は、どの経路も 404
			for (const path of Object.values(paths)) {
				expect((await request.get(path)).status(), path).toBe(404);
			}

			// キーボードで選択肢を移しただけ（矢印キー）では公開されない（実装レビュー W-03）
			await page.goto("/settings");
			const visibility = page.getByRole("region", { name: "公開設定" });
			const privateChoice = visibility.getByRole("radio", { name: /非公開にする/ });
			const publicChoice = visibility.getByRole("radio", { name: /公開する/ });
			await expect(privateChoice).toBeChecked();
			await privateChoice.focus();
			await page.keyboard.press("ArrowDown");
			await expect(publicChoice).toBeChecked();
			await expect(publicChoice).toBeFocused();
			// 何が公開されるかを、保存の前に示している
			await expect(visibility).toContainText("保存すると、次の内容が誰にでも見えるようになります");
			await expect(visibility.getByText("いまは非公開です。")).toBeVisible();
			expect((await request.get(paths.profile)).status()).toBe(404);
			// 選び直せば、保存せずに取りやめられる
			await page.keyboard.press("ArrowUp");
			await expect(privateChoice).toBeChecked();
			await expect(visibility.getByRole("button", { name: "公開設定を保存する" })).toBeDisabled();
			expect((await request.get(paths.profile)).status()).toBe(404);

			await setProfileVisibility(page, "public");
			// 保存の後も、フォーカスはページから失われていない
			expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");

			const profile = await request.get(paths.profile);
			expect(profile.status()).toBe(200);
			expect(await profile.json()).toEqual({
				username,
				display_name: DISPLAY_NAME,
				counts: { reading: 1, finished: 2 },
			});
			const readings = await request.get(`${paths.readings}?status=finished`);
			expect(readings.status()).toBe(200);
			const titles = (
				(await readings.json()) as { items: Array<{ book: { title: string } }> }
			).items
				.map((item) => item.book.title)
				.sort();
			expect(titles).toEqual([STUB.withIsbn.title, STUB.withoutIsbn.title].sort());

			const embed = await request.get(paths.embed);
			expect(embed.status()).toBe(200);
			expect(await embed.text()).toContain(STUB.withIsbn.title);
			// 題名の記号は、埋め込み HTML でエスケープされる
			const readingEmbed = await (await request.get(`${paths.embed}?view=reading`)).text();
			expect(readingEmbed).toContain("スタブの本 &lt;b&gt;記号&lt;/b&gt;");
			expect(readingEmbed).not.toContain("<b>記号</b>");

			// 未ログインの別コンテキストで公開ページを開く
			const anonymous = await browser.newContext();
			const visitor = await anonymous.newPage();
			const response = await visitor.goto(paths.page);
			expect(response?.status()).toBe(200);
			// 表示名の HTML は文字として表示される
			await expect(
				visitor.getByRole("heading", { name: `${DISPLAY_NAME} の図書館` }),
			).toBeVisible();
			expect(await visitor.locator("main b").count()).toBe(0);
			const shelf = visitor.getByRole("list", { name: "読み終えた本" });
			await expect(shelf.getByRole("listitem")).toHaveCount(2);
			await shelf.getByRole("button", { name: new RegExp(STUB.withoutIsbn.title) }).click();
			await expect(visitor.getByRole("dialog")).toContainText(STUB.withoutIsbn.title);
			await expectAccessible(visitor, "公開ページ（本の情報）");
			await visitor.getByRole("button", { name: "閉じる" }).click();
			await expect(
				visitor
					.getByRole("list", { name: "いま読んでいる本" })
					.getByRole("button", { name: new RegExp(escapeRegExp(STUB.withCover.title)) }),
			).toBeVisible();
			await expectAccessible(visitor, "公開ページ");
			await anonymous.close();

			// 本人が開いても、第三者と同じ表示（公開 API だけを使う）
			await page.goto(paths.page);
			await expect(page.getByRole("heading", { name: `${DISPLAY_NAME} の図書館` })).toBeVisible();
			await expect(
				page.getByRole("list", { name: "読み終えた本" }).getByRole("listitem"),
			).toHaveCount(2);
		});

		test("6. 共有ボタン: 公開の記録は URL つき、非公開の記録にはボタンが無い", async () => {
			await page.goto("/settings");
			await expect(page.getByRole("list", { name: "登録済みのパスキー" })).toBeVisible();
			await expect(
				page.getByRole("region", { name: "ログイン中の端末" }).getByRole("listitem"),
			).toHaveCount(1);
			await expectAccessible(page, "設定");

			await page.goto("/");
			await page.getByRole("link", { name: new RegExp(STUB.withIsbn.title) }).click();
			const shared = await shareHref(page);
			expect(shared.searchParams.get("url")).toBe(`https://libx.ngstk.jp/users/${username}`);
			// 公開設定の説明（設計書の文言）
			await expect(page.getByRole("region", { name: "公開設定" })).toContainText(
				"直前に閲覧していた人の画面には最大60秒残ることがあります",
			);

			// 選んだだけでは保存されない。「保存する」で確定すると、共有ボタンが消える
			const visibility = page.getByRole("region", { name: "公開設定" });
			await visibility.getByRole("radio", { name: /非公開/ }).check();
			await expect(page.getByRole("link", { name: /X に投稿/ })).toHaveCount(1);
			await visibility.getByRole("button", { name: "公開設定を保存する" }).click();
			await expect(visibility.getByText("保存しました")).toBeVisible();
			await expect(page.getByRole("link", { name: /X に投稿/ })).toHaveCount(0);
		});

		test("5. 1冊だけ非公開にする / 図書館を非公開にすると、別コンテキストから見えない", async ({
			browser,
			request,
		}) => {
			const paths = publicPaths();
			// 直前のテストで1冊を非公開にした。直後のリクエストから、その本は公開系に出ない
			const readings = await request.get(`${paths.readings}?status=finished`);
			const titles = (
				(await readings.json()) as { items: Array<{ book: { title: string } }> }
			).items.map((item) => item.book.title);
			expect(titles).toEqual([STUB.withoutIsbn.title]);
			expect(
				((await (await request.get(paths.profile)).json()) as { counts: unknown }).counts,
			).toEqual({
				reading: 1,
				finished: 1,
			});
			expect(await (await request.get(paths.embed)).text()).not.toContain(STUB.withIsbn.title);

			await setProfileVisibility(page, "private");
			for (const path of Object.values(paths)) {
				expect((await request.get(path)).status(), path).toBe(404);
			}
			// OGP は汎用のメタ（表示名を含まない）。存在しないユーザーと同じ HTML になる
			const hidden = await (await request.get(paths.page)).text();
			const missing = await (await request.get("/users/e2e_no_such_user")).text();
			expect(hidden).not.toContain("E2E");
			expect(hidden).toBe(missing);

			// 画面も「表示できません」（それまで開いていなかった、別のブラウザから見る）
			const anonymous = await browser.newContext();
			const visitor = await anonymous.newPage();
			const response = await visitor.goto(paths.page);
			expect(response?.status()).toBe(404);
			await expect(
				visitor.getByRole("heading", { name: "この図書館は表示できません" }),
			).toBeVisible();
			await expectAccessible(visitor, "公開ページ（表示できません）");
			await anonymous.close();
			// 直前にこのページを開いていた本人のブラウザには、最大60秒、前の内容が残りうる
			// （公開系の応答の Cache-Control: public, max-age=60。設定画面と規約に書いてある挙動）
		});

		test("7. 復旧コードでログイン → 15分以内のパスキー追加を求められる → 追加すると通常の画面に入れる", async () => {
			const code = recoveryCodes[0];
			if (!code) throw new Error("復旧コードがありません");
			await otherPage.goto("/recovery");
			await otherPage.getByLabel("復旧コード").fill(code);
			await otherPage.getByRole("button", { name: "ログインする" }).click();

			await expect(
				otherPage.getByRole("heading", { name: "新しいパスキーを追加してください" }),
			).toBeVisible();
			await expect(otherPage.locator("main")).toContainText("15分以内にパスキーを追加してください");
			await expectAccessible(otherPage, "復旧後のパスキー追加");
			// 復旧用のログイン中は、他の画面を開けない
			await otherPage.goto("/settings");
			await expect(
				otherPage.getByRole("heading", { name: "新しいパスキーを追加してください" }),
			).toBeVisible();

			await otherPage.getByLabel("パスキーの名前").fill("復旧で追加した鍵");
			await otherPage.getByRole("button", { name: "この端末にパスキーを追加する" }).click();
			await expect(otherPage.getByRole("heading", { name: "設定", exact: true })).toBeVisible();
			await expect(otherPage.getByText("パスキーを追加しました")).toBeVisible();
			const passkeys = otherPage.getByRole("list", { name: "登録済みのパスキー" });
			await expect(passkeys.getByRole("listitem")).toHaveCount(2);

			// 同じコードはもう使えない
			const again = await otherContext.browser()?.newContext();
			if (!again) throw new Error("ブラウザがありません");
			const retry = await again.newPage();
			await retry.goto("/recovery");
			await retry.getByLabel("復旧コード").fill(code);
			await retry.getByRole("button", { name: "ログインする" }).click();
			await expect(retry.getByRole("alert")).toContainText("認証に失敗しました");
			await again.close();
		});

		test("8. パスキーの削除で再認証を求められ、再認証の後に削除できる", async () => {
			// 認証から10分以上たった状態を、D1 に直接書いて作る
			expect(expireRecentAuthentication(username)).toBeGreaterThan(0);

			await otherPage.goto("/settings");
			const passkeys = otherPage.getByRole("list", { name: "登録済みのパスキー" });
			await expect(passkeys.getByRole("listitem")).toHaveCount(2);
			// 登録時のパスキー（復旧で追加したものではないほう）を削除する
			await passkeys
				.getByRole("listitem")
				.filter({ hasNotText: "復旧で追加した鍵" })
				.getByRole("button", { name: /を削除する$/ })
				.click();

			const dialog = otherPage.getByRole("dialog", { name: "本人確認" });
			await expect(dialog).toBeVisible();
			await expectAccessible(otherPage, "再認証のダイアログ");
			await expect(passkeys.getByRole("listitem")).toHaveCount(2);
			await dialog.getByRole("button", { name: "パスキーで確認する" }).click();

			await expect(dialog).toBeHidden();
			await expect(passkeys.getByRole("listitem")).toHaveCount(1);
			await expect(passkeys).toContainText("復旧で追加した鍵");
			await expect(otherPage.getByText("最後の1つのパスキーは削除できません。")).toBeVisible();
		});

		test("設定: 埋め込みコードの表示、セッションの一覧、エクスポート", async () => {
			await otherPage.goto("/settings");
			const embed = otherPage.getByRole("region", { name: "自分のサイトに埋め込む" });
			await embed.getByLabel("表示する内容").selectOption("reading");
			await embed.getByLabel("冊数").selectOption("8");
			await expect(embed.getByLabel("埋め込みコード")).toHaveValue(
				new RegExp(
					`/embed/users/${username}\\?view=reading&amp;limit=8&amp;theme=light" .*height="\\d+"`,
				),
			);

			const sessions = otherPage.getByRole("region", { name: "ログイン中の端末" });
			await expect(sessions.getByText("この端末", { exact: true })).toBeVisible();
			// 登録に使った端末のセッションをログアウトさせる
			await sessions.getByRole("button", { name: "この端末以外をすべてログアウトさせる" }).click();
			await expect(sessions.getByRole("listitem")).toHaveCount(1);
			await page.goto("/settings");
			await expect(page.getByRole("heading", { name: "ログイン", exact: true })).toBeVisible();

			const download = otherPage.waitForEvent("download");
			await otherPage.getByRole("button", { name: "エクスポートする" }).click();
			await expect(otherPage.getByText("ファイルを保存しました")).toBeVisible();
			const file = await (await download).path();
			const exported = JSON.parse(
				await (await import("node:fs/promises")).readFile(file, "utf8"),
			) as {
				user: { username: string };
				readings: unknown[];
			};
			expect(exported.user.username).toBe(username);
			expect(exported.readings).toHaveLength(3);
			expect(JSON.stringify(exported)).not.toMatch(/credential|public_key|token|hash/i);
		});

		test("1書記素がとても長い表示名・題名でも、ページに横スクロールが出ない（幅 1280 と 390）", async ({
			browser,
		}) => {
			// 「男性」の絵文字を ZWJ で 130 個つないだ文字列（1書記素、UTF-16 で 389）。
			// overflow-wrap は1書記素の途中では折り返せない。いまの文字の規則では登録できないので、
			// D1 に直接入れる（規則が変わる前の値が残っている場合への備え。E2E レビュー F-15）
			const long = Array.from({ length: 130 }, () => "\u{1F468}").join("\u200D");
			expect(overwriteDisplayTexts(username, long).books).toBeGreaterThan(0);
			await setProfileVisibility(otherPage, "public");

			async function expectNoHorizontalScroll(target: Page, label: string) {
				const size = await target.evaluate(() => ({
					scroll: document.documentElement.scrollWidth,
					client: document.documentElement.clientWidth,
					// 失敗したときに、どの要素がはみ出しているかを分かるようにする
					wide: Array.from(document.querySelectorAll("body *"))
						.filter(
							(element) =>
								element.getBoundingClientRect().right > document.documentElement.clientWidth + 1,
						)
						.slice(0, 8)
						.map(
							(element) =>
								`${element.tagName}.${element.className}:${Math.round(element.getBoundingClientRect().width)}`,
						),
				}));
				expect(size.scroll, `${label} ${size.wide.join(" | ")}`).toBeLessThanOrEqual(size.client);
			}

			// 画面の幅を変えるので、他のテストが使うページとは別のページで確かめる
			const anonymous = await browser.newContext();
			const visitor = await anonymous.newPage();
			const owner = await otherContext.newPage();
			for (const width of [1280, 390]) {
				// 公開ページ（未ログイン）
				await visitor.setViewportSize({ width, height: 800 });
				await visitor.goto(publicPaths().page);
				await expect(visitor.getByRole("list", { name: "読み終えた本" })).toBeVisible();
				await expectNoHorizontalScroll(visitor, `公開ページ ${width}`);
				await visitor
					.getByRole("list", { name: "読み終えた本" })
					.getByRole("button")
					.first()
					.click();
				await expect(visitor.getByRole("dialog")).toBeVisible();
				await expectNoHorizontalScroll(visitor, `公開ページの本の情報 ${width}`);

				// 本人の画面: 本棚、記録の詳細、設定
				await owner.setViewportSize({ width, height: 800 });
				await owner.goto("/");
				const shelf = owner.getByRole("list", { name: /年に読み終えた本$/ });
				await expect(shelf).toBeVisible();
				await expectNoHorizontalScroll(owner, `本棚 ${width}`);
				await shelf.locator("a:has(.book--spine)").first().click();
				await expect(owner.getByRole("region", { name: "公開設定" })).toBeVisible();
				await expectNoHorizontalScroll(owner, `記録の詳細 ${width}`);
				await owner.goto("/settings");
				await expect(owner.getByRole("region", { name: "プロフィール" })).toBeVisible();
				await expectNoHorizontalScroll(owner, `設定 ${width}`);
			}
			await owner.close();
			await anonymous.close();
		});

		test("9. アカウント削除 → 公開 URL が 404、同じユーザーネームで再登録できない", async ({
			request,
		}) => {
			await setProfileVisibility(otherPage, "public");
			expect((await request.get(publicPaths().profile)).status()).toBe(200);

			const section = otherPage.getByRole("region", { name: "アカウントを削除する" });
			await expect(section).toContainText("誰も二度と使えなくなります");
			await expect(section).toContainText("すでに X に投稿した内容は、libx からは消せません");
			const button = section.getByRole("button", { name: "アカウントを削除する" });
			await expect(button).toBeDisabled();
			await section.getByLabel(/確認のため/).fill(username);
			await button.click();
			// 再認証が必要になった場合は、パスキーで確認する
			const dialog = otherPage.getByRole("dialog", { name: "本人確認" });
			const deleted = otherPage.getByText("アカウントを削除しました");
			await expect(dialog.or(deleted)).toBeVisible();
			if (await dialog.isVisible()) {
				await dialog.getByRole("button", { name: "パスキーで確認する" }).click();
			}
			await expect(deleted).toBeVisible();

			for (const path of Object.values(publicPaths())) {
				expect((await request.get(path)).status(), path).toBe(404);
			}
			expect(countRows("users", `username = '${username}'`)).toBe(0);
			expect(countRows("retired_usernames", `username = '${username}'`)).toBe(1);

			// 削除後のセッションでは、ログインが要る画面に入れない
			await otherPage.goto("/settings");
			await expect(otherPage.getByRole("heading", { name: "ログイン", exact: true })).toBeVisible();

			// 同じユーザーネームでは登録できない。画面の事前チェック（使用できません）が出る
			await otherPage.goto("/signup");
			await otherPage.getByLabel("ユーザーネーム").fill(username);
			await expect(otherPage.getByText("このユーザーネームは使用できません")).toBeVisible();

			// 画面の事前チェックを素通りさせても、サーバーが登録を拒否する（実装レビュー W-05）。
			// 利用可否の応答だけを「使用可」に差し替え、登録そのものは本物のサーバーに送る
			await otherPage.route("**/api/v1/auth/username-available*", (route) =>
				route.fulfill({
					contentType: "application/json",
					body: JSON.stringify({ available: true }),
				}),
			);
			await otherPage.goto("/signup");
			await otherPage.getByLabel("ユーザーネーム").fill(username);
			await otherPage.getByLabel("表示名").fill("もう一度");
			await expect(otherPage.getByText("このユーザーネームは使用できます")).toBeVisible();
			await otherPage.getByLabel("利用規約とプライバシーポリシーに同意します").check();
			await waitForTurnstile(otherPage);
			const rejected = otherPage.waitForResponse(
				(response) =>
					response.url().includes("/api/v1/auth/passkey/register/") && response.status() >= 400,
			);
			await otherPage.getByRole("button", { name: "パスキーを作成して登録する" }).click();
			const response = await rejected;
			expect(response.status()).toBe(409);
			expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
				"username_unavailable",
			);
			await expect(otherPage.getByText("このユーザーネームは使用できません")).toBeVisible();
			await expect(
				otherPage.getByRole("heading", { name: "復旧コードを保管してください" }),
			).toHaveCount(0);
			await otherPage.unroute("**/api/v1/auth/username-available*");
			expect(countRows("users", `username = '${username}'`)).toBe(0);
			expect(countRows("retired_usernames", `username = '${username}'`)).toBe(1);
		});

		test("[SEC-E3] 一連の操作の全画面で、CSP 違反・スクリプトのエラーが出ていない（Turnstile も動いた）", async () => {
			// 登録が成功していること自体が、Turnstile のウィジェットが CSP の下で動いた証拠
			expect(recoveryCodes).toHaveLength(8);
			// CSP 違反などは、全テスト・全コンテキストで自動的に集めている（fixtures.ts）。ここまでの分を確かめる
			expectNoProblems();
		});
	});

test("ログインは別アカウントの登録後も動く（最初の本の追加へ進む導線）", async ({ page }) => {
	await addVirtualAuthenticator(page);
	const username = uniqueUsername();
	await signUp(page, { username, displayName: "E2E 二人目" });
	await page.getByLabel("復旧コードを安全な場所に保管しました").check();
	await page.getByRole("button", { name: "次へ進む" }).click();
	// 登録直後に公開を選べる
	await page.getByRole("radio", { name: /公開する/ }).check();
	await page.getByRole("button", { name: "最初の本を追加する" }).click();
	await expect(page.getByRole("heading", { name: "本を追加" })).toBeVisible();
	const profile = await page.request.get(`/api/v1/public/users/${username}`);
	expect(profile.status()).toBe(200);

	await page.getByRole("button", { name: "ログアウト" }).click();
	await logIn(page);
});
