import type { Book, BookCandidate } from "@libx/shared";
import { checkBookAuthor, checkBookTitle, graphemes, LIMITS, normalizeIsbn } from "@libx/shared";
import type { FormEvent } from "react";
import { useState } from "react";
import { call, isApiError } from "../api/call";
import { useApi } from "../app/services";
import { useSession } from "../auth/session";
import { BookFigure } from "../components/BookFigure";
import type { ReadingFormValue } from "../components/ReadingForm";
import { ReadingForm } from "../components/ReadingForm";
import { Button, ErrorNotice, Notice, PageHeader, TextField } from "../components/ui";
import { authorsText } from "../lib/book-look";
import { useAction, useDocumentTitle } from "../lib/hooks";
import { bookAuthorMessage, bookTitleMessage } from "../lib/messages";
import { useNavigate } from "../router/router";

type Mode = "search" | "isbn" | "manual";

/**
 * 選んだ本。カタログの本（ISBN で取得済み）か、まだ作っていない手入力の本。
 * 手入力の本は、記録を登録するときに初めて作る（選んだだけ・入力しただけでは作らない。
 * 使われない本が上限と1日の回数を消費しないように）。
 */
type Selection =
	| { kind: "book"; book: Book }
	| { kind: "draft"; title: string; authors: string[]; publisher: string; published_on: string };

const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
	{ value: "search", label: "題名・著者で探す" },
	{ value: "isbn", label: "ISBN で探す" },
	{ value: "manual", label: "手で入力する" },
];

function clip(value: string, max: number): string {
	return graphemes(value.trim()).slice(0, max).join("");
}

/** 「、」「,」「，」区切りの入力を著者の配列にする。 */
export function parseAuthors(raw: string): string[] {
	return raw
		.split(/[、,，\n]/)
		.map((author) => author.trim())
		.filter((author) => author !== "");
}

function BookSummary({
	book,
}: {
	book: Pick<Book, "title" | "authors" | "publisher" | "published_on" | "isbn13" | "cover_url">;
}) {
	const details = [book.publisher, book.published_on].filter((part) => part !== "").join(" ・ ");
	return (
		<div className="book-summary">
			<span className="book-summary__figure">
				<BookFigure title={book.title} authors={book.authors} coverUrl={book.cover_url} />
			</span>
			<div className="book-summary__text">
				<p className="book-summary__title">{book.title}</p>
				{book.authors.length > 0 ? (
					<p className="book-summary__authors">{authorsText(book.authors)}</p>
				) : null}
				{details !== "" ? <p className="book-summary__meta">{details}</p> : null}
				<p className="book-summary__meta">{book.isbn13 ? `ISBN ${book.isbn13}` : "ISBN なし"}</p>
			</div>
		</div>
	);
}

