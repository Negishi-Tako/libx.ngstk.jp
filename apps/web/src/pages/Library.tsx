import type { Reading } from "@libx/shared";
import { useState } from "react";
import { call } from "../api/call";
import { useApi } from "../app/services";
import { useMe } from "../auth/session";
import { BookFigure } from "../components/BookFigure";
import { LockIcon, PlusIcon } from "../components/icons";
import type { ShelfItem } from "../components/Shelf";
import { EmptyShelf, Shelf } from "../components/Shelf";
import { Button, buttonClass, ErrorNotice, Loading, Notice } from "../components/ui";
import { authorsText } from "../lib/book-look";
import { formatDate, yearOf } from "../lib/dates";
import { useAction, useDocumentTitle, useLoad } from "../lib/hooks";
import { Link } from "../router/router";

const PAGE_SIZE = 100;

interface FinishedPage {
	items: Reading[];
	nextCursor: string | null;
}

/** 読了日の年ごとに分ける（新しい年が先。API が読了日の新しい順に返すので、順序はそのまま使える）。 */
export function groupByYear(
	readings: readonly Reading[],
): Array<{ year: string; items: Reading[] }> {
	const groups: Array<{ year: string; items: Reading[] }> = [];
	for (const reading of readings) {
		const year = yearOf(reading.finished_on) ?? "";
		const last = groups.at(-1);
		if (last && last.year === year) last.items.push(reading);
		else groups.push({ year, items: [reading] });
	}
	return groups;
}

function toShelfItem(reading: Reading): ShelfItem {
	return {
		key: reading.id,
		title: reading.book.title,
		authors: reading.book.authors,
		coverUrl: reading.book.cover_url,
		isPrivate: reading.visibility === "private",
		to: `/readings/${reading.id}`,
	};
}

function ReadingNow({ readings }: { readings: readonly Reading[] }) {
	if (readings.length === 0) {
		return (
			<p className="muted">
				いま読んでいる本はありません。<Link to="/add">本を追加</Link>
				して、読み始めた本を記録しましょう。
			</p>
		);
	}
	return (
		<ul className="reading-list">
			{readings.map((reading) => (
				<li key={reading.id}>
					<Link className="reading-card" to={`/readings/${reading.id}`}>
						<span className="reading-card__figure">
							<BookFigure
								title={reading.book.title}
								authors={reading.book.authors}
								coverUrl={reading.book.cover_url}
							/>
						</span>
						<span className="reading-card__text">
							<span className="reading-card__title">{reading.book.title}</span>
							{reading.book.authors.length > 0 ? (
								<span className="reading-card__authors">{authorsText(reading.book.authors)}</span>
							) : null}
							<span className="reading-card__meta">
								{formatDate(reading.started_on)} から
								{reading.visibility === "private" ? (
									<span className="tag">
										<LockIcon />
										非公開
									</span>
								) : null}
							</span>
						</span>
					</Link>
				</li>
			))}
		</ul>
	);
}

export function Library() {
	const me = useMe();
	useDocumentTitle("本棚");
	const v1 = useApi();

	const reading = useLoad(
		() => call(v1.me.readings.$get({ query: { status: "reading", limit: String(PAGE_SIZE) } })),
		"reading",
	);
	const finished = useLoad<FinishedPage>(async () => {
		const page = await call(
			v1.me.readings.$get({ query: { status: "finished", limit: String(PAGE_SIZE) } }),
		);
		return { items: page.items, nextCursor: page.next_cursor };
	}, "finished");

	const [moreError, setMoreError] = useState<unknown>(null);
	const more = useAction(async () => {
		if (finished.state.status !== "ready" || !finished.state.data.nextCursor) return;
		setMoreError(null);
		try {
			const page = await call(
				v1.me.readings.$get({
					query: {
						status: "finished",
						limit: String(PAGE_SIZE),
						cursor: finished.state.data.nextCursor,
					},
				}),
			);
			finished.setData((current) => ({
				items: [...current.items, ...page.items],
				nextCursor: page.next_cursor,
			}));
		} catch (error) {
			setMoreError(error);
		}
	});

	return (
		<div className="library">
			<header className="library__header">
				<div>
					<h1 className="library__title">{me.display_name} の図書館</h1>
					<p className="library__meta">
						<span>@{me.username}</span>
						<span>読了 {me.counts.finished} 冊</span>
						<span>読書中 {me.counts.reading} 冊</span>
						<span className="tag">
							{me.profile_visibility === "public" ? (
								"公開中"
							) : (
								<>
									<LockIcon />
									非公開
								</>
							)}
						</span>
					</p>
				</div>
				<div className="button-row">
					<Link className={buttonClass("primary")} to="/add">
						<PlusIcon />
						本を追加
					</Link>
					{me.profile_visibility === "public" ? (
						<Link className={buttonClass("secondary")} to={`/users/${me.username}`}>
							公開ページを見る
						</Link>
					) : null}
				</div>
			</header>

			{me.passkey_count < 2 ? (
				<Notice tone="info">
					<p>
						パスキーが1つだけです。端末の紛失に備えて、
						<Link to="/settings#passkeys">設定</Link>
						でもう1つ追加しておくと安心です。
					</p>
				</Notice>
			) : null}

			<section className="library__section" aria-labelledby="reading-now">
				<h2 className="section-title" id="reading-now">
					いま読んでいる本
				</h2>
				{reading.state.status === "loading" ? <Loading /> : null}
				{reading.state.status === "error" ? <ErrorNotice error={reading.state.error} /> : null}
				{reading.state.status === "ready" ? (
					<ReadingNow readings={reading.state.data.items} />
				) : null}
			</section>

			<section className="library__section" aria-labelledby="finished-shelf">
				<h2 className="section-title" id="finished-shelf">
					読み終えた本
				</h2>
				{finished.state.status === "loading" ? <Loading /> : null}
				{finished.state.status === "error" ? <ErrorNotice error={finished.state.error} /> : null}
				{finished.state.status === "ready" ? (
					finished.state.data.items.length === 0 ? (
						<EmptyShelf>
							<p>まだ棚は空です。読み終えた本が、ここに並びます。</p>
							<Link className={buttonClass("secondary")} to="/add">
								最初の1冊を追加する
							</Link>
						</EmptyShelf>
					) : (
						<>
							{groupByYear(finished.state.data.items).map((group) => (
								<Shelf
									key={group.year}
									label={`${group.year}年に読み終えた本`}
									plate={
										<>
											<span className="plate__year">{group.year}年</span>
											<span className="plate__count">{group.items.length} 冊</span>
										</>
									}
									items={group.items.map(toShelfItem)}
								/>
							))}
							<ErrorNotice error={moreError} />
							{finished.state.data.nextCursor ? (
								<div className="button-row button-row--center">
									<Button pending={more.pending} onClick={() => void more.run()}>
										もっと前の本を見る
									</Button>
								</div>
							) : null}
						</>
					)
				) : null}
			</section>
		</div>
	);
}
