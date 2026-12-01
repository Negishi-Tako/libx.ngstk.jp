import { randomBytes } from "node:crypto";
import { AxeBuilder } from "@axe-core/playwright";
import type { BrowserContext, CDPSession, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/** テスト用のユーザーネーム（`e2e_` で始める。20文字以内）。 */
export function uniqueUsername(): string {
	return `e2e_${randomBytes(6).toString("hex")}`;
}

/**
 * CDP の仮想認証器（プラットフォーム認証器、resident key と user verification に対応）を付ける。
 * 以後、このページでのパスキーの作成・認証は自動で成功する。
 */
export async function addVirtualAuthenticator(
	page: Page,
): Promise<{ client: CDPSession; authenticatorId: string }> {
	const client = await page.context().newCDPSession(page);
	await client.send("WebAuthn.enable");
	const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	return { client, authenticatorId };
}

/**
 * CSP 違反・スクリプトのエラー・コンソールのエラーを集める。
 * コンテキストに1度だけ仕掛け、最後に `expectClean()` で 0 件を確かめる。
 */
export async function watchProblems(context: BrowserContext) {
	const problems: string[] = [];
	await context.exposeBinding("__reportCspViolation", (_source, detail: string) => {
		problems.push(`csp: ${detail}`);
	});
	await context.addInitScript(() => {
		document.addEventListener("securitypolicyviolation", (event) => {
			const report = (window as unknown as { __reportCspViolation?: (detail: string) => void })
				.__reportCspViolation;
			report?.(`${event.violatedDirective} ${event.blockedURI} @ ${location.pathname}`);
		});
	});
	const attach = (page: Page) => {
		page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
		page.on("console", (message) => {
			if (message.type() !== "error") return;
			const text = message.text();
			// API が 4xx を返したときにブラウザが出す行は、アプリの誤りではない（各テストが応答を確かめる）
			if (/Failed to load resource: the server responded with a status of 4\d\d/.test(text)) return;
			problems.push(`console: ${text}`);
		});
	};
	for (const page of context.pages()) attach(page);
	context.on("page", attach);
	return {
		problems,
		expectClean() {
			expect(problems).toEqual([]);
		},
	};
}

/** Turnstile のウィジェットがトークンを返すまで待つ（ウィジェットが隠し入力に値を入れる）。 */
export async function waitForTurnstile(page: Page): Promise<void> {
	await expect
		.poll(
			async () =>
				page
					.locator('input[name="cf-turnstile-response"]')
					.first()
					.inputValue()
					.catch(() => ""),
			{ timeout: 30_000, message: "Turnstile のトークンが得られること" },
		)
		.not.toBe("");
}

/**
 * 登録フォームを送信し、復旧コードの画面まで進む。復旧コード（8個）を返す。
 * 仮想認証器を付けたページで呼ぶ。
 */
export async function signUp(
	page: Page,
	input: { username: string; displayName: string },
): Promise<string[]> {
	await page.goto("/signup");
	await page.getByLabel("ユーザーネーム").fill(input.username);
	await page.getByLabel("表示名").fill(input.displayName);
	await expect(page.getByText("このユーザーネームは使用できます")).toBeVisible();
	await page.getByLabel("利用規約とプライバシーポリシーに同意します").check();
	await waitForTurnstile(page);
	await page.getByRole("button", { name: "パスキーを作成して登録する" }).click();

	await expect(page.getByRole("heading", { name: "復旧コードを保管してください" })).toBeVisible();
	const codes = await page
		.getByRole("list", { name: "復旧コード" })
		.getByRole("listitem")
		.allTextContents();
	expect(codes).toHaveLength(8);
	return codes.map((code) => code.trim());
}

/** 復旧コードの画面から、公開設定を選んで本棚まで進む。 */
export async function finishOnboarding(page: Page): Promise<void> {
	await page.getByLabel("復旧コードを安全な場所に保管しました").check();
	await page.getByRole("button", { name: "次へ進む" }).click();
	await expect(page.getByRole("heading", { name: "ようこそ" })).toBeVisible();
	await page.getByRole("button", { name: "本棚を見る" }).click();
	await expect(page.getByRole("heading", { name: /の図書館$/ })).toBeVisible();
}

export async function logIn(page: Page): Promise<void> {
	await page.goto("/login");
	await page.getByRole("button", { name: "パスキーでログイン" }).click();
	await expect(page.getByRole("heading", { name: /の図書館$/ })).toBeVisible();
}

/**
 * axe の自動検査（WCAG 2.1 A / AA）。Turnstile のウィジェット（外部の iframe）は対象外。
 */
export async function expectAccessible(page: Page, label: string): Promise<void> {
	const result = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
		.exclude(".turnstile__widget")
		.analyze();
	const violations = result.violations.map(
		(violation) =>
			`${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
	);
	expect(violations, `axe: ${label}`).toEqual([]);
}
