import { createHash } from "node:crypto";

/**
 * 規約・プライバシーポリシー（docs/legal/*.md）を、JavaScript なしで読める静的 HTML にする。
 *
 * 対応する Markdown は、原本で使っている範囲だけ: 見出し（#・##・###）、段落、箇条書き（- ）、
 * 番号つきリスト（1. ）、太字（**）、リンク（[文字](URL)）、コード（`）。
 * 原本に HTML を書いても、そのまま文字として表示する（すべてエスケープする）。
 */
export function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

/** リンク先として使えるのは、サイト内のパスと https の URL だけ。 */
function safeHref(url: string): string | null {
	if (/^\/[A-Za-z0-9/_-]*$/.test(url)) return url;
	if (/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9/_.~%-]*)?$/.test(url)) return url;
	return null;
}

function inline(text: string): string {
	let html = escapeHtml(text);
	html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
	html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
	html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label: string, url: string) => {
		const href = safeHref(url);
		if (href === null) return whole;
		const external = href.startsWith("https://") ? ' rel="noopener noreferrer"' : "";
		return `<a href="${href}"${external}>${label}</a>`;
	});
	return html;
}

export function markdownToHtml(markdown: string): { title: string; body: string } {
	const lines = markdown.replaceAll("\r\n", "\n").split("\n");
	const out: string[] = [];
	let title = "";
	let list: "ul" | "ol" | null = null;
	let paragraph: string[] = [];

	const closeParagraph = () => {
		if (paragraph.length > 0) {
			out.push(`<p>${inline(paragraph.join(""))}</p>`);
			paragraph = [];
		}
	};
	const closeList = () => {
		if (list !== null) {
			out.push(`</${list}>`);
			list = null;
		}
	};

	for (const raw of lines) {
		const line = raw.trimEnd();
		const heading = /^(#{1,3})\s+(.*)$/.exec(line);
		const bullet = /^-\s+(.*)$/.exec(line);
		const numbered = /^[0-9]+\.\s+(.*)$/.exec(line);
		if (line.trim() === "") {
			closeParagraph();
			closeList();
		} else if (heading) {
			closeParagraph();
			closeList();
			const level = heading[1]?.length ?? 1;
			const text = heading[2] ?? "";
			if (level === 1 && title === "") title = text;
			out.push(`<h${level}>${inline(text)}</h${level}>`);
		} else if (bullet || numbered) {
			closeParagraph();
			const kind = bullet ? "ul" : "ol";
			if (list !== kind) {
				closeList();
				out.push(`<${kind}>`);
				list = kind;
			}
			out.push(`<li>${inline((bullet ?? numbered)?.[1] ?? "")}</li>`);
		} else {
			closeList();
			paragraph.push(line.trim());
		}
	}
	closeParagraph();
	closeList();
	return { title, body: out.join("\n") };
}

/**
 * `cssVersion` は legal.css の内容のハッシュ。`/assets/*` は1年間の immutable キャッシュなので、
 * ハッシュの付かないファイルは `?v=` を付けて参照する。
 */
export function renderLegalPage(markdown: string, cssVersion: string): string {
	const { title, body } = markdownToHtml(markdown);
	return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/assets/legal.css?v=${cssVersion}">
</head>
<body>
<header class="legal-header"><a href="/">libx</a></header>
<main class="legal">
${body}
</main>
<footer class="legal-footer"><a href="/terms">利用規約</a><a href="/privacy">プライバシーポリシー</a><a href="/">トップへ戻る</a></footer>
</body>
</html>
`;
}

/** 原本の冒頭にある「- 版: N」。 */
export function legalVersion(markdown: string): string | null {
	return /^-\s*版:\s*(\S+)\s*$/m.exec(markdown)?.[1] ?? null;
}

/** ファイルの内容の版（SHA-256 の先頭12桁）。 */
export function contentVersion(content: Uint8Array | string): string {
	return createHash("sha256").update(content).digest("hex").slice(0, 12);
}
