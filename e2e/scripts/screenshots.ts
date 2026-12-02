/**
 * 主要画面のスクリーンショットを撮る（実装の確認用。E2E のテストではない）。
 *
 *   npm run build
 *   E2E_PORT=8799 npm run e2e:server      # 別の端末で。DB は作り直される
 *   E2E_PORT=8799 npx tsx e2e/scripts/screenshots.ts
 *
 * 本物のバックエンド（wrangler dev、外部サービスはスタブ）に対し、仮想認証器で登録して本を入れ、
 * デスクトップ幅（ライト）とスマートフォン幅（ダーク）で撮る。出力先は e2e/screenshots/（Git 管理外）。
 * 書影はスタブの URL に実体が無いので、この確認用スクリプトの中でだけ、色のついた画像を返す。
 */
import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { chromium } from "@playwright/test";
import {
	addVirtualAuthenticator,
	finishOnboarding,
	signUp,
	uniqueUsername,
} from "../tests/support";

const BASE = `http://localhost:${process.env.E2E_PORT ?? "8787"}`;
const OUT = path.resolve(import.meta.dirname, "../screenshots");
fs.mkdirSync(OUT, { recursive: true });

const MANUAL_BOOKS: Array<[title: string, author: string]> = [
	["銀河鉄道の夜", "宮沢賢治"],
	["山月記", "中島敦"],
	["The Left Hand of Darkness", "Ursula K. Le Guin"],
	["高野聖", "泉鏡花"],
	["檸檬", "梶井基次郎"],
	["遠野物語", "柳田國男"],
	["とても長い題名の本は背表紙の途中で省略されて全文は読み上げ用の名前に入る", "著者"],
];
const ISBNS = ["9784101010014", "9784062764131", "9784003101018"];

