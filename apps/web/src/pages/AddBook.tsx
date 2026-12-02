import type { Book, BookCandidate } from "@libx/shared";
import {
	authorsText,
	checkBookAuthor,
	checkBookTitle,
	graphemes,
	LIMITS,
	normalizeIsbn,
} from "@libx/shared";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { call, errorMessage, isApiError } from "../api/call";
import { useApi } from "../app/services";
import { useSession } from "../auth/session";
import { BookCover } from "../components/BookFigure";
import type { ReadingFormValue } from "../components/ReadingForm";
import { ReadingForm } from "../components/ReadingForm";
import { Button, ErrorNotice, Notice, PageHeader, TextField } from "../components/ui";
import { useAction, useDocumentTitle } from "../lib/hooks";
import { bookAuthorMessage, bookTitleMessage } from "../lib/messages";
import { useNavigate } from "../router/router";

type Mode = "search" | "isbn" | "manual";

const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
	{ value: "search", label: "題名で探す" },
	{ value: "isbn", label: "ISBN で探す" },
	{ value: "manual", label: "手で入力する" },
];

/**
 * 選んだ本。カタログの本（ISBN で取得済み）か、まだ作っていない手入力の本。
 * 手入力の本は、記録を登録するときに初めて作る（選んだだけ・入力しただけでは作らない。
 * 使われない本が上限と1日の回数を消費しないように）。
 */
type Selection = { kind: "book"; book: Book } | { kind: "draft"; title: string; authors: string[] };

/** 検索の状態。本を選んで戻ってきても残るよう、画面全体（AddBook）で持つ。 */
interface SearchResult {
	query: string;
	page: number;
	items: BookCandidate[];
	nextPage: number | undefined;
}

/** 読み込みが数秒たっても終わらないとき、その旨を出すまでの時間。 */
const SLOW_AFTER_MS = 4000;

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

/** ISBN として受け付けられない入力の、どこが違うかを返す（正しければ null）。 */
export function isbnProblem(raw: string): string | null {
	if (normalizeIsbn(raw) !== null) return null;
	const compact = raw.replace(/[\s-]/g, "").toUpperCase();
	if (compact === "") return "ISBN を入力してください";
	if (!/^[0-9]*X?$/.test(compact)) {
		return "数字以外の文字が含まれています。ISBN は数字（とハイフン）だけで入力してください";
	}
	if (compact.length !== 10 && compact.length !== 13) {
		return `${compact.length} 桁になっています。ISBN は 13 桁（古い本は 10 桁）です`;
	}
	if (compact.length === 13 && !/^97[89]/.test(compact)) {
		return "13 桁の ISBN は 978 または 979 で始まります。バーコードの上の段の数字を確かめてください";
	}
	return "最後の1桁（検査用の数字）が合いません。どこかの数字が違っている可能性があります";
}

/** 進行中の操作が長引いているか（数秒たったら true）。 */
function useSlow(pending: boolean): boolean {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		if (!pending) {
			setSlow(false);
			return;
		}
		const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
		return () => clearTimeout(timer);
	}, [pending]);
	return slow;
}

type BookLike = Pick<
	Book,
	"title" | "authors" | "publisher" | "published_on" | "isbn13" | "cover_url"
>;

/** 本1冊の要約: 表紙、題名、著者、出版社と年まで。 */
function BookSummary({ book, size }: { book: BookLike; size?: "small" }) {
	const details = [book.publisher, book.published_on.slice(0, 4)]
		.filter((part) => part !== "")
		.join(" ・ ");
	return (
		<div className="book">
			<BookCover
				title={book.title}
				authors={book.authors}
				coverUrl={book.cover_url}
				isbn13={book.isbn13}
				{...(size ? { size } : {})}
			/>
			<div className="book__text">
				<p className="book__title user-text">{book.title}</p>
				{book.authors.length > 0 ? (
					<p className="book__meta user-text">{authorsText(book.authors)}</p>
				) : null}
				{details !== "" ? <p className="book__meta user-text">{details}</p> : null}
			</div>
		</div>
	);
}

function ResultsSkeleton() {
	return (
		<ul className="results" aria-hidden="true">
			{["a", "b", "c"].map((key) => (
				<li className="result" key={key}>
					<span className="cover cover--small skeleton" />
					<span className="result__skeleton">
						<span className="skeleton skeleton--line" />
						<span className="skeleton skeleton--line" />
					</span>
				</li>
			))}
		</ul>
	);
}

