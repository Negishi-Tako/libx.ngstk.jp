import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from "react";
import { useId } from "react";
import { errorMessage } from "../api/call";
import { passkeyErrorMessage } from "../auth/passkeys";

type ButtonVariant = "primary" | "secondary" | "danger" | "danger-quiet" | "quiet";

export function buttonClass(variant: ButtonVariant = "secondary", small = false): string {
	return `button button--${variant}${small ? " button--small" : ""}`;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
	variant?: ButtonVariant;
	small?: boolean;
	/** 実行中。押しても何も起きないようにし、読み上げにも伝える。 */
	pending?: boolean;
	/**
	 * いまは押しても意味が無い（変更が無い、など）。`disabled` と違ってフォーカスは受けられる。
	 * 押した直後にこの状態になるボタン（保存ボタン）で、フォーカスがページから失われないようにする。
	 */
	inactive?: boolean;
	ref?: Ref<HTMLButtonElement>;
};

/**
 * ボタン。実行中（pending）と inactive のあいだは、`disabled` 属性ではなく `aria-disabled` にして、
 * クリックと送信を止める。`disabled` にすると、フォーカスしていたボタンからフォーカスが外れ、
 * キーボードや読み上げの利用者が位置を見失うため。
 */
export function Button({
	variant = "secondary",
	small = false,
	pending = false,
	inactive = false,
	type = "button",
	disabled,
	className,
	onClick,
	children,
	...rest
}: ButtonProps) {
	const blocked = pending || inactive;
	return (
		<button
			type={type}
			className={`${buttonClass(variant, small)}${className ? ` ${className}` : ""}`}
			disabled={disabled}
			aria-disabled={blocked || undefined}
			aria-busy={pending || undefined}
			onClick={(event) => {
				if (blocked) {
					// type="submit" のときに、フォームの送信も起こさない
					event.preventDefault();
					return;
				}
				onClick?.(event);
			}}
			{...rest}
		>
			{children}
		</button>
	);
}

type NoticeTone = "info" | "success" | "warning" | "error";

/**
 * お知らせ。面の色は使わず、左の線で示す。注意・失敗（warning / error）は危険色の線にする。
 */
export function Notice({
	tone = "info",
	title,
	children,
	role,
	id,
}: {
	tone?: NoticeTone;
	title?: string;
	children: ReactNode;
	role?: "alert" | "status";
	/** 操作するボタンなどから `aria-describedby` で結ぶときに付ける。 */
	id?: string;
}) {
	const danger = tone === "warning" || tone === "error";
	return (
		<div className={`notice${danger ? " notice--danger" : ""}`} role={role} id={id}>
			{title ? <p className="notice__title">{title}</p> : null}
			<div className="notice__body">{children}</div>
		</div>
	);
}

/** 操作の失敗を表示する。認証器のエラーは専用の文言、API のエラーはコードに応じた文言にする。 */
export function ErrorNotice({ error }: { error: unknown }) {
	if (error === null || error === undefined) return null;
	return (
		<Notice tone="error" role="alert">
			<p>{passkeyErrorMessage(error) ?? errorMessage(error)}</p>
		</Notice>
	);
}

export function Loading({ label = "読み込んでいます…" }: { label?: string }) {
	return (
		<p className="loading" role="status">
			{label}
		</p>
	);
}

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id"> & {
	label: string;
	hint?: ReactNode;
	/** 入力の誤り（あれば赤で表示し、入力欄と結びつける）。 */
	error?: string | undefined;
	/** 入力の状態の補足（「使用できます」など）。 */
	status?: ReactNode;
};

export function TextField({ label, hint, error, status, className, ...rest }: TextFieldProps) {
	const id = useId();
	const describedBy = [
		hint ? `${id}-hint` : null,
		error ? `${id}-error` : null,
		status ? `${id}-status` : null,
	]
		.filter(Boolean)
		.join(" ");
	return (
		<div className={`field${className ? ` ${className}` : ""}`}>
			<label className="field__label" htmlFor={id}>
				{label}
			</label>
			{hint ? (
				<p className="field__hint" id={`${id}-hint`}>
					{hint}
				</p>
			) : null}
			<input
				id={id}
				className="field__input"
				aria-invalid={error ? true : undefined}
				aria-describedby={describedBy === "" ? undefined : describedBy}
				{...rest}
			/>
			{error ? (
				<p className="field__error" id={`${id}-error`}>
					{error}
				</p>
			) : null}
			<p className="field__status" id={`${id}-status`} aria-live="polite">
				{status}
			</p>
		</div>
	);
}

/** ラジオボタンの組（公開設定、読書の状態など）。 */
export function ChoiceGroup<T extends string>({
	legend,
	name,
	value,
	onChange,
	options,
}: {
	legend: string;
	name: string;
	value: T;
	onChange: (value: T) => void;
	options: ReadonlyArray<{ value: T; label: string; description?: string }>;
}) {
	const id = useId();
	return (
		<fieldset className="choices">
			<legend className="choices__legend">{legend}</legend>
			<div className="choices__list">
				{options.map((option) => (
					<label className="choice" key={option.value}>
						<input
							type="radio"
							name={`${id}-${name}`}
							value={option.value}
							checked={value === option.value}
							onChange={() => onChange(option.value)}
						/>
						<span className="choice__text">
							<span className="choice__label">{option.label}</span>
							{option.description ? (
								<span className="choice__description">{option.description}</span>
							) : null}
						</span>
					</label>
				))}
			</div>
		</fieldset>
	);
}

export function PageHeader({
	title,
	lead,
	actions,
}: {
	title: string;
	lead?: ReactNode;
	actions?: ReactNode;
}) {
	return (
		<header className="page-head">
			<div>
				<h1 className="user-text">{title}</h1>
				{lead ? <p className="page-head__lead">{lead}</p> : null}
			</div>
			{actions ? <div className="button-row">{actions}</div> : null}
		</header>
	);
}

/** 画面の中の1区画。枠や面では囲まず、見出しの下の線と余白で区切る。 */
export function Section({
	title,
	description,
	children,
	id,
}: {
	title: string;
	description?: ReactNode;
	children: ReactNode;
	id?: string;
}) {
	const headingId = useId();
	return (
		<section className="section" aria-labelledby={headingId} id={id}>
			<h2 className="section__title" id={headingId}>
				{title}
			</h2>
			{description ? <div className="muted small">{description}</div> : null}
			{children}
		</section>
	);
}
