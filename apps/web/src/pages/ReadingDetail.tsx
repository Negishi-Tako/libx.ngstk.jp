import type { Reading, Visibility } from "@libx/shared";
import { authorsText, idSchema } from "@libx/shared";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { call, isApiError } from "../api/call";
import { useApi } from "../app/services";
import { useMe, useSession } from "../auth/session";
import { BookCover } from "../components/BookFigure";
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
		<div className="page page--narrow">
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
	const details = [book.publisher, book.published_on.slice(0, 4)]
		.filter((part) => part !== "")
		.join(" ・ ");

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
	const visibilityNoticeId = useId();
	// 告知が出るのは、公開へ変えるとき（図書館の状態によらず）と、公開中の図書館で非公開へ変えるとき
	const visibilityNoticeShown =
		visibilityChanged && (visibilityChoice === "public" || me.profile_visibility === "public");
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

	const isPublicNow = me.profile_visibility === "public" && reading.visibility === "public";
	const statusLine =
		reading.status === "reading"
			? `読書中 ・ ${formatDate(reading.started_on)} から`
			: `読了 ・ ${formatDate(reading.finished_on)}${reading.started_on ? `（${formatDate(reading.started_on)} から）` : ""}`;

	return (
		<div className="page page--medium">
			<p className="back-link">
				<Link to="/">← 本棚</Link>
			</p>

			<header className="reading-head">
				<BookCover
					title={book.title}
					authors={book.authors}
					coverUrl={book.cover_url}
					isbn13={book.isbn13}
					size="large"
				/>
				<div className="reading-head__text">
					<h1 className="book__title book__title--large user-text">{book.title}</h1>
					{book.authors.length > 0 ? (
						<p className="user-text">{authorsText(book.authors)}</p>
					) : null}
					{details !== "" ? <p className="book__meta user-text">{details}</p> : null}
					<p className="book__meta">
						{statusLine}
						{reading.visibility === "private" ? " ・ 非公開" : ""}
					</p>
				</div>
			</header>

			<p className="field__status" role="status">
				{registered === "started" ? "読み始めた本として登録しました。" : ""}
				{registered === "finished" ? "読み終えた本として登録しました。本棚に並びます。" : ""}
			</p>

			{/* 主な操作: 読了にする、X に投稿 */}
			<div className="reading-actions">
				{reading.status === "reading" ? (
					<div className="stack">
						<form className="form form--inline" onSubmit={submitFinish} noValidate>
							<div className="field field--fit">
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
					</div>
				) : null}
				<ShareButton
					kind={reading.status === "reading" ? "started" : "finished"}
					bookTitle={book.title}
					username={me.username}
					profileVisibility={me.profile_visibility}
					readingVisibility={reading.visibility}
				/>
			</div>

			{/* ふだん使わない操作（日付の修正、公開設定、削除）は「編集」にまとめて畳む */}
			<details className="disclosure">
				<summary>編集</summary>
				<div className="disclosure__body">
					<Section title="日付">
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
							{/* 告知は、選んだ時点（保存の直前）に出す */}
							{visibilityChanged && visibilityChoice === "public" ? (
								me.profile_visibility === "public" ? (
									<Notice
										tone="warning"
										role="status"
										id={visibilityNoticeId}
										title="保存すると、この本が誰にでも見えるようになります"
									>
										<p>
											図書館を公開しているので、この本の題名・著者・出版社と、読み始めた日・読み終えた日が、公開ページ・埋め込み・公開
											API に表示されます。
										</p>
										<p>{VISIBILITY_NOTE}</p>
									</Notice>
								) : (
									<Notice role="status" id={visibilityNoticeId}>
										<p>
											いまは図書館そのものが非公開なので、保存してもこの本は他の人には見えません。図書館を公開すると、この本も表示されます。
										</p>
									</Notice>
								)
							) : null}
							{visibilityChanged &&
							visibilityChoice === "private" &&
							me.profile_visibility === "public" ? (
								<Notice role="status" id={visibilityNoticeId}>
									<p>{VISIBILITY_NOTE}</p>
								</Notice>
							) : null}
							<ErrorNotice error={saveVisibility.error} />
							<div className="button-row">
								<Button
									type="submit"
									pending={saveVisibility.pending}
									inactive={!visibilityChanged}
									aria-describedby={visibilityNoticeShown ? visibilityNoticeId : undefined}
								>
									公開設定を保存する
								</Button>
								<span className="field__status" role="status">
									{visibilitySaved && !visibilityChanged ? "保存しました" : ""}
								</span>
							</div>
						</form>
					</Section>

					<Section title="削除">
						<div className="button-row">
							<Button variant="danger" onClick={() => setConfirmingDelete(true)}>
								この記録を削除する
							</Button>
						</div>
					</Section>
				</div>
			</details>

			<Dialog
				open={confirmingDelete}
				title="記録を削除しますか"
				onClose={() => setConfirmingDelete(false)}
				description={
					<>
						<p className="user-text">
							「{book.title}」の記録を本棚から取り除きます。元に戻せません。
						</p>
						{isPublicNow ? (
							<p className="muted small">
								公開ページと埋め込みからは、ただちに消えます。直前に閲覧していた人の画面には最大60秒残ることがあり、すでに第三者が取得・保存したものは
								libx からは消せません。
							</p>
						) : null}
					</>
				}
			>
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
