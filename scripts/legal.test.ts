import fs from "node:fs";
import { CURRENT_TERMS_VERSION, EMBED_CSS_VERSION } from "@libx/shared";
import { describe, expect, it } from "vitest";
import { contentVersion, legalVersion, markdownToHtml, renderLegalPage } from "./lib/legal";
import { fromRoot } from "./lib/paths";

const terms = fs.readFileSync(fromRoot("docs/legal/terms.md"), "utf8");
const privacy = fs.readFileSync(fromRoot("docs/legal/privacy.md"), "utf8");

describe("規約 HTML の生成", () => {
	it("見出し・段落・リスト・太字・リンク・コードを変換し、それ以外はエスケープする", () => {
		const { title, body } = markdownToHtml(
			[
				"# 題名 <b>",
				"",
				"- 版: 1",
				"- 項目 **強調** と `code`",
				"",
				"段落の1行目",
				"2行目 [リンク](/privacy) と [外部](https://example.com/a) と [悪いリンク](javascript:alert(1))",
				"",
				"## 節",
				"",
				"1. 一つ目",
				"2. 二つ目 <script>alert(1)</script>",
			].join("\n"),
		);
		expect(title).toBe("題名 <b>");
		expect(body).toBe(
			[
				"<h1>題名 &lt;b&gt;</h1>",
				"<ul>",
				"<li>版: 1</li>",
				"<li>項目 <strong>強調</strong> と <code>code</code></li>",
				"</ul>",
				'<p>段落の1行目2行目 <a href="/privacy">リンク</a> と <a href="https://example.com/a" rel="noopener noreferrer">外部</a> と [悪いリンク](javascript:alert(1))</p>',
				"<h2>節</h2>",
				"<ol>",
				"<li>一つ目</li>",
				"<li>二つ目 &lt;script&gt;alert(1)&lt;/script&gt;</li>",
				"</ol>",
			].join("\n"),
		);
	});

	it("生成したページに script・インラインスタイル・外部の読み込みが無い（アプリ用の CSP で表示できる）", () => {
		for (const source of [terms, privacy]) {
			const html = renderLegalPage(source, "abc123");
			expect(html).not.toMatch(/<script/i);
			expect(html).not.toMatch(/\sstyle=/i);
			expect(html).not.toMatch(/<(img|iframe|object|embed)\b/i);
			expect(html.match(/<link [^>]*>/g)).toEqual([
				'<link rel="stylesheet" href="/assets/legal.css?v=abc123">',
			]);
			// Markdown の記法が変換されずに残っていない
			expect(html).not.toMatch(/\*\*/);
			expect(html).not.toMatch(/^#+ /m);
		}
	});
});

describe("規約とポリシーの内容（implementation-plan.md M8 要求5、実装との一致）", () => {
	it("版番号が、登録時に同意を記録する版（CURRENT_TERMS_VERSION）と一致する", () => {
		expect(legalVersion(terms)).toBe(CURRENT_TERMS_VERSION);
		expect(legalVersion(privacy)).toBe(CURRENT_TERMS_VERSION);
	});

	it("非公開化・削除の扱い: 数字は「60秒」だけを使う", () => {
		const sentence =
			"本サービスはただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。";
		expect(terms).toContain(sentence);
		expect(privacy).toContain(sentence);
		for (const source of [terms, privacy]) {
			expect(source).toMatch(/第三者.*が取得・保存したものは、本サービスからは消せません/);
			// 「5分」「90秒」など、別の数字でキャッシュの残存を説明していない
			expect(source).not.toMatch(/最大(?!60秒)[0-9]+(秒|分)/);
		}
	});

	it("削除済みユーザーネームの無期限の保持と、請求による手作業の消去", () => {
		expect(privacy).toContain(
			"ユーザーネームの文字列だけは、再利用を防ぐために無期限に保持します。",
		);
		expect(privacy).toContain("本人から請求があれば、運営者が手作業でこの記録を消去します。");
		expect(privacy).toContain("そのユーザーネームは他の人が登録できるようになります。");
		expect(terms).toContain("そのユーザーネームは、本人を含め誰も再び登録できません。");
	});

	it("復旧できなくなる条件と、運営者による措置", () => {
		expect(terms).toContain("アカウントを復旧する方法はありません。");
		expect(terms).toContain("復旧コードは、パスワードと同等以上に厳重に保管してください。");
		expect(terms).toContain("公開の停止、内容の削除、アカウントの削除を行うことができます。");
		expect(terms).toContain(
			"通報用のフォームや、運営者が画面から公開を止める専用の機能はありません。",
		);
	});

	it("実装の値と一致する（Cookie、期間、上限、外部送信先）", async () => {
		const { COOKIE_NAMES, LIMITS } = await import("@libx/shared");
		expect(privacy).toContain(`\`${COOKIE_NAMES.session}\``);
		expect(privacy).toContain(`\`${COOKIE_NAMES.flow}\``);
		expect(privacy).toContain(
			"有効期間は最長90日（30日間利用が無い場合はその時点で無効になります）",
		);
		expect(privacy).toContain("復旧コードでログインした場合は15分です。");
		expect(privacy).toContain(`有効期間は${LIMITS.flowTtlSeconds / 60}分`);
		expect(privacy).toContain("削除から最長30日間");
		expect(terms).toContain(`復旧コードを${LIMITS.recoveryCodeCount}個発行します`);
		expect(terms).toContain(`パスキーは${LIMITS.passkeysPerUser}個までです`);
		expect(terms).toContain(`1日あたり${LIMITS.signupsPerIpPerDay}件まで`);
		expect(terms).toContain(`合計${LIMITS.readingsPerUser.toLocaleString("en-US")}件まで`);
		expect(terms).toContain(
			`1アカウントにつき${LIMITS.manualBooksPerUser.toLocaleString("en-US")}件まで`,
		);
		expect(terms).toContain(`1日${LIMITS.writesPerDay}回まで`);
		expect(terms).toContain(`ISBN からの取得: 1日${LIMITS.bookSearchesPerDay}回まで`);
		expect(terms).toContain(`${LIMITS.sessionsPerUser}まで`);
		for (const destination of [
			"Cloudflare Turnstile",
			"cover.openbd.jp",
			"国立国会図書館サーチ",
			"openBD",
			"X（X Corp.）",
		]) {
			expect(privacy, destination).toContain(destination);
		}
	});

	it("プレースホルダは決まった4種類だけ", () => {
		const found = new Set(
			[...terms.matchAll(/\{\{[A-Z_]+\}\}/g), ...privacy.matchAll(/\{\{[A-Z_]+\}\}/g)].map(
				(m) => m[0],
			),
		);
		for (const placeholder of found) {
			expect([
				"{{OPERATOR_NAME}}",
				"{{CONTACT_EMAIL}}",
				"{{EFFECTIVE_DATE}}",
				"{{JURISDICTION_COURT}}",
			]).toContain(placeholder);
		}
	});
});

describe("ハッシュの付かない /assets/ のファイル（実装レビュー W-04）", () => {
	it("EMBED_CSS_VERSION が embed.css の内容と一致する（embed.css を変えたら更新する）", () => {
		const css = fs.readFileSync(fromRoot("apps/web/public/assets/embed.css"));
		expect(EMBED_CSS_VERSION).toBe(contentVersion(css));
	});
});