/** 探せなかったときの、次の行動。 */
function Alternatives({
	query,
	onSwitch,
	retry,
	omit,
}: {
	query: string;
	onSwitch: (mode: Mode, title?: string) => void;
	retry?: (() => void) | undefined;
	omit?: Mode;
}) {
	return (
		<div className="button-row">
			{retry ? <Button onClick={retry}>もう一度試す</Button> : null}
			{omit === "search" ? null : (
				<Button onClick={() => onSwitch("search")}>題名で探してみる</Button>
			)}
			{omit === "isbn" ? null : <Button onClick={() => onSwitch("isbn")}>ISBN で探してみる</Button>}
			<Button onClick={() => onSwitch("manual", query)}>
				{query === "" ? "手入力に切り替える" : "この題名で手入力する"}
			</Button>
		</div>
	);
}

/** 検索・取得の失敗を、原因ごとに「次にどうすればよいか」つきで出す。 */
function LookupFailure({
	error,
	query,
	onSwitch,
	retry,
	omit,
}: {
	error: unknown;
	query: string;
	onSwitch: (mode: Mode, title?: string) => void;
	retry: () => void;
	omit: Mode;
}) {
	if (isApiError(error, "rate_limited")) {
		const wait = error.retryAfterSeconds;
		return (
			<Notice tone="error" role="alert" title="検索の回数が上限に達しました">
				<p>
					{wait
						? `${wait >= 120 ? `${Math.ceil(wait / 60)} 分` : `${wait} 秒`}ほど待ってから、もう一度お試しください。`
						: "しばらく待ってから、もう一度お試しください。"}
					待たずに登録したいときは、手で入力できます。
				</p>
				<Alternatives query={query} onSwitch={onSwitch} omit={omit} />
			</Notice>
		);
	}
	if (isApiError(error, "upstream_unavailable") || isApiError(error, "network")) {
		return (
			<Notice tone="error" role="alert" title="本の情報を取得できませんでした">
				<p>
					{isApiError(error, "network")
						? "サーバーに接続できませんでした。通信状況を確かめてください。"
						: "書誌の検索サービスが応答しませんでした（混雑か、一時的な障害です）。"}
					少し待ってもう一度試すか、手で入力してください。
				</p>
				<Alternatives query={query} onSwitch={onSwitch} retry={retry} omit={omit} />
			</Notice>
		);
	}
	return (
		<Notice tone="error" role="alert" title="本の情報を取得できませんでした">
			<p>{errorMessage(error)}</p>
			<Alternatives query={query} onSwitch={onSwitch} retry={retry} omit={omit} />
		</Notice>
	);
}

