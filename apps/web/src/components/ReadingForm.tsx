import type { ReadingStatus, Visibility } from "@libx/shared";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { todayLocal } from "../lib/dates";
import { Button, ChoiceGroup, ErrorNotice } from "./ui";

export interface ReadingFormValue {
	status: ReadingStatus;
	started_on?: string;
	finished_on?: string;
	visibility: Visibility;
}

/** 開始日・読了日に入力できる最も古い日付（サーバーの下限と同じ）。 */
export const DATE_MIN = "1900-01-01";

export const READING_VISIBILITY_OPTIONS = [
	{
		value: "public",
		label: "公開",
		description: "図書館を公開しているときに、本棚に表示されます。",
	},
	{
		value: "private",
		label: "非公開",
		description: "図書館を公開していても、この本は自分にしか見えません。",
	},
] as const;

/** 日付の組み合わせの誤りを返す（無ければ null）。サーバーも同じ検査をする。 */
export function readingDateError(value: {
	status: ReadingStatus;
	started_on?: string | undefined;
	finished_on?: string | undefined;
}): string | null {
	// サーバーが受け付けるのは 1900-01-01 から UTC の明日まで。画面では、端末の今日までにする
	const today = todayLocal();
	for (const date of [value.started_on, value.finished_on]) {
		if (date && (date < DATE_MIN || date > today)) {
			return "日付は 1900年1月1日 から今日までの範囲で入力してください";
		}
	}
	if (value.status === "reading" && !value.started_on) return "読み始めた日を入力してください";
	if (value.status === "finished" && !value.finished_on) return "読み終えた日を入力してください";
	if (value.started_on && value.finished_on && value.finished_on < value.started_on) {
		return "読み終えた日は、読み始めた日より後にしてください";
	}
	return null;
}

/** 本を選んだ後の「読み始める／読み終えた本として登録する」フォーム。 */
export function ReadingForm({
	onSubmit,
	pending,
	error,
}: {
	onSubmit: (value: ReadingFormValue) => void;
	pending: boolean;
	error: unknown;
}) {
	const id = useId();
	const [status, setStatus] = useState<ReadingStatus>("reading");
	const [startedOn, setStartedOn] = useState(todayLocal);
	const [finishedOn, setFinishedOn] = useState(todayLocal);
	const [startedOnForFinished, setStartedOnForFinished] = useState("");
	const [isPrivate, setIsPrivate] = useState(false);
	const [touched, setTouched] = useState(false);

	const visibility = isPrivate ? "private" : "public";
	const value: ReadingFormValue =
		status === "reading"
			? { status, visibility, ...(startedOn ? { started_on: startedOn } : {}) }
			: {
					status,
					visibility,
					...(startedOnForFinished ? { started_on: startedOnForFinished } : {}),
					...(finishedOn ? { finished_on: finishedOn } : {}),
				};
	const dateError = readingDateError(value);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setTouched(true);
		if (!dateError) onSubmit(value);
	};

	return (
		<form className="form" onSubmit={submit} noValidate>
			<ChoiceGroup
				legend="この本を"
				name="status"
				value={status}
				onChange={setStatus}
				options={[
					{ value: "reading", label: "読み始める" },
					{ value: "finished", label: "読み終えた本として登録する" },
				]}
			/>
			{status === "reading" ? (
				<div className="field">
					<label className="field__label" htmlFor={`${id}-started`}>
						読み始めた日
					</label>
					<input
						id={`${id}-started`}
						className="field__input field__input--date"
						type="date"
						value={startedOn}
						min={DATE_MIN}
						max={todayLocal()}
						onChange={(event) => setStartedOn(event.target.value)}
						required
					/>
				</div>
			) : (
				<div className="field-row">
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
					<div className="field">
						<label className="field__label" htmlFor={`${id}-started-optional`}>
							読み始めた日（任意）
						</label>
						<input
							id={`${id}-started-optional`}
							className="field__input field__input--date"
							type="date"
							value={startedOnForFinished}
							min={DATE_MIN}
							max={todayLocal()}
							onChange={(event) => setStartedOnForFinished(event.target.value)}
						/>
					</div>
				</div>
			)}
			{touched && dateError ? (
				<p className="field__error" role="alert">
					{dateError}
				</p>
			) : null}
			<div className="field">
				<label className="check">
					<input
						type="checkbox"
						checked={isPrivate}
						onChange={(event) => setIsPrivate(event.target.checked)}
						aria-describedby={`${id}-private-hint`}
					/>
					<span>この記録を非公開にする</span>
				</label>
				<p className="field__hint" id={`${id}-private-hint`}>
					図書館を公開していても、この本は自分にしか見えません。あとから変えられます。
				</p>
			</div>
			<ErrorNotice error={error} />
			<div className="button-row">
				<Button type="submit" variant="primary" pending={pending}>
					{status === "reading" ? "読み始めた本として登録する" : "読み終えた本として登録する"}
				</Button>
			</div>
		</form>
	);
}