function SearchPanel({ onPick }: { onPick: (selection: Selection) => void }) {
	const v1 = useApi();
	const [query, setQuery] = useState("");
	const [result, setResult] = useState<{
		query: string;
		page: number;
		items: BookCandidate[];
		nextPage: number | undefined;
	} | null>(null);
	const [pickingKey, setPickingKey] = useState<string | null>(null);

	const search = useAction(async (q: string, page: number) => {
		const body = await call(v1.books.search.$get({ query: { q, page: String(page) } }));
		setResult({ query: q, page, items: body.items, nextPage: body.next_page });
	});

	// ISBN のある候補は ISBN で取得する。無い候補は題名と著者を引き継ぎ、記録の登録時に手入力の本として作る
	const pick = useAction(async (candidate: BookCandidate, key: string) => {
		if (!candidate.isbn13) {
			onPick({
				kind: "draft",
				title: clip(candidate.title, LIMITS.bookTitleMax),
				authors: candidate.authors
					.map((author) => clip(author, LIMITS.bookAuthorMax))
					.filter((author) => author !== "")
					.slice(0, LIMITS.bookAuthorsMax),
				publisher: candidate.publisher,
				published_on: candidate.published_on,
			});
			return;
		}
		setPickingKey(key);
		try {
			const book = await call(v1.books.lookup.$get({ query: { isbn: candidate.isbn13 } }));
			onPick({ kind: "book", book });
		} finally {
			setPickingKey(null);
		}
	});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		const q = query.trim();
		if (q !== "") void search.run(q, 1);
	};

	return (
		<div className="stack">
			<search>
				<form className="search-form" onSubmit={submit}>
					<TextField
						label="題名または著者"
						name="q"
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						maxLength={LIMITS.searchQueryMax}
						required
					/>
					<Button
						type="submit"
						variant="primary"
						pending={search.pending}
						disabled={query.trim() === ""}
					>
						探す
					</Button>
				</form>
			</search>
			<ErrorNotice error={search.error} />
			<ErrorNotice error={pick.error} />
			{result ? (
				<section aria-label="検索結果" aria-busy={search.pending}>
					<p className="muted" role="status">
						{result.items.length === 0
							? `「${result.query}」に一致する本は見つかりませんでした。ISBN で探すか、手で入力してください。`
							: `「${result.query}」の検索結果（${result.page} ページ目）`}
					</p>
					<ul className="candidate-list">
						{result.items.map((candidate, index) => {
							const key = `${result.page}-${index}`;
							return (
								<li className="candidate" key={key}>
									<BookSummary book={candidate} />
									<div className="candidate__action">
										{candidate.isbn13 ? null : (
											<p className="field__hint">ISBN の無い本は、手入力の本として登録されます。</p>
										)}
										<Button
											small
											pending={pick.pending && pickingKey === key}
											disabled={pick.pending}
											onClick={() => void pick.run(candidate, key)}
										>
											この本を選ぶ
											<span className="visually-hidden">（{candidate.title}）</span>
										</Button>
									</div>
								</li>
							);
						})}
					</ul>
					<div className="button-row">
						{result.page > 1 ? (
							<Button
								pending={search.pending}
								onClick={() => void search.run(result.query, result.page - 1)}
							>
								前の候補
							</Button>
						) : null}
						{result.nextPage ? (
							<Button
								pending={search.pending}
								onClick={() => void search.run(result.query, result.nextPage ?? 1)}
							>
								次の候補
							</Button>
						) : null}
					</div>
				</section>
			) : null}
		</div>
	);
}

function IsbnPanel({ onPick }: { onPick: (selection: Selection) => void }) {
	const v1 = useApi();
	const [raw, setRaw] = useState("");
	const [touched, setTouched] = useState(false);
	const isbn = normalizeIsbn(raw);

	const lookup = useAction(async () => {
		if (!isbn) return;
		onPick({ kind: "book", book: await call(v1.books.lookup.$get({ query: { isbn } })) });
	});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setTouched(true);
		if (isbn) void lookup.run();
	};

	const notFound = isApiError(lookup.error, "not_found");
	return (
		<form className="form" onSubmit={submit} noValidate>
			<TextField
				label="ISBN"
				name="isbn"
				inputMode="numeric"
				value={raw}
				onChange={(event) => setRaw(event.target.value)}
				maxLength={32}
				required
				hint="本の裏表紙や奥付にある 13 桁（または 10 桁）の番号。ハイフンはあっても無くても構いません。"
				error={
					touched && !isbn
						? "ISBN の形式が正しくありません（桁数や数字を確かめてください）"
						: undefined
				}
			/>
			{notFound ? (
				<Notice tone="warning" role="alert">
					<p>この ISBN の本は見つかりませんでした。「手で入力する」から登録できます。</p>
				</Notice>
			) : (
				<ErrorNotice error={lookup.error} />
			)}
			<div className="button-row">
				<Button type="submit" variant="primary" pending={lookup.pending}>
					探す
				</Button>
			</div>
		</form>
	);
}

