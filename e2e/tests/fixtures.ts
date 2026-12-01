import type { BrowserContext } from "@playwright/test";
import { test as base, expect } from "@playwright/test";
import { watchProblems } from "./support";

/**
 * このディレクトリの画面のテストが使う `test`。
 *
 * どのテストでも、どのブラウザコンテキスト（テストが自分で作ったものを含む）でも、
 * CSP 違反・スクリプトのエラー・コンソールのエラーを自動で集め、テストの終わりに 0 件であることを確かめる
 * （SEC-E3 の「全画面」。監視の付け忘れが起きないよう、個々のテストでは仕掛けない）。
 *
 * 書影は、スタブの URL（cover.openbd.jp）に画像の実体が無いので、ここで小さな画像を返す。
 * 書影が実際に表示される状態でも CSP（img-src）の違反が出ないことを確かめられる。
 */

/** 1×1 の PNG。 */
const COVER_IMAGE = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);

interface Watcher {
	problems: string[];
}

const prepared = new WeakSet<BrowserContext>();
const watchers: Watcher[] = [];
let allowed: RegExp[] = [];

async function prepareContext(context: BrowserContext): Promise<void> {
	if (prepared.has(context)) return;
	prepared.add(context);
	watchers.push(await watchProblems(context));
	await context.route("https://cover.openbd.jp/**", (route) =>
		route.fulfill({ contentType: "image/png", body: COVER_IMAGE }),
	);
}

/**
 * このテストの中でだけ、意図して起こす問題（別オリジンの iframe が拒否されたときのコンソールの行など）を
 * 対象外にする。
 */
export function allowProblems(...patterns: RegExp[]): void {
	allowed.push(...patterns);
}

/** ここまでに集まった問題が無いことを確かめる（集めた分は消す）。 */
export function expectNoProblems(): void {
	const found = watchers
		.flatMap((watcher) => watcher.problems.splice(0))
		.filter((problem) => !allowed.some((pattern) => pattern.test(problem)));
	expect(found, "CSP 違反・スクリプトのエラー・コンソールのエラー").toEqual([]);
}

export const test = base.extend<{ problemGuard: undefined }, { autoWatch: undefined }>({
	// テストが browser.newContext() で作るコンテキストにも、自動で監視を付ける
	autoWatch: [
		async ({ browser }, use) => {
			const original = browser.newContext.bind(browser);
			browser.newContext = async (options) => {
				const context = await original(options);
				await prepareContext(context);
				return context;
			};
			await use(undefined);
			browser.newContext = original;
		},
		{ scope: "worker", auto: true },
	],
	context: async ({ context }, use) => {
		await prepareContext(context);
		await use(context);
	},
	problemGuard: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright のフィクスチャは第1引数を分割代入で受ける
		async ({}, use) => {
			await use(undefined);
			try {
				expectNoProblems();
			} finally {
				allowed = [];
			}
		},
		{ auto: true },
	],
});

export { expect };
