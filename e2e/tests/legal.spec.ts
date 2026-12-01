import { securityHeadersFor } from "@libx/shared";
import { expect, test } from "@playwright/test";

// 利用規約とプライバシーポリシー（docs/legal/*.md から生成した静的 HTML）。
// JavaScript なしで読め、アプリ用のセキュリティヘッダが付くこと。

const options = { coverImageHosts: ["cover.openbd.jp"] };

for (const [path, heading] of [
	["/terms", "libx 利用規約"],
	["/privacy", "libx プライバシーポリシー"],
] as const) {
	test(`${path} は静的 HTML で、アプリ用のセキュリティヘッダが付く`, async ({ request }) => {
		const response = await request.get(path);
		expect(response.status()).toBe(200);
		expect(response.headers()["content-type"]).toContain("text/html");
		const html = await response.text();
		expect(html).toContain(`<h1>${heading}</h1>`);
		// SPA の index.html ではない。script を含まない
		expect(html).not.toContain('<div id="root">');
		expect(html).not.toMatch(/<script/i);
		for (const [name, value] of Object.entries(securityHeadersFor("app", options))) {
			expect(response.headers()[name.toLowerCase()], name).toBe(value);
		}
		expect(response.headers()["cache-control"]).toBe("no-cache");
	});

	test(`${path} は JavaScript を無効にしても読める`, async ({ browser }) => {
		const context = await browser.newContext({ javaScriptEnabled: false });
		const page = await context.newPage();
		const problems: string[] = [];
		page.on("console", (message) => {
			if (message.type() === "error") problems.push(message.text());
		});
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
		// スタイルシートが CSP に止められずに適用されている（本文の最大幅）
		await expect(page.locator("main.legal")).toHaveCSS("max-width", "704px");
		// 規約とポリシーを相互にたどれる
		await page
			.getByRole("contentinfo")
			.getByRole("link", { name: path === "/terms" ? "プライバシーポリシー" : "利用規約" })
			.click();
		await expect(page.getByRole("heading", { level: 1 })).toContainText(
			path === "/terms" ? "プライバシーポリシー" : "利用規約",
		);
		expect(problems).toEqual([]);
		await context.close();
	});
}

test("規約には、非公開化・削除の扱いと復旧できなくなる条件が書かれている", async ({ request }) => {
	const terms = await (await request.get("/terms")).text();
	expect(terms).toContain("直前に閲覧していた人の画面には最大60秒残ることがあります。");
	expect(terms).toContain("アカウントを復旧する方法はありません。");
	const privacy = await (await request.get("/privacy")).text();
	expect(privacy).toContain("ユーザーネームの文字列だけは、再利用を防ぐために無期限に保持します。");
	expect(privacy).toContain("本人から請求があれば、運営者が手作業でこの記録を消去します。");
});

test("favicon が画像として返る（index.html ではない）", async ({ request }) => {
	const response = await request.get("/favicon.ico");
	expect(response.status()).toBe(200);
	expect(response.headers()["content-type"]).toMatch(/image\/(x-icon|vnd\.microsoft\.icon)/);
	expect(response.headers()["x-content-type-options"]).toBe("nosniff");
});