function SearchPanel({
	query,
	setQuery,
	result,
	setResult,
	onPick,
	onSwitch,
	onFix,
}: {
	query: string;
	setQuery: (value: string) => void;
	result: SearchResult | null;
	setResult: (value: SearchResult | null) => void;
	onPick: (selection: Selection) => void;
	onSwitch: (mode: Mode, title?: string) => void;
	/** 選んだ候補の題名・著者が規則に合わないとき、手入力の画面で直してもらう。 */
	onFix: (title: string, authors: string[]) => void;
}) {
	const v1 = useApi();
	const [pickingKey, setPickingKey] = useState<string | null>(null);
	const [last, setLast] = useState<{ q: string; page: number } | null>(null);

	const search = useAction(async (q: string, page: number) => {
		setLast({ q, page });
		const body = await call(v1.books.search.$get({ query: { q, page: String(page) } }));
		setResult({ query: q, page, items: body.items, nextPage: body.next_page });
	});
	const slow = useSlow(search.pending);

	// ISBN のある候補は ISBN で取得する。無い候補は題名と著者を引き継ぎ、記録の登録時に手入力の本として作る
	const pick = useAction(async (candidate: BookCandidate, key: string) => {
		if (!candidate.isbn13) {
			const title = clip(candidate.title, LIMITS.bookTitleMax);
			const authors = candidate.authors
				.map((author) => clip(author, LIMITS.bookAuthorMax))
				.filter((author) => author !== "")
				.slice(0, LIMITS.bookAuthorsMax);
			// 外部の書誌の文字列も、手入力と同じ規則で確かめる。通らなければ、ここで分かる形にする
			// （記録の入力まで進んでから、理由の分からないエラーにしない）
			const titleCheck = checkBookTitle(title);
			const authorChecks = authors.map((author) => checkBookAuthor(author));
			if (!titleCheck.ok || authorChecks.some((check) => !check.ok)) {
				onFix(title, authors);
				return;
			}
			onPick({
				kind: "draft",
				title: titleCheck.value,
				authors: authorChecks.flatMap((check) => (check.ok ? [check.value] : [])),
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

	const shown = search.pending || search.error ? null : result;
	return (
		<div className="flow">
			<search>
				<form className="form form--inline" onSubmit={submit}>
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
						inactive={query.trim() === ""}
					>
						{search.pending ? "探しています" : "探す"}
					</Button>
				</form>
			</search>

			<p className="field__status" role="status">
				{search.pending
					? slow
						? "時間がかかっています。もうしばらくお待ちください…"
						: "本を探しています…"
					: shown && shown.items.length > 0
						? `「${shown.query}」の検索結果（${shown.page} ページ目）`
						: ""}
			</p>

			{search.pending ? <ResultsSkeleton /> : null}

			{!search.pending && search.error ? (
				<LookupFailure
					error={search.error}
					query={last?.q ?? query.trim()}
					onSwitch={onSwitch}
					retry={() => void search.run(last?.q ?? query.trim(), last?.page ?? 1)}
					omit="search"
				/>
			) : null}

			{shown && shown.items.length === 0 ? (
				<Notice role="status" title={`「${shown.query}」に一致する本は見つかりませんでした`}>
					<p>
						題名の一部だけ、または著者名だけで探すと見つかることがあります。見つからない本は、ISBN
						で探すか、手で入力して登録できます。
					</p>
					<Alternatives query={shown.query} onSwitch={onSwitch} omit="search" />
				</Notice>
			) : null}

			{shown && shown.items.length > 0 ? (
				<section aria-label="検索結果">
					<ErrorNotice error={pick.error} />
					<ul className="results">
						{shown.items.map((candidate, index) => {
							const key = `${shown.page}-${index}`;
							return (
								<li className="result" key={key}>
									<BookSummary book={candidate} size="small" />
									<Button
										small
										pending={pick.pending && pickingKey === key}
										inactive={pick.pending && pickingKey !== key}
										onClick={() => void pick.run(candidate, key)}
									>
										選ぶ
										<span className="visually-hidden">（{candidate.title}）</span>
									</Button>
								</li>
							);
						})}
					</ul>
					<div className="button-row">
						{shown.page > 1 ? (
							<Button small onClick={() => void search.run(shown.query, shown.page - 1)}>
								前の候補
							</Button>
						) : null}
						{shown.nextPage ? (
							<Button small onClick={() => void search.run(shown.query, shown.nextPage ?? 1)}>
								次の候補
							</Button>
						) : null}
						<Button small variant="quiet" onClick={() => onSwitch("manual", shown.query)}>
							見つからないので手で入力する
						</Button>
					</div>
				</section>
			) : null}
		</div>
	);
}

function IsbnPanel({
	onPick,
	onSwitch,
}: {
	onPick: (selection: Selection) => void;
	onSwitch: (mode: Mode, title?: string) => void;
}) {
	const v1 = useApi();
	const [raw, setRaw] = useState("");
	const [touched, setTouched] = useState(false);
	const isbn = normalizeIsbn(raw);
	const problem = isbnProblem(raw);

	const lookup = useAction(async () => {
		if (!isbn) return;
		onPick({ kind: "book", book: await call(v1.books.lookup.$get({ query: { isbn } })) });
	});
	const slow = useSlow(lookup.pending);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setTouched(true);
		if (isbn) void lookup.run();
	};

	return (
		<div className="flow">
			<form className="form form--inline" onSubmit={submit} noValidate>
				<TextField
					label="ISBN"
					name="isbn"
					inputMode="numeric"
					value={raw}
					onChange={(event) => {
						setRaw(event.target.value);
						lookup.clearError();
					}}
					maxLength={32}
					required
					hint="裏表紙のバーコードの上の段、または奥付にある 13 桁の番号。ハイフンは無くても構いません。"
					error={touched && problem ? problem : undefined}
				/>
				<Button type="submit" variant="primary" pending={lookup.pending}>
					{lookup.pending ? "探しています" : "探す"}
				</Button>
			</form>
			<p className="field__status" role="status">
				{lookup.pending
					? slow
						? "時間がかかっています。もうしばらくお待ちください…"
						: "本を探しています…"
					: ""}
			</p>
			{!lookup.pending && lookup.error ? (
				isApiError(lookup.error, "not_found") ? (
					<Notice tone="error" role="alert" title="この ISBN の本は見つかりませんでした">
						<p>
							番号に誤りが無ければ、書誌のデータベースに無い本です。題名で探すか、手で入力してください。
						</p>
						<Alternatives query="" onSwitch={onSwitch} omit="isbn" />
					</Notice>
				) : (
					<LookupFailure
						error={lookup.error}
						query=""
						onSwitch={onSwitch}
						retry={() => void lookup.run()}
						omit="isbn"
					/>
				)
			) : null}
		</div>
	);
}

function ManualPanel({
	initialTitle,
	initialAuthors,
	needsFix,
	onPick,
}: {
	initialTitle: string;
	initialAuthors: string;
	/** 検索結果から選んだ候補に、登録できない文字があった（直してもらう）。 */
	needsFix: boolean;
	onPick: (selection: Selection) => void;
}) {
	const [title, setTitle] = useState(initialTitle);
	const [authorsRaw, setAuthorsRaw] = useState(initialAuthors);
	const [touched, setTouched] = useState(needsFix);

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
		onPick({ kind: "draft", title: titleCheck.value, authors });
	};

	return (
		<form className="form" onSubmit={submit} noValidate>
			{needsFix ? (
				<Notice
					tone="warning"
					role="alert"
					title="選んだ本の題名か著者に、登録できない文字が含まれています"
				>
					<p>下の欄で直してから進んでください（改行や見えない文字などは使えません）。</p>
				</Notice>
			) : null}
			<TextField
				label="題名"
				name="title"
				value={title}
				onChange={(event) => setTitle(event.target.value)}
				maxLength={1000}
				required
				error={
					(touched || title !== "") && !titleCheck.ok
						? bookTitleMessage(titleCheck.reason)
						: undefined
				}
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
	// 検索の入力と結果は、本を選んで「選び直す」で戻ってきても残す
	const [query, setQuery] = useState("");
	const [result, setResult] = useState<SearchResult | null>(null);
	const [manual, setManual] = useState({ title: "", authors: "", needsFix: false, version: 0 });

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

	const switchMode = (next: Mode, title?: string) => {
		if (next === "manual" && title !== undefined) {
			setManual((current) => ({
				title,
				authors: "",
				needsFix: false,
				version: current.version + 1,
			}));
		}
		setMode(next);
	};
	const fixInManual = (title: string, authors: string[]) => {
		setManual((current) => ({
			title,
			authors: authors.join("、"),
			needsFix: true,
			version: current.version + 1,
		}));
		setMode("manual");
	};

	// 本を選んだ後: 探す画面（フォームと結果）は出さず、選んだ本と記録の入力だけにする
	if (selection) {
		return (
			<div className="page page--narrow">
				<PageHeader title="本を追加" />
				<div className="stack">
					{/* 表示するのは、保存されるものだけ（手入力の本は題名と著者） */}
					<BookSummary
						book={
							selection.kind === "book"
								? selection.book
								: { ...selection, publisher: "", published_on: "" }
						}
					/>
					<Button
						variant="quiet"
						small
						onClick={() => {
							setSelection(null);
							register.clearError();
						}}
					>
						選び直す
					</Button>
				</div>
				<ReadingForm
					onSubmit={(value) => void register.run(value)}
					pending={register.pending}
					error={register.error}
				/>
			</div>
		);
	}

	return (
		<div className="page page--medium">
			<PageHeader title="本を追加" />
			<fieldset className="tabs">
				<legend className="visually-hidden">本の探し方</legend>
				{MODES.map((option) => (
					<button
						key={option.value}
						type="button"
						className="tabs__item"
						aria-pressed={mode === option.value}
						onClick={() => switchMode(option.value)}
					>
						{option.label}
					</button>
				))}
			</fieldset>
			{mode === "search" ? (
				<SearchPanel
					query={query}
					setQuery={setQuery}
					result={result}
					setResult={setResult}
					onPick={setSelection}
					onSwitch={switchMode}
					onFix={fixInManual}
				/>
			) : null}
			{mode === "isbn" ? <IsbnPanel onPick={setSelection} onSwitch={switchMode} /> : null}
			{mode === "manual" ? (
				<ManualPanel
					key={manual.version}
					initialTitle={manual.title}
					initialAuthors={manual.authors}
					needsFix={manual.needsFix}
					onPick={setSelection}
				/>
			) : null}
		</div>
	);
}
