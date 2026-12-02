import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { allowProblems, expect, test } from "./fixtures";
import { addVirtualAuthenticator, signUp, uniqueUsername } from "./support";

// フレーム制御（quality.md 3.3 の SEC-E2）。
// 別オリジンのページ（Playwright が配信するテスト用 HTML）にアプリの画面と埋め込みを iframe で入れる。

test("[SEC-E2] 別オリジンのページに /settings を iframe で入れると表示されず、/embed/... は表示される。埋め込み HTML に script が無い", async ({
	page,
	baseURL,
	request,
}) => {
	if (!baseURL) throw new Error("baseURL がありません");

	// 公開の図書館を1つ用意する
	await addVirtualAuthenticator(page);
	const username = uniqueUsername();
	const displayName = "E2E 埋め込み";
	await signUp(page, { username, displayName });
	await page.getByLabel("復旧コードを安全な場所に保管しました").check();
	await page.getByRole("button", { name: "次へ進む" }).click();
	await page.getByRole("radio", { name: /公開する/ }).check();
	await page.getByRole("button", { name: "本棚を見る" }).click();
	await expect(page.getByRole("heading", { name: `${displayName} の図書館` })).toBeVisible();

	const embedPath = `/embed/users/${username}?view=shelf&limit=12&theme=light`;

	// 埋め込み HTML は JavaScript を含まない
	const embedResponse = await request.get(embedPath);
	expect(embedResponse.status()).toBe(200);
	const embedHtml = await embedResponse.text();
	expect(embedHtml).toContain(displayName);
	expect(embedHtml.toLowerCase()).not.toContain("<script");
	expect(embedResponse.headers()["content-security-policy"]).toContain("frame-ancestors *");
	expect(embedResponse.headers()["x-frame-options"]).toBeUndefined();

	// 別オリジンの親ページ。ログイン中の Cookie を持つブラウザで開く（本人が罠のページを踏んだ想定）
	// 別オリジンの親ページを、テストの中で立てた HTTP サーバー（127.0.0.1 の空きポート）から配信する。
	// ログイン中の Cookie を持つブラウザで開く（本人が罠のページを踏んだ想定）。
	// Playwright の route で外部のホスト名を差し替える方法は使えない: Chromium が
	// 「公開のページからローカルのアドレスへの読み込み」として iframe そのものを止めてしまい、
	// libx のヘッダによる制御を確かめられない。
	const server = createServer((_request, response) => {
		response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		response.end(`<!doctype html><html lang="ja"><title>別オリジンのページ</title><body>
			<iframe id="app" title="app" src="${baseURL}/settings" width="600" height="400"></iframe>
			<iframe id="home" title="home" src="${baseURL}/" width="600" height="400"></iframe>
			<iframe id="embed" title="embed" src="${baseURL}${embedPath}" width="600" height="400"></iframe>
		</body></html>`);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const embedder = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
	expect(new URL(embedder).origin).not.toBe(new URL(baseURL).origin);
	const blocked: string[] = [];
	page.on("requestfailed", (failed) =>
		blocked.push(`${failed.url()} ${failed.failure()?.errorText}`),
	);
	// 拒否された iframe について、ブラウザがコンソールに出す行は、このテストが意図して起こすもの
	allowProblems(
		/Refused to (display|frame)/,
		/X-Frame-Options/,
		/frame-ancestors/,
		/ERR_BLOCKED_BY_RESPONSE/,
	);
	await page.goto(embedder);

	// 埋め込みは表示される
	await expect(page.frameLocator("#embed").locator("body")).toContainText(displayName);
	// 埋め込みの中に、script 要素もイベント属性（on...）も無い。
	// 属性の値には題名などの文字がエスケープされて入るので、文字列の検索ではなく DOM の属性名で確かめる
	const embedFrame = page.frames().find((frame) => frame.url().includes("/embed/"));
	if (!embedFrame) throw new Error("埋め込みのフレームがありません");
	const unsafe = await embedFrame.evaluate(() => ({
		scripts: document.querySelectorAll("script").length,
		handlers: Array.from(document.querySelectorAll("*")).flatMap((element) =>
			element.getAttributeNames().filter((name) => name.toLowerCase().startsWith("on")),
		),
		inlineStyles: document.querySelectorAll("[style]").length,
	}));
	expect(unsafe).toEqual({ scripts: 0, handlers: [], inlineStyles: 0 });

	// アプリの画面は表示されない（フレームの中に SPA の土台が現れない）
	await expect(page.frameLocator("#embed").locator("body")).toBeVisible();
	for (const id of ["#app", "#home"]) {
		await expect(page.frameLocator(id).locator("#root")).toHaveCount(0);
		await expect(page.frameLocator(id).getByText("libx")).toHaveCount(0);
	}
	const frameUrls = page.frames().map((frame) => frame.url());
	expect(frameUrls.some((url) => url.startsWith(`${baseURL}/embed/`))).toBe(true);

	// アプリの画面の読み込みは、応答ヘッダ（X-Frame-Options / frame-ancestors）によって止められている
	expect(blocked.filter((entry) => entry.includes("ERR_BLOCKED_BY_RESPONSE"))).toHaveLength(2);
	expect(blocked.some((entry) => entry.includes("/embed/"))).toBe(false);
	server.close();

	// 同じオリジンの中でも、アプリの画面は iframe に入れられない（frame-ancestors 'none'）
	const settings = await request.get("/settings");
	expect(settings.headers()["x-frame-options"]).toBe("DENY");
	expect(settings.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
});
