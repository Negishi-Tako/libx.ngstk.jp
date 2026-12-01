import { expect, test } from "./fixtures";

test("トップページが表示され、スタイルが適用され、CSP 違反とスクリプトのエラーが出ない", async ({
	page,
}) => {
	await page.goto("/");
	await expect(page.getByRole("heading", { level: 1 })).toContainText("あなたの図書館になる");
	await expect(page.getByRole("link", { name: "図書館をつくる" })).toBeVisible();
	// スタイルシートが CSP に止められずに適用されている
	await expect(page.locator(".site-main")).toHaveCSS("max-width", "1024px");
	// フッター: 規約へのリンクと、NDL・openBD の利用表示
	await expect(page.getByRole("link", { name: "利用規約" })).toHaveAttribute("href", "/terms");
	await expect(page.getByRole("link", { name: "プライバシーポリシー" })).toHaveAttribute(
		"href",
		"/privacy",
	);
	await expect(page.getByRole("link", { name: /国立国会図書館サーチ/ })).toHaveAttribute(
		"rel",
		"noopener noreferrer",
	);
	await expect(page.getByRole("link", { name: /openBD/ })).toBeVisible();
});

test("未知のパスでも SPA が表示される（SPA フォールバック）", async ({ page }) => {
	await page.goto("/some/unknown/path");
	await expect(page.getByRole("heading", { name: "ページが見つかりません" })).toBeVisible();
});

test("未ログインでログインが要る画面を開くと、戻り先つきでログイン画面に移る", async ({ page }) => {
	await page.goto("/settings");
	await expect(page.getByRole("heading", { name: "ログイン", exact: true })).toBeVisible();
	expect(new URL(page.url()).pathname).toBe("/login");
	expect(new URL(page.url()).searchParams.get("next")).toBe("/settings");
});

test("インラインスタイル属性を持つ要素が無い（CSP の style-src 'self'）", async ({ page }) => {
	for (const path of [
		"/",
		"/login",
		"/signup",
		"/recovery",
		"/no/such/page",
		"/users/e2e_no_such_user",
	]) {
		await page.goto(path);
		await expect(page.locator("main h1")).toBeVisible();
		// Turnstile が自分のコンテナの中に付けるものは対象外
		expect(await page.locator("#root [style]:not(.turnstile__widget *)").count(), path).toBe(0);
	}
});
