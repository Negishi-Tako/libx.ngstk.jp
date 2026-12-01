import type { EmbedQuery } from "@libx/shared";
import { EMBED_CSS_PATH, safeCoverUrl } from "@libx/shared";
import type { PublicProfile, PublicReadingRow } from "./publicQueries";

/**
 * 埋め込み用 HTML（architecture.md 6章）。`hono/jsx` でサーバーサイドに生成する（既定でエスケープ）。
 *
 * - **JavaScript を含めない**（`<script>` もイベント属性も書かない）
 * - スタイルは `/assets/embed.css` だけ（インラインスタイルを書かない。CSP は style-src 'self'）
 * - 手入力の文字列（題名・著者・表示名）はリンクにしない
 * - 書影は許可ホストの https だけ。無い本は背表紙のデザイン（題名を縦に出す）
 * - 寸法は packages/shared/src/embed.ts の EMBED_LAYOUT と対応している
 */
interface Shell {
	origin: string;
	theme: EmbedQuery["theme"];
	title: string;
}

function Document(props: Shell & { children?: unknown }) {
	return (
		<html lang="ja" class={`theme-${props.theme}`}>
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="robots" content="noindex" />
				<meta name="referrer" content="no-referrer" />
				<title>{props.title}</title>
				<link rel="stylesheet" href={EMBED_CSS_PATH} />
			</head>
			<body>{props.children}</body>
		</html>
	);
}

function Footer({ origin, href }: { origin: string; href: string }) {
	return (
		<footer class="embed-footer">
			<a href={href} target="_blank" rel="noopener noreferrer">
				libx で見る
			</a>
			<span class="embed-footer-links">
				<a href={`${origin}/terms`} target="_blank" rel="noopener noreferrer">
					利用規約
				</a>
				<a href={`${origin}/privacy`} target="_blank" rel="noopener noreferrer">
					プライバシー
				</a>
			</span>
		</footer>
	);
}

function Cover({ row, coverHosts }: { row: PublicReadingRow; coverHosts: readonly string[] }) {
	const cover = safeCoverUrl(row.coverUrl, coverHosts);
	if (cover !== undefined) {
		return (
			<img
				class="embed-cover"
				src={cover}
				alt=""
				width="96"
				height="136"
				loading="lazy"
				decoding="async"
				referrerpolicy="no-referrer"
			/>
		);
	}
	return (
		<span class="embed-cover embed-spine" aria-hidden="true">
			<span class="embed-spine-title">{row.title}</span>
		</span>
	);
}

export function EmbedPage(props: {
	origin: string;
	query: EmbedQuery;
	profile: PublicProfile;
	rows: PublicReadingRow[];
	coverHosts: readonly string[];
}) {
	const { profile, query, rows, origin } = props;
	const profileUrl = `${origin}/users/${profile.username}`;
	const heading = query.view === "shelf" ? "読んだ本" : "読んでいる本";
	return (
		<Document origin={origin} theme={query.theme} title={`${profile.displayName} の図書館 | libx`}>
			<main class={`embed embed-${query.view}`}>
				<header class="embed-header">
					<h1 class="embed-name">{profile.displayName}</h1>
					<p class="embed-counts">
						{heading}（読了 {profile.finishedCount} 冊・読書中 {profile.readingCount} 冊）
					</p>
				</header>
				{rows.length === 0 ? (
					<p class="embed-empty">まだ本がありません。</p>
				) : (
					<ul class="embed-list">
						{rows.map((row) => (
							<li class="embed-item">
								<Cover row={row} coverHosts={props.coverHosts} />
								<span class="embed-text">
									<span class="embed-title">{row.title}</span>
									{row.authors.length > 0 ? (
										<span class="embed-authors">{row.authors.join("、")}</span>
									) : null}
									{query.view === "reading" && row.startedOn !== null ? (
										<span class="embed-date">{row.startedOn} から</span>
									) : null}
									{query.view === "shelf" && row.finishedOn !== null ? (
										<span class="embed-date">{row.finishedOn} 読了</span>
									) : null}
								</span>
							</li>
						))}
					</ul>
				)}
				<Footer origin={origin} href={profileUrl} />
			</main>
		</Document>
	);
}

/** 非公開・不存在のときの固定の HTML。リクエストごとに変わる値（ユーザーネーム、テーマ以外）を入れない。 */
export function EmbedUnavailable({ origin }: { origin: string }) {
	return (
		<Document origin={origin} theme="light" title="libx">
			<main class="embed embed-unavailable">
				<p class="embed-empty">この図書館は表示できません。</p>
				<Footer origin={origin} href={`${origin}/`} />
			</main>
		</Document>
	);
}
