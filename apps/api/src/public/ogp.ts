import type { PublicProfile } from "./publicQueries";

/**
 * `/users/{username}` の OGP メタ（architecture.md 5章）。
 * index.html の `<head>` にある meta の `content` 属性と `<title>` を、HTMLRewriter で書き換える。
 *
 * - `<title>` は `setInnerContent`（既定のテキスト扱い）で設定する。`<` `>` `&` はエスケープされる
 * - 属性値: `setAttribute` がエスケープするのは `"` だけで、`<` `>` `&` はそのまま出力される（実測。
 *   docs/design/verified-facts.md）。二重引用符で囲まれた属性の中なので属性からは抜け出さないが、
 *   `&` で始まる文字参照が意図せず解釈されるのを避け、素朴なパーサでも安全なように、
 *   **`&` `<` `>` だけ**を先にエスケープしてから渡す（`"` は渡さない。二重エスケープになるため）。
 *   SEC-12 のテストで、属性・title から抜け出さず、元の文字列に戻ることを確かめている
 * - 非公開ユーザーと存在しないユーザーは**同一の**汎用メタ（呼び出し側が 404 にする）
 * - noindex 固定（`<meta name="robots" content="noindex">`）
 */
export interface OgpMeta {
	title: string;
	description: string;
	url: string;
	image: string;
}

const SITE_DESCRIPTION = "読んだ本を記録して、自分の図書館として公開できる読書記録サービス";

export function buildOgpMeta(profile: PublicProfile | null, origin: string): OgpMeta {
	const image = `${origin}/og/default.png`;
	if (profile === null) {
		// 汎用メタ。リクエストごとに変わる値（ユーザーネームなど）を入れない
		return { title: "libx", description: SITE_DESCRIPTION, url: `${origin}/`, image };
	}
	return {
		title: `${profile.displayName} の図書館 | libx`,
		description: `読了 ${profile.finishedCount} 冊、読書中 ${profile.readingCount} 冊`,
		url: `${origin}/users/${profile.username}`,
		image,
	};
}

/** 書き換える meta（index.html に置き場所が必要。scripts/verify-build.ts が存在を検査する）。 */
export function rewriteOgp(response: Response, meta: OgpMeta): Response {
	const content: Record<string, string> = {
		'meta[name="description"]': meta.description,
		'meta[name="robots"]': "noindex",
		'meta[property="og:type"]': "profile",
		'meta[property="og:title"]': meta.title,
		'meta[property="og:description"]': meta.description,
		'meta[property="og:url"]': meta.url,
		'meta[property="og:image"]': meta.image,
		'meta[name="twitter:card"]': "summary",
	};
	let rewriter = new HTMLRewriter().on("title", {
		element(element) {
			// 既定（html: false）はテキストとして扱われ、エスケープされる
			element.setInnerContent(meta.title);
		},
	});
	for (const [selector, value] of Object.entries(content)) {
		rewriter = rewriter.on(selector, {
			element(element) {
				element.setAttribute("content", escapeForAttribute(value));
			},
		});
	}
	return rewriter.transform(response);
}

/** `setAttribute` に渡す前のエスケープ（`&` `<` `>` のみ。`"` は HTMLRewriter がエスケープする）。 */
export function escapeForAttribute(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
