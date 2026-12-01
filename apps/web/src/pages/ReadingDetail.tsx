import type { Reading, Visibility } from "@libx/shared";
import { idSchema } from "@libx/shared";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { call, isApiError } from "../api/call";
import { useApi } from "../app/services";
import { useMe, useSession } from "../auth/session";
import { BookFigure } from "../components/BookFigure";
import { Dialog } from "../components/Dialog";
import { DATE_MIN, READING_VISIBILITY_OPTIONS, readingDateError } from "../components/ReadingForm";
import { ShareButton } from "../components/ShareButton";
import {
	Button,
	ChoiceGroup,
	ErrorNotice,
	Loading,
	Notice,
	PageHeader,
	Section,
} from "../components/ui";
import { authorsText } from "../lib/book-look";
import { formatDate, todayLocal } from "../lib/dates";
import { useAction, useDocumentTitle, useLoad } from "../lib/hooks";
import { Link, useLocation, useNavigate } from "../router/router";
import { VISIBILITY_NOTE } from "./settings/VisibilitySection";

type Registered = "started" | "finished";

function registeredFrom(state: unknown): Registered | null {
	const value = (state as { registered?: unknown } | null)?.registered;
	return value === "started" || value === "finished" ? value : null;
}

function ReadingUnavailable({ error }: { error?: unknown }) {
	useDocumentTitle("記録");
	const missing =
		error === undefined || isApiError(error, "not_found") || isApiError(error, "validation_failed");
	return (
		<div className="narrow">
			<PageHeader title="記録" />
			{missing ? (
				<Notice tone="warning">
					<p>この記録は見つかりませんでした。削除されたか、URL が違っています。</p>
				</Notice>
			) : (
				<ErrorNotice error={error} />
			)}
			<p>
				<Link to="/">本棚に戻る</Link>
			</p>
		</div>
	);
}

/**
 * `id` は URL 由来の値。ID の形（UUID）に合わないものは、API を呼ばずに「見つかりません」にする
 * （API のパスに入れる値は、呼ぶ前に形を確かめる）。
 */
export function ReadingDetail({ id }: { id: string }) {
	const checked = idSchema.safeParse(id);
	if (!checked.success) return <ReadingUnavailable />;
	return <ReadingLoader key={checked.data} id={checked.data} />;
}

function ReadingLoader({ id }: { id: string }) {
	const v1 = useApi();
	const reading = useLoad(() => call(v1.me.readings[":id"].$get({ param: { id } })), id);
	// 非公開の記録の題名は、タブの題名（ブラウザの履歴に残る）に出さない
	useDocumentTitle(
		reading.state.status === "ready" && reading.state.data.visibility === "public"
			? reading.state.data.book.title
			: "記録",
	);

	if (reading.state.status === "loading") return <Loading />;
	if (reading.state.status === "error") return <ReadingUnavailable error={reading.state.error} />;
	return (
		<ReadingView reading={reading.state.data} onChange={(next) => reading.setData(() => next)} />
	);
}

