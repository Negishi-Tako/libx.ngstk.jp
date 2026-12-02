import type { PublicReading, ReadingStatus } from "@libx/shared";
import { authorsText, checkUsername } from "@libx/shared";
import { useState } from "react";
import { call, isApiError } from "../api/call";
import { useServices } from "../app/services";
import { BookCover } from "../components/BookFigure";
import { Dialog } from "../components/Dialog";
import type { ShelfItem } from "../components/Shelf";
import { Shelf, ShelfGroup, ShelfRule } from "../components/Shelf";
import { Button, ErrorNotice, Loading, Notice, PageHeader, Section } from "../components/ui";
import { formatDate, yearOf } from "../lib/dates";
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
		<div className="page page--narrow">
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
			<header className="page-head">
				<div>
					<h1 className="user-text">{user.display_name} の図書館</h1>
					<p className="page-head__lead small user-text">
						@{user.username} ・ 読了 {user.counts.finished} 冊
					</p>
				</div>
			</header>
			<PublicReadings username={user.username} status="reading" title="読んでいる本" />
			<PublicReadings username={user.username} status="finished" title="読み終えた本" />
		</div>
	);
}

/** 読了日の年ごとに分ける（API が読了日の新しい順に返すので、順序はそのまま使える）。 */
function groupByYear(
	readings: readonly PublicReading[],
): Array<{ year: string; items: PublicReading[] }> {
	const groups: Array<{ year: string; items: PublicReading[] }> = [];
	for (const reading of readings) {
		const year = yearOf(reading.finished_on) ?? "";
		const last = groups.at(-1);
		if (last && last.year === year) last.items.push(reading);
		else groups.push({ year, items: [reading] });
	}
	return groups;
}

/**
 * 公開されている記録の一覧。並べ方は本人の本棚と同じ決まり（読んでいる本は表紙、読み終えた本は背）。
 * 外部由来の文字列はリンクにしない。本を押すと、その本の情報をダイアログで開く。
 */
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

	const items = list.state.status === "ready" ? list.state.data.items : [];
	const toShelfItem = (reading: PublicReading, index: number): ShelfItem => ({
		key: `${index}-${reading.book.isbn13 ?? reading.book.title}`,
		title: reading.book.title,
		authors: reading.book.authors,
		isbn13: reading.book.isbn13,
		onSelect: () => setSelected(reading),
	});

	return (
		<Section title={title}>
			{list.state.status === "loading" ? <Loading /> : null}
			{list.state.status === "error" ? <ErrorNotice error={list.state.error} /> : null}
			{list.state.status === "ready" && items.length === 0 ? (
				<p className="muted small">
					{status === "finished"
						? "公開されている本は、まだありません。"
						: "公開されている読書中の本はありません。"}
				</p>
			) : null}
			{items.length > 0 && status === "reading" ? (
				<ul className="faces" aria-label={title}>
					{items.map(toShelfItem).map(({ key }, position) => {
						const reading = items[position];
						if (!reading) return null;
						return (
							<li key={key}>
								<button type="button" className="face" onClick={() => setSelected(reading)}>
									<BookCover
										title={reading.book.title}
										authors={reading.book.authors}
										coverUrl={reading.book.cover_url}
										isbn13={reading.book.isbn13}
									/>
									<span className="face__title">{reading.book.title}</span>
									<span className="face__meta">{authorsText(reading.book.authors)}</span>
								</button>
							</li>
						);
					})}
				</ul>
			) : null}
			{items.length > 0 && status === "finished" ? (
				<>
					{groupByYear(items).map((group) => (
						<ShelfGroup key={group.year} title={`${group.year}年`} count={group.items.length}>
							<Shelf label={`${group.year}年に読み終えた本`} items={group.items.map(toShelfItem)} />
						</ShelfGroup>
					))}
					<ShelfRule />
				</>
			) : null}
			<ErrorNotice error={more.error} />
			{list.state.status === "ready" && list.state.data.nextCursor ? (
				<div className="button-row">
					<Button pending={more.pending} onClick={() => void more.run()}>
						もっと見る
					</Button>
				</div>
			) : null}

			<Dialog open={selected !== null} title="本の情報" onClose={() => setSelected(null)}>
				{selected ? (
					<>
						<div className="book">
							<BookCover
								title={selected.book.title}
								authors={selected.book.authors}
								coverUrl={selected.book.cover_url}
								isbn13={selected.book.isbn13}
							/>
							<div className="book__text">
								<p className="book__title user-text">{selected.book.title}</p>
								{selected.book.authors.length > 0 ? (
									<p className="book__meta user-text">{authorsText(selected.book.authors)}</p>
								) : null}
								{selected.book.publisher !== "" ? (
									<p className="book__meta user-text">{selected.book.publisher}</p>
								) : null}
								<p className="book__meta">
									{selected.status === "reading"
										? `${formatDate(selected.started_on)} から読書中`
										: `${formatDate(selected.finished_on)} 読了`}
								</p>
							</div>
						</div>
						<div className="dialog__actions">
							<Button onClick={() => setSelected(null)}>閉じる</Button>
						</div>
					</>
				) : null}
			</Dialog>
		</Section>
	);
}