function coverSvg(): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="290"><rect width="200" height="290" fill="#d9c7a3"/><rect x="18" y="28" width="164" height="96" fill="#7a2e35"/><circle cx="100" cy="205" r="40" fill="#2f5d4e"/></svg>`;
}

async function prepare(context: BrowserContext): Promise<void> {
	await context.route("https://cover.openbd.jp/**", (route) =>
		route.fulfill({ contentType: "image/svg+xml", body: coverSvg() }),
	);
}

/** ログイン中のページから API を呼ぶ（同一オリジンの fetch。Cookie と Origin はブラウザが付ける）。 */
async function api<T>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
	return page.evaluate(
		async ([m, u, b]) => {
			const response = await fetch(u as string, {
				method: m as string,
				headers: { "Content-Type": "application/json" },
				...(b === null ? {} : { body: JSON.stringify(b) }),
			});
			if (!response.ok) throw new Error(`${m} ${u} → ${response.status} ${await response.text()}`);
			return response.status === 204 ? null : response.json();
		},
		[method, url, body ?? null] as const,
	) as Promise<T>;
}

async function shoot(page: Page, name: string): Promise<void> {
	// Turnstile のウィジェットは通信を続けるので、待ちきれなければそのまま撮る
	await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);
	await page.waitForTimeout(250);
	await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
	process.stdout.write(`  ${name}.png\n`);
}

const browser = await chromium.launch();
const username = uniqueUsername();

// デスクトップ幅・ライト: 登録から順に撮る
const desktop = await browser.newContext({
	baseURL: BASE,
	viewport: { width: 1200, height: 900 },
	colorScheme: "light",
});
await prepare(desktop);
const page = await desktop.newPage();
await addVirtualAuthenticator(page);

await page.goto("/");
await shoot(page, "01-landing-desktop-light");
await page.goto("/login");
await shoot(page, "02-login-desktop-light");
await page.goto("/signup");
await page.getByLabel("ユーザーネーム").fill(username);
await page.getByLabel("表示名").fill("本の虫");
await page.getByText("このユーザーネームは使用できます").waitFor();
await shoot(page, "03-signup-desktop-light");

await signUp(page, { username, displayName: "本の虫" });
await shoot(page, "04-recovery-codes-desktop-light");
await finishOnboarding(page);
await shoot(page, "05-library-empty-desktop-light");

// 本を入れる（書き込みは 20回/分 までなので、その範囲に収める）
const year = new Date().getFullYear();
const bookIds: string[] = [];
for (const isbn of ISBNS) {
	bookIds.push((await api<{ id: string }>(page, "GET", `/api/v1/books/lookup?isbn=${isbn}`)).id);
}
for (const [title, author] of MANUAL_BOOKS) {
	bookIds.push(
		(await api<{ id: string }>(page, "POST", "/api/v1/books", { title, authors: [author] })).id,
	);
}
let readingId = "";
for (const [index, bookId] of bookIds.entries()) {
	if (index === 0 || index === 4) {
		const created = await api<{ id: string }>(page, "POST", "/api/v1/me/readings", {
			book_id: bookId,
			status: "reading",
			started_on: `${year}-11-2${index}`,
			visibility: index === 4 ? "private" : "public",
		});
		if (index === 0) readingId = created.id;
		continue;
	}
	await api(page, "POST", "/api/v1/me/readings", {
		book_id: bookId,
		status: "finished",
		finished_on:
			index < 7 ? `${year}-${String(10 - index).padStart(2, "0")}-15` : `${year - 1}-06-01`,
		visibility: index === 6 ? "private" : "public",
	});
}
await api(page, "PATCH", "/api/v1/me", { profile_visibility: "public" });

const screens: Array<[name: string, go: (target: Page) => Promise<void>]> = [
	["06-library", async (target) => void (await target.goto("/"))],
	[
		"07-add-search",
		async (target) => {
			await target.goto("/add");
			await target.getByLabel("題名または著者").fill("猫");
			await target.getByRole("button", { name: "探す", exact: true }).click();
			await target.getByRole("region", { name: "検索結果" }).waitFor();
		},
	],
	[
		"07b-add-selected",
		async (target) => {
			await target.goto("/add");
			await target.getByLabel("題名または著者").fill("猫");
			await target.getByRole("button", { name: "探す", exact: true }).click();
			await target.getByRole("region", { name: "検索結果" }).waitFor();
			await target.getByRole("button", { name: /選ぶ/ }).nth(1).click();
			await target.getByRole("button", { name: "選び直す" }).waitFor();
		},
	],
	[
		"07c-add-no-results",
		async (target) => {
			await target.goto("/add");
			await target.getByLabel("題名または著者").fill("stub:empty");
			await target.getByRole("button", { name: "探す", exact: true }).click();
			await target.getByText(/見つかりませんでした/).waitFor();
		},
	],
	[
		"07d-add-service-error",
		async (target) => {
			await target.goto("/add");
			await target.getByLabel("題名または著者").fill("stub:error");
			await target.getByRole("button", { name: "探す", exact: true }).click();
			await target.getByRole("alert").waitFor();
		},
	],
	["08-reading-detail", async (target) => void (await target.goto(`/readings/${readingId}`))],
	[
		"08b-reading-detail-edit",
		async (target) => {
			await target.goto(`/readings/${readingId}`);
			await target.getByText("編集", { exact: true }).click();
			await target
				.getByRole("region", { name: "公開設定" })
				.getByRole("radio", { name: /非公開/ })
				.check();
		},
	],
	["09a-settings-profile", async (target) => void (await target.goto("/settings/profile"))],
	[
		"09b-settings-sharing",
		async (target) => {
			await target.goto("/settings/sharing");
			await target
				.getByRole("region", { name: "公開設定" })
				.getByRole("button", { name: "変更" })
				.click();
			await target.getByRole("radio", { name: /非公開にする/ }).check();
		},
	],
	[
		"09c-settings-security",
		async (target) => {
			await target.goto("/settings/security");
			await target.getByRole("list", { name: "登録済みのパスキー" }).waitFor();
		},
	],
	[
		"09c2-settings-passkey-delete-confirm",
		async (target) => {
			await target.goto("/settings/security");
			await target.getByRole("list", { name: "登録済みのパスキー" }).waitFor();
			await target.getByRole("button", { name: "パスキーを追加" }).waitFor();
			// パスキーが1つだけのときは削除できない（押せない）ので、そのときは一覧だけを撮る
			const remove = target.getByRole("button", { name: /を削除する$/ }).first();
			if (await remove.isEnabled()) {
				await remove.click();
				await target.getByRole("dialog").waitFor();
			}
		},
	],
	[
		"09d-settings-data-delete",
		async (target) => {
			await target.goto("/settings/data");
			await target.getByRole("button", { name: "削除する…" }).click();
			await target.getByRole("dialog").waitFor();
		},
	],
	["10-public-profile", async (target) => void (await target.goto(`/users/${username}`))],
	[
		"11-embed-shelf",
		async (target) => void (await target.goto(`/embed/users/${username}?view=shelf&limit=12`)),
	],
	[
		"12-embed-reading",
		async (target) => void (await target.goto(`/embed/users/${username}?view=reading&limit=6`)),
	],
];

for (const [name, go] of screens) {
	await go(page);
	await shoot(page, `${name}-desktop-light`);
}

// スマートフォン幅・ダーク: 同じアカウントのセッションを引き継いで撮る
const mobile = await browser.newContext({
	baseURL: BASE,
	viewport: { width: 375, height: 760 },
	deviceScaleFactor: 2,
	colorScheme: "dark",
	storageState: await desktop.storageState(),
});
await prepare(mobile);
const phone = await mobile.newPage();
for (const [name, go] of screens) {
	await go(phone);
	await shoot(phone, `${name}-mobile-dark`);
	const overflow = await phone.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	);
	if (overflow > 0) process.stdout.write(`  !! 横にはみ出しています: ${name} (${overflow}px)\n`);
}

// 未ログインのスマートフォン幅
const anonymous = await browser.newContext({
	baseURL: BASE,
	viewport: { width: 375, height: 760 },
	deviceScaleFactor: 2,
	colorScheme: "dark",
});
const visitor = await anonymous.newPage();
await visitor.goto("/");
await shoot(visitor, "01-landing-mobile-dark");
await visitor.goto("/signup");
await shoot(visitor, "03-signup-mobile-dark");

await browser.close();
process.stdout.write(`保存先: ${OUT}\n`);
