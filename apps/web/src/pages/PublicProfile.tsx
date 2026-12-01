import type { PublicReading, ReadingStatus } from "@libx/shared";
import { checkUsername } from "@libx/shared";
import { useState } from "react";
import { call, isApiError } from "../api/call";
import { useServices } from "../app/services";
import { BookFigure } from "../components/BookFigure";
import { Dialog } from "../components/Dialog";
import type { ShelfItem } from "../components/Shelf";
import { EmptyShelf, Shelf } from "../components/Shelf";
import { Button, ErrorNotice, Loading, Notice, PageHeader } from "../components/ui";
import { authorsText } from "../lib/book-look";
import { formatDate } from "../lib/dates";
import { useAction, useDocumentTitle, useLoad } from "../lib/hooks";
import { Link } from "../router/router";

const PAGE_SIZE = 100;

interface Page {
	items: PublicReading[];
	nextCursor: string | null;
}

/** 非公開・不存在・形の合わないユーザーネームに共通の表示（区別できない）。 */
export function PublicProfileUnavailable({ error }: { error?: unknown }) {
	useDocumentTitle("図書館");
	const hidden =
		error === undefined || isApiError(error, "not_found") || isApiError(error, "validation_failed");
	return (
		<div className="narrow">
			<PageHeader title="この図書館は表示できません" />
			{hidden ? (
				<Notice tone="info">
					<p>図書館が非公開になっているか、存在しません。</p>
				</Notice>
			) : (
				<ErrorNotice error={error} />
			)}
			<p>
				<Link to="/">libx のトップへ</Link>
			</p>
		</div>
	);
}

/**
 * 公開ページ（`/users/{username}`）。公開 API だけを使う。
 * 本人が見ても、ログインしていない第三者とまったく同じ内容になる（Cookie は公開 API に効かない）。
 * 非公開と不存在は区別できない（どちらも同じ「表示できません」）。
 *
 * `username` は URL 由来の値。ユーザーネームの規則に合わないものは、API を呼ばずに
 * 「表示できません」にする（API のパスに入れる値は、呼ぶ前に形を確かめる）。
 */
export function PublicProfile({ username }: { username: string }) {
	const checked = checkUsername(username);
	if (!checked.ok) return <PublicProfileUnavailable />;
	return <PublicProfileView key={checked.username} username={checked.username} />;
}

function PublicProfileView({ username }: { username: string }) {
	const { api } = useServices();
	const users = api.api.v1.public.users;
	const profile = useLoad(() => call(users[":username"].$get({ param: { username } })), username);

	useDocumentTitle(
		profile.state.status === "ready" ? `${profile.state.data.display_name} の図書館` : "図書館",
	);

	if (profile.state.status === "loading") return <Loading />;
	if (profile.state.status === "error") {
		return <PublicProfileUnavailable error={profile.state.error} />;
	}

	const user = profile.state.data;
	return (
		<div className="library">
			<header className="library__header">
				<div>
					<h1 className="library__title">{user.display_name} の図書館</h1>
					<p className="library__meta">
						<span>@{user.username}</span>
						<span>読了 {user.counts.finished} 冊</span>
						<span>読書中 {user.counts.reading} 冊</span>
					</p>
				</div>
			</header>
			<PublicReadings username={user.username} status="reading" title="いま読んでいる本" />
			<PublicReadings username={user.username} status="finished" title="読み終えた本" />
		</div>
	);
}

function PublicReadings({
	username,
	status,
	title,
}: {
	username: string;
	status: ReadingStatus;
	title: string;
}) {
	const { api } = useServices();
	const readings = api.api.v1.public.users[":username"].readings;
	const [selected, setSelected] = useState<PublicReading | null>(null);

	const list = useLoad<Page>(async () => {
		const page = await call(
			readings.$get({ param: { username }, query: { status, limit: String(PAGE_SIZE) } }),
		);
		return { items: page.items, nextCursor: page.next_cursor };
	}, `${username}:${status}`);

	const more = useAction(async () => {
		if (list.state.status !== "ready" || !list.state.data.nextCursor) return;
		const page = await call(
			readings.$get({
				param: { username },
				query: { status, limit: String(PAGE_SIZE), cursor: list.state.data.nextCursor },
			}),
		);
		list.setData((current) => ({
			items: [...current.items, ...page.items],
			nextCursor: page.next_cursor,
		}));
	});

	const headingId = `public-${status}`;
	const items: ShelfItem[] =
		list.state.status === "ready"
			? list.state.data.items.map((reading, index) => ({
					key: `${index}-${reading.book.isbn13 ?? reading.book.title}`,
					title: reading.book.title,
					authors: reading.book.authors,
					coverUrl: reading.book.cover_url,
					onSelect: () => setSelected(reading),
				}))
			: [];

	return (
		<section className="library__section" aria-labelledby={headingId}>
			<h2 className="section-title" id={headingId}>
				{title}
			</h2>
			{list.state.status === "loading" ? <Loading /> : null}
			{list.state.status === "error" ? <ErrorNotice error={list.state.error} /> : null}
			{list.state.status === "ready" ? (
				items.length === 0 ? (
					status === "finished" ? (
						<EmptyShelf>
							<p>公開されている本は、まだありません。</p>
						</EmptyShelf>
					) : (
						<p className="muted">公開されている読書中の本はありません。</p>
					)
				) : (
					<Shelf label={title} items={items} />
				)
			) : null}
			<ErrorNotice error={more.error} />
			{list.state.status === "ready" && list.state.data.nextCursor ? (
				<div className="button-row button-row--center">
					<Button pending={more.pending} onClick={() => void more.run()}>
						もっと見る
					</Button>
				</div>
			) : null}

			<Dialog open={selected !== null} title="本の情報" onClose={() => setSelected(null)}>
				{selected ? (
					<>
						<div className="book-summary">
							<span className="book-summary__figure">
								<BookFigure
									title={selected.book.title}
									authors={selected.book.authors}
									coverUrl={selected.book.cover_url}
								/>
							</span>
							<div className="book-summary__text">
								<p className="book-summary__title">{selected.book.title}</p>
								{selected.book.authors.length > 0 ? (
									<p className="book-summary__authors">{authorsText(selected.book.authors)}</p>
								) : null}
								{selected.book.publisher !== "" ? (
									<p className="book-summary__meta">{selected.book.publisher}</p>
								) : null}
								{selected.book.isbn13 ? (
									<p className="book-summary__meta">ISBN {selected.book.isbn13}</p>
								) : null}
								<dl className="facts">
									{selected.started_on ? (
										<div>
											<dt>読み始めた日</dt>
											<dd>{formatDate(selected.started_on)}</dd>
										</div>
									) : null}
									{selected.finished_on ? (
										<div>
											<dt>読み終えた日</dt>
											<dd>{formatDate(selected.finished_on)}</dd>
										</div>
									) : null}
								</dl>
							</div>
						</div>
						<div className="dialog__actions">
							<Button onClick={() => setSelected(null)}>閉じる</Button>
						</div>
					</>
				) : null}
			</Dialog>
		</section>
	);
}
