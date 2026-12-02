import type { Reading } from "@libx/shared";
import { authorsText } from "@libx/shared";
import { call } from "../api/call";
import { useApi } from "../app/services";
import { useMe } from "../auth/session";
import { BookCover } from "../components/BookFigure";
import { LockIcon, PlusIcon } from "../components/icons";
import type { ShelfItem } from "../components/Shelf";
import { Shelf, ShelfGroup, ShelfRule } from "../components/Shelf";
import { Button, buttonClass, ErrorNotice, Section } from "../components/ui";
import { formatDateShort, yearOf } from "../lib/dates";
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
		isbn13: reading.book.isbn13,
		isPrivate: reading.visibility === "private",
		to: `/readings/${reading.id}`,
	};
}

/** 読み込み中の見た目（表紙や背の形をした場所取り）。 */
function FacesSkeleton() {
	return (
		<div className="faces" aria-hidden="true">
			<span className="cover skeleton" />
			<span className="cover skeleton" />
		</div>
	);
}

function ShelfSkeleton() {
	return (
		<div className="shelf" aria-hidden="true">
			{["a", "b", "c", "d", "e", "f"].map((key) => (
				<span className="spine skeleton" key={key} />
			))}
		</div>
	);
}

/** 読んでいる本。表紙を見せて並べる。 */
function ReadingNow({ readings }: { readings: readonly Reading[] }) {
	if (readings.length === 0) {
		return <p className="muted small">いま読んでいる本はありません。</p>;
	}
	return (
		<ul className="faces">
			{readings.map((reading) => (
				<li key={reading.id}>
					<Link className="face" to={`/readings/${reading.id}`}>
						<BookCover
							title={reading.book.title}
							authors={reading.book.authors}
							coverUrl={reading.book.cover_url}
							isbn13={reading.book.isbn13}
						/>
						<span className="face__title">{reading.book.title}</span>
						<span className="face__meta">
							{reading.book.authors.length > 0 ? authorsText(reading.book.authors) : ""}
						</span>
						<span className="face__meta">
							{reading.visibility === "private" ? (
								<>
									<LockIcon />
									<span className="visually-hidden">非公開、</span>{" "}
								</>
							) : null}
							{formatDateShort(reading.started_on)}〜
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

	const more = useAction(async () => {
		if (finished.state.status !== "ready" || !finished.state.data.nextCursor) return;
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
	});

	const loading = reading.state.status === "loading" || finished.state.status === "loading";
	const empty =
		reading.state.status === "ready" &&
		finished.state.status === "ready" &&
		reading.state.data.items.length === 0 &&
		finished.state.data.items.length === 0;

	return (
		<div className="library">
			<header className="page-head">
				<h1 className="user-text">{me.display_name} の図書館</h1>
				<div className="button-row">
					{me.profile_visibility === "public" ? (
						<Link className={buttonClass("quiet")} to={`/users/${me.username}`}>
							公開ページ
						</Link>
					) : (
						<span className="muted small">非公開</span>
					)}
					<Link className={buttonClass("primary")} to="/add">
						<PlusIcon />
						本を追加
					</Link>
				</div>
			</header>

			<p className="visually-hidden" role="status">
				{loading ? "本棚を読み込んでいます" : ""}
			</p>

			{empty ? (
				<div className="stack">
					<p>まだ本がありません。読み始めた本や、読み終えた本を追加すると、ここに並びます。</p>
					<Link className={buttonClass("secondary")} to="/add">
						最初の1冊を追加する
					</Link>
				</div>
			) : (
				<>
					<Section title="読んでいる本">
						{reading.state.status === "loading" ? <FacesSkeleton /> : null}
						{reading.state.status === "error" ? <ErrorNotice error={reading.state.error} /> : null}
						{reading.state.status === "ready" ? (
							<ReadingNow readings={reading.state.data.items} />
						) : null}
					</Section>

					<Section title="読み終えた本">
						{finished.state.status === "loading" ? <ShelfSkeleton /> : null}
						{finished.state.status === "error" ? (
							<ErrorNotice error={finished.state.error} />
						) : null}
						{finished.state.status === "ready" ? (
							finished.state.data.items.length === 0 ? (
								<p className="muted small">読み終えた本は、背を向けてここに並びます。</p>
							) : (
								<>
									{groupByYear(finished.state.data.items).map((group) => (
										<ShelfGroup
											key={group.year}
											title={`${group.year}年`}
											count={group.items.length}
										>
											<Shelf
												label={`${group.year}年に読み終えた本`}
												items={group.items.map(toShelfItem)}
											/>
										</ShelfGroup>
									))}
									<ErrorNotice error={more.error} />
									{finished.state.data.nextCursor ? (
										<div className="button-row">
											<Button pending={more.pending} onClick={() => void more.run()}>
												もっと前の本を見る
											</Button>
										</div>
									) : null}
									<ShelfRule />
								</>
							)
						) : null}
					</Section>
				</>
			)}
		</div>
	);
}
