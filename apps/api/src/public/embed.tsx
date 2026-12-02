import type { EmbedQuery } from "@libx/shared";
import { authorsText, EMBED_CSS_PATH, safeCoverUrl, spineText, spineTone } from "@libx/shared";
import type { PublicProfile, PublicReadingRow } from "./publicQueries";

/**
 * 埋め込み用 HTML（architecture.md 6章）。`hono/jsx` でサーバーサイドに生成する（既定でエスケープ）。
 *
 * - **JavaScript を含めない**（`<script>` もイベント属性も書かない）
 * - スタイルは `/assets/embed.css` だけ（インラインスタイルを書かない。CSP は style-src 'self'）
 * - 手入力の文字列（題名・著者・表示名）はリンクにしない
 * - 読み終えた本（view=shelf）は、書影があっても出さず「背」を棚に並べる。厚さ・高さは全部同じ、色は出版社ごと
 *   （shared の spine.ts。画面と同じ決まり）。読んでいる本（view=reading）は表紙を見せる
 * - 書影は許可ホストの https だけ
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

/** 読み終えた本（shelf）の1冊。書影があっても出さず、背だけを棚に並べる（背の決まりは shared の spine.ts）。 */
function SpineItem({ row }: { row: PublicReadingRow }) {
	const text = spineText(row.title, row.authors);
	const tone = spineTone(row.isbn13);
	const authors = authorsText(row.authors);
	return (
		<li class="embed-item" title={authors !== "" ? `${row.title} ／ ${authors}` : row.title}>
			<span
				class={`embed-spine${text.latin ? " embed-spine-latin" : ""}${tone === null ? "" : ` tone-${tone}`}`}
				aria-hidden="true"
			>
				<span class="embed-spine-title">{text.title}</span>
				{text.author !== "" ? <span class="embed-spine-author">{text.author}</span> : null}
			</span>
			{/* 背には全文が入らないので、読み上げ用に題名・著者・読了日を置く */}
			<span class="embed-sr">
				{row.title}
				{authors !== "" ? `（${authors}）` : ""}
				{row.finishedOn !== null ? `、${row.finishedOn} 読了` : ""}
			</span>
		</li>
	);
}

/** 読んでいる本（reading）の1冊。表紙を見せる。書影が無い・許可ホスト外なら、同じ枠に出版社の色の面。 */
function CoverItem({ row, coverHosts }: { row: PublicReadingRow; coverHosts: readonly string[] }) {
	const cover = safeCoverUrl(row.coverUrl, coverHosts);
	const tone = spineTone(row.isbn13);
	return (
		<li class="embed-item">
			{cover !== undefined ? (
				<img
					class="embed-cover"
					src={cover}
					alt=""
					width="48"
					height="72"
					loading="lazy"
					decoding="async"
					referrerpolicy="no-referrer"
				/>
			) : (
				<span
					class={`embed-cover embed-cover-plain${tone === null ? "" : ` tone-${tone}`}`}
					aria-hidden="true"
				/>
			)}
			<span class="embed-text">
				<span class="embed-title">{row.title}</span>
				{row.authors.length > 0 ? (
					<span class="embed-authors">{authorsText(row.authors)}</span>
				) : null}
				{row.startedOn !== null ? <span class="embed-date">{row.startedOn} から</span> : null}
			</span>
		</li>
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
	const counts =
		query.view === "shelf"
			? `読了 ${profile.finishedCount} 冊`
			: `読書中 ${profile.readingCount} 冊`;
	return (
		<Document origin={origin} theme={query.theme} title={`${profile.displayName} の図書館 | libx`}>
			<main class={`embed embed-${query.view}`}>
				<header class="embed-header">
					<h1 class="embed-name">{profile.displayName}</h1>
					<p class="embed-counts">{counts}</p>
				</header>
				{rows.length === 0 ? (
					<p class="embed-empty">まだ本がありません。</p>
				) : (
					<ul class="embed-list">
						{rows.map((row) =>
							query.view === "shelf" ? (
								<SpineItem row={row} />
							) : (
								<CoverItem row={row} coverHosts={props.coverHosts} />
							),
						)}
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