function ManualPanel({ onPick }: { onPick: (selection: Selection) => void }) {
	const [title, setTitle] = useState("");
	const [authorsRaw, setAuthorsRaw] = useState("");
	const [touched, setTouched] = useState(false);

	const titleCheck = checkBookTitle(title);
	const authors = parseAuthors(authorsRaw);
	const authorProblem =
		authors.length > LIMITS.bookAuthorsMax
			? `著者は ${LIMITS.bookAuthorsMax} 人までです`
			: authors
					.map((author) => checkBookAuthor(author))
					.map((check) => (check.ok ? null : bookAuthorMessage(check.reason)))
					.find((message) => message !== null);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setTouched(true);
		if (!titleCheck.ok || authorProblem) return;
		onPick({ kind: "draft", title: titleCheck.value, authors, publisher: "", published_on: "" });
	};

	return (
		<form className="form" onSubmit={submit} noValidate>
			<TextField
				label="題名"
				name="title"
				value={title}
				onChange={(event) => setTitle(event.target.value)}
				maxLength={1000}
				required
				error={touched && !titleCheck.ok ? bookTitleMessage(titleCheck.reason) : undefined}
			/>
			<TextField
				label="著者（任意）"
				name="authors"
				value={authorsRaw}
				onChange={(event) => setAuthorsRaw(event.target.value)}
				maxLength={1500}
				hint="複数いるときは「、」で区切ってください。"
				error={authorProblem ?? undefined}
			/>
			<p className="field__hint">
				手で入力した本は、あなただけが使えます。書影は付かず、題名から作った背表紙で棚に並びます。
			</p>
			<div className="button-row">
				<Button type="submit" variant="primary">
					この内容で進む
				</Button>
			</div>
		</form>
	);
}

export function AddBook() {
	useDocumentTitle("本を追加");
	const v1 = useApi();
	const { refresh } = useSession();
	const navigate = useNavigate();
	const [mode, setMode] = useState<Mode>("search");
	const [selection, setSelection] = useState<Selection | null>(null);

	const register = useAction(async (value: ReadingFormValue) => {
		if (!selection) return;
		let book: Book;
		if (selection.kind === "book") {
			book = selection.book;
		} else {
			book = await call(
				v1.books.$post({ json: { title: selection.title, authors: selection.authors } }),
			);
			// 記録の登録に失敗してやり直すときに、同じ本をもう一度作らない
			setSelection({ kind: "book", book });
		}
		const reading = await call(v1.me.readings.$post({ json: { book_id: book.id, ...value } }));
		void refresh();
		navigate(`/readings/${reading.id}`, {
			state: { registered: value.status === "reading" ? "started" : "finished" },
		});
	});

	const summary =
		selection === null ? null : selection.kind === "book" ? selection.book : selection;
	const selected =
		selection && summary ? (
			<div className="narrow">
				<PageHeader title="本を追加" lead="読み始めた日や読み終えた日を記録します。" />
				<div className="panel">
					<BookSummary book={summary} />
					{selection.kind === "draft" ? (
						<p className="field__hint">
							この本は、記録を登録するときに手入力の本として作られます（あなただけが使えます）。
						</p>
					) : null}
					<div className="button-row">
						<Button
							variant="quiet"
							small
							onClick={() => {
								setSelection(null);
								register.clearError();
							}}
						>
							別の本を選ぶ
						</Button>
					</div>
				</div>
				<ReadingForm
					onSubmit={(value) => void register.run(value)}
					pending={register.pending}
					error={register.error}
				/>
			</div>
		) : null;

	// 本を選んだ後も、選ぶ画面（検索結果など）は隠すだけにして、「別の本を選ぶ」で元の状態に戻れるようにする
	return (
		<>
			{selected}
			<div className="narrow narrow--wide" hidden={selection !== null}>
				<PageHeader title="本を追加" lead="まず、本を選びます。" />
				<fieldset className="segmented">
					<legend className="visually-hidden">本の探し方</legend>
					{MODES.map((option) => (
						<button
							key={option.value}
							type="button"
							className="segmented__button"
							aria-pressed={mode === option.value}
							onClick={() => setMode(option.value)}
						>
							{option.label}
						</button>
					))}
				</fieldset>
				{mode === "search" ? <SearchPanel onPick={setSelection} /> : null}
				{mode === "isbn" ? <IsbnPanel onPick={setSelection} /> : null}
				{mode === "manual" ? <ManualPanel onPick={setSelection} /> : null}
			</div>
		</>
	);
}