function ReadingView({
	reading,
	onChange,
}: {
	reading: Reading;
	onChange: (reading: Reading) => void;
}) {
	const v1 = useApi();
	const me = useMe();
	const { refresh } = useSession();
	const navigate = useNavigate();
	const location = useLocation();
	const id = useId();
	const [registered, setRegistered] = useState<Registered | null>(() =>
		registeredFrom(location.state),
	);
	const [saved, setSaved] = useState(false);
	const [confirmingDelete, setConfirmingDelete] = useState(false);

	const [finishOn, setFinishOn] = useState(todayLocal);
	const [startedOn, setStartedOn] = useState(reading.started_on ?? "");
	const [finishedOn, setFinishedOn] = useState(reading.finished_on ?? "");

	const param = { id: reading.id };
	const book = reading.book;
	const details = [book.publisher, book.published_on].filter((part) => part !== "").join(" ・ ");

	const finishError = readingDateError({
		status: "finished",
		started_on: reading.started_on,
		finished_on: finishOn,
	});
	const finish = useAction(async () => {
		if (finishError) return;
		const next = await call(
			v1.me.readings[":id"].$patch({ param, json: { status: "finished", finished_on: finishOn } }),
		);
		onChange(next);
		setFinishedOn(next.finished_on ?? "");
		setRegistered("finished");
		setSaved(false);
		void refresh();
	});

	const datesError = readingDateError({
		status: reading.status,
		started_on: startedOn || undefined,
		finished_on: reading.status === "finished" ? finishedOn || undefined : undefined,
	});
	const saveDates = useAction(async () => {
		if (datesError) return;
		const next = await call(
			v1.me.readings[":id"].$patch({
				param,
				json: {
					started_on: startedOn === "" ? null : startedOn,
					...(reading.status === "finished" ? { finished_on: finishedOn } : {}),
				},
			}),
		);
		onChange(next);
		setSaved(true);
	});

	// 選ぶだけでは保存しない（矢印キーで選択が動くだけで公開されないように）。「保存する」で確定する
	const [visibilityChoice, setVisibilityChoice] = useState<Visibility>(reading.visibility);
	const [visibilitySaved, setVisibilitySaved] = useState(false);
	const visibilityChanged = visibilityChoice !== reading.visibility;
	const saveVisibility = useAction(async () => {
		if (!visibilityChanged) return;
		const next = await call(
			v1.me.readings[":id"].$patch({ param, json: { visibility: visibilityChoice } }),
		);
		onChange(next);
		setVisibilityChoice(next.visibility);
		setVisibilitySaved(true);
		void refresh();
	});

	const remove = useAction(async () => {
		await call(v1.me.readings[":id"].$delete({ param }));
		void refresh();
		navigate("/", { replace: true });
	});

	const submitDates = (event: FormEvent) => {
		event.preventDefault();
		setSaved(false);
		void saveDates.run();
	};
	const submitFinish = (event: FormEvent) => {
		event.preventDefault();
		void finish.run();
	};

	return (
		<div className="narrow narrow--wide">
			<p className="breadcrumb">
				<Link to="/">← 本棚に戻る</Link>
			</p>

			{registered ? (
				<Notice tone="success" role="status">
					<p>
						{registered === "started"
							? "読み始めた本として登録しました。"
							: "読み終えた本として登録しました。本棚に並びます。"}
					</p>
				</Notice>
			) : null}

			<header className="reading-head">
				<span className="reading-head__figure">
					<BookFigure title={book.title} authors={book.authors} coverUrl={book.cover_url} />
				</span>
				<div className="reading-head__text">
					<p className="reading-head__status">
						<span className={`tag tag--${reading.status}`}>
							{reading.status === "reading" ? "読書中" : "読了"}
						</span>
						<span className="tag">{reading.visibility === "public" ? "公開" : "非公開"}</span>
					</p>
					<h1 className="reading-head__title">{book.title}</h1>
					{book.authors.length > 0 ? (
						<p className="reading-head__authors">{authorsText(book.authors)}</p>
					) : null}
					{details !== "" ? <p className="muted">{details}</p> : null}
					<p className="muted">{book.isbn13 ? `ISBN ${book.isbn13}` : "手入力の本"}</p>
					<dl className="facts">
						{reading.started_on ? (
							<div>
								<dt>読み始めた日</dt>
								<dd>{formatDate(reading.started_on)}</dd>
							</div>
						) : null}
						{reading.finished_on ? (
							<div>
								<dt>読み終えた日</dt>
								<dd>{formatDate(reading.finished_on)}</dd>
							</div>
						) : null}
					</dl>
					<ShareButton
						kind={reading.status === "reading" ? "started" : "finished"}
						bookTitle={book.title}
						username={me.username}
						profileVisibility={me.profile_visibility}
						readingVisibility={reading.visibility}
					/>
				</div>
			</header>

			{reading.status === "reading" ? (
				<Section title="読み終えたら">
					<form className="form form--inline" onSubmit={submitFinish} noValidate>
						<div className="field">
							<label className="field__label" htmlFor={`${id}-finish`}>
								読み終えた日
							</label>
							<input
								id={`${id}-finish`}
								className="field__input field__input--date"
								type="date"
								value={finishOn}
								min={DATE_MIN}
								max={todayLocal()}
								onChange={(event) => setFinishOn(event.target.value)}
								required
							/>
						</div>
						<Button
							type="submit"
							variant="primary"
							pending={finish.pending}
							disabled={!!finishError}
						>
							読了にする
						</Button>
					</form>
					{finishError ? <p className="field__error">{finishError}</p> : null}
					<ErrorNotice error={finish.error} />
				</Section>
			) : null}

			<Section title="日付を直す">
				<form className="form" onSubmit={submitDates} noValidate>
					<div className="field-row">
						<div className="field">
							<label className="field__label" htmlFor={`${id}-started`}>
								読み始めた日{reading.status === "finished" ? "（任意）" : ""}
							</label>
							<input
								id={`${id}-started`}
								className="field__input field__input--date"
								type="date"
								value={startedOn}
								min={DATE_MIN}
								max={todayLocal()}
								onChange={(event) => setStartedOn(event.target.value)}
								required={reading.status === "reading"}
							/>
						</div>
						{reading.status === "finished" ? (
							<div className="field">
								<label className="field__label" htmlFor={`${id}-finished`}>
									読み終えた日
								</label>
								<input
									id={`${id}-finished`}
									className="field__input field__input--date"
									type="date"
									value={finishedOn}
									min={DATE_MIN}
									max={todayLocal()}
									onChange={(event) => setFinishedOn(event.target.value)}
									required
								/>
							</div>
						) : null}
					</div>
					{datesError ? <p className="field__error">{datesError}</p> : null}
					<ErrorNotice error={saveDates.error} />
					<div className="button-row">
						<Button type="submit" pending={saveDates.pending} disabled={!!datesError}>
							日付を保存する
						</Button>
						<span className="field__status" role="status">
							{saved ? "保存しました" : ""}
						</span>
					</div>
				</form>
			</Section>

			<Section title="公開設定">
				<form
					className="form"
					noValidate
					aria-busy={saveVisibility.pending}
					onSubmit={(event) => {
						event.preventDefault();
						void saveVisibility.run();
					}}
				>
					<ChoiceGroup
						legend="この記録を"
						name="visibility"
						value={visibilityChoice}
						onChange={(value) => {
							setVisibilityChoice(value);
							setVisibilitySaved(false);
							saveVisibility.clearError();
						}}
						options={READING_VISIBILITY_OPTIONS}
					/>
					{visibilityChanged && visibilityChoice === "public" ? (
						me.profile_visibility === "public" ? (
							<Notice tone="warning" title="保存すると、この本が誰にでも見えるようになります">
								<p>
									図書館を公開しているので、この本の題名・著者・出版社と、読み始めた日・読み終えた日が、公開ページ・埋め込み・公開
									API に表示されます。
								</p>
							</Notice>
						) : (
							<Notice tone="info">
								<p>
									いまは図書館そのものが非公開なので、保存してもこの本は他の人には見えません。図書館を公開すると、この本も表示されます。
								</p>
							</Notice>
						)
					) : null}
					<p className="field__hint">
						{me.profile_visibility === "public"
							? VISIBILITY_NOTE
							: "いまは図書館そのものが非公開なので、この記録はどちらを選んでも他の人には見えません。"}
					</p>
					<ErrorNotice error={saveVisibility.error} />
					<div className="button-row">
						<Button
							type="submit"
							variant="primary"
							pending={saveVisibility.pending}
							inactive={!visibilityChanged}
						>
							公開設定を保存する
						</Button>
						<span className="field__status" role="status">
							{visibilitySaved && !visibilityChanged ? "保存しました" : ""}
						</span>
					</div>
				</form>
			</Section>

			<Section title="記録を削除する" tone="danger">
				<p>この本の記録を本棚から取り除きます。元に戻せません。</p>
				<div className="button-row">
					<Button variant="danger" onClick={() => setConfirmingDelete(true)}>
						この記録を削除する
					</Button>
				</div>
			</Section>

			<Dialog
				open={confirmingDelete}
				title="記録を削除しますか"
				onClose={() => setConfirmingDelete(false)}
			>
				<p>「{book.title}」の記録を削除します。元に戻せません。</p>
				<ErrorNotice error={remove.error} />
				<div className="dialog__actions">
					<Button onClick={() => setConfirmingDelete(false)}>やめる</Button>
					<Button variant="danger" pending={remove.pending} onClick={() => void remove.run()}>
						削除する
					</Button>
				</div>
			</Dialog>
		</div>
	);
}
