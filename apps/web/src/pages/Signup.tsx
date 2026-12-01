import type { Visibility } from "@libx/shared";
import { checkDisplayName, checkUsername, LIMITS } from "@libx/shared";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { call, isApiError } from "../api/call";
import { useApi, useServices } from "../app/services";
import { useSession } from "../auth/session";
import { useAuthConfig } from "../auth/site-config";
import { ExternalIcon } from "../components/icons";
import { RecoveryCodes } from "../components/RecoveryCodes";
import { TurnstileWidget } from "../components/TurnstileWidget";
import {
	Button,
	buttonClass,
	ChoiceGroup,
	ErrorNotice,
	Loading,
	Notice,
	PageHeader,
	TextField,
} from "../components/ui";
import { useAction, useDocumentTitle } from "../lib/hooks";
import {
	displayNameMessage,
	fieldCode,
	isTextRejection,
	USERNAME_HINT,
	usernameMessage,
} from "../lib/messages";
import { Link, Redirect, useNavigate } from "../router/router";
import { VISIBILITY_NOTE } from "./settings/VisibilitySection";

type Availability =
	| { status: "idle" }
	| { status: "checking" }
	| { status: "available" }
	| { status: "rejected"; message: string }
	/** 確かめられなかった（通信失敗など）。登録そのものは試せる */
	| { status: "unknown" };

/** 入力が止まってから、ユーザーネームが使えるかをサーバーに尋ねる。 */
function useUsernameAvailability(raw: string): Availability {
	const v1 = useApi();
	const [result, setResult] = useState<Availability>({ status: "idle" });

	useEffect(() => {
		if (raw === "") {
			setResult({ status: "idle" });
			return;
		}
		const local = checkUsername(raw);
		if (!local.ok) {
			setResult({ status: "rejected", message: usernameMessage(local.reason) });
			return;
		}
		let cancelled = false;
		setResult({ status: "checking" });
		const timer = setTimeout(() => {
			call(v1.auth["username-available"].$get({ query: { username: local.username } })).then(
				(body) => {
					if (cancelled) return;
					setResult(
						body.available
							? { status: "available" }
							: { status: "rejected", message: usernameMessage(body.reason ?? "unavailable") },
					);
				},
				() => {
					if (!cancelled) setResult({ status: "unknown" });
				},
			);
		}, 400);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [raw, v1]);

	return result;
}

type Step =
	| { name: "form" }
	| { name: "codes"; username: string; codes: readonly string[] }
	| { name: "welcome"; username: string };

export function Signup() {
	useDocumentTitle("登録");
	const { state } = useSession();
	const [step, setStep] = useState<Step>({ name: "form" });
	const [submitting, setSubmitting] = useState(false);

	// すでにログインしている人が登録画面を開いたら本棚へ（登録の途中の画面では動かさない）
	if (step.name === "form" && !submitting && state.status === "authenticated") {
		return <Redirect to="/" />;
	}

	if (step.name === "codes") {
		return (
			<CodesStep
				username={step.username}
				codes={step.codes}
				onDone={() => setStep({ name: "welcome", username: step.username })}
			/>
		);
	}
	if (step.name === "welcome") return <WelcomeStep username={step.username} />;
	return (
		<SignupForm
			onSubmitting={setSubmitting}
			onRegistered={(username, codes) => setStep({ name: "codes", username, codes })}
		/>
	);
}

function SignupForm({
	onSubmitting,
	onRegistered,
}: {
	onSubmitting: (value: boolean) => void;
	onRegistered: (username: string, codes: readonly string[]) => void;
}) {
	const v1 = useApi();
	const { passkeys } = useServices();
	const { refresh } = useSession();
	const config = useAuthConfig();

	const [username, setUsername] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [agreed, setAgreed] = useState(false);
	const [token, setToken] = useState<string | null>(null);
	const [widgetKey, setWidgetKey] = useState(0);
	const [touched, setTouched] = useState(false);

	const availability = useUsernameAvailability(username);
	const usernameCheck = checkUsername(username);
	const displayNameCheck = checkDisplayName(displayName);

	const register = useAction(async () => {
		if (!usernameCheck.ok || !displayNameCheck.ok || !agreed || !token) return;
		if (config.status !== "ready") return;
		onSubmitting(true);
		try {
			const options = await call(
				v1.auth.passkey.register.options.$post({
					json: {
						username: usernameCheck.username,
						display_name: displayNameCheck.value,
						terms_version: config.data.terms_version,
						turnstile_token: token,
					},
				}),
			);
			const response = await passkeys.create(options);
			const result = await call(v1.auth.passkey.register.verify.$post({ json: { response } }));
			onRegistered(result.user.username, result.recovery_codes);
			await refresh();
		} catch (error) {
			// Turnstile のトークンは1回しか使えないので、失敗したらウィジェットを作り直す
			setToken(null);
			setWidgetKey((value) => value + 1);
			throw error;
		} finally {
			onSubmitting(false);
		}
	});

	const serverUsernameCode = fieldCode(register.error, "username");
	const serverDisplayNameCode = fieldCode(register.error, "display_name");

	const usernameError =
		availability.status === "rejected"
			? availability.message
			: isApiError(register.error, "username_unavailable") || serverUsernameCode
				? usernameMessage("unavailable")
				: touched && username === ""
					? "ユーザーネームを入力してください"
					: undefined;
	const displayNameError =
		displayName !== "" && !displayNameCheck.ok
			? displayNameMessage(displayNameCheck.reason)
			: isTextRejection(serverDisplayNameCode)
				? displayNameMessage(serverDisplayNameCode)
				: touched && displayName === ""
					? "表示名を入力してください"
					: undefined;

	const ready =
		usernameCheck.ok && displayNameCheck.ok && agreed && token !== null && !usernameError;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setTouched(true);
		if (ready) void register.run();
	};

	return (
		<div className="narrow">
			<PageHeader
				title="図書館をつくる"
				lead="メールアドレスもパスワードも要りません。この端末のパスキーで登録します。"
			/>
			{passkeys.isSupported() ? null : (
				<Notice tone="warning">
					<p>このブラウザはパスキーに対応していません。対応したブラウザでお試しください。</p>
				</Notice>
			)}
			<form className="form" onSubmit={submit} noValidate>
				<TextField
					label="ユーザーネーム"
					name="username"
					value={username}
					onChange={(event) => {
						setUsername(event.target.value);
						register.clearError();
					}}
					autoComplete="username"
					autoCapitalize="none"
					spellCheck={false}
					maxLength={64}
					required
					hint={<>{USERNAME_HINT}図書館の URL（/users/ユーザーネーム）に使われます。</>}
					error={usernameError}
					status={
						availability.status === "checking"
							? "確認しています…"
							: availability.status === "available"
								? "このユーザーネームは使用できます"
								: null
					}
				/>
				<TextField
					label="表示名"
					name="display_name"
					value={displayName}
					onChange={(event) => {
						setDisplayName(event.target.value);
						register.clearError();
					}}
					autoComplete="nickname"
					maxLength={200}
					required
					hint={`図書館に表示する名前（${LIMITS.displayNameMax} 文字まで）。あとから変更できます。`}
					error={displayNameError}
				/>
				<div className="field">
					<label className="check">
						<input
							type="checkbox"
							checked={agreed}
							onChange={(event) => setAgreed(event.target.checked)}
							aria-describedby="signup-terms-links"
						/>
						<span>利用規約とプライバシーポリシーに同意します</span>
					</label>
					<p className="field__hint" id="signup-terms-links">
						<a href="/terms" target="_blank" rel="noopener noreferrer">
							利用規約
							<ExternalIcon />
						</a>
						{" ・ "}
						<a href="/privacy" target="_blank" rel="noopener noreferrer">
							プライバシーポリシー
							<ExternalIcon />
						</a>
					</p>
					{touched && !agreed ? <p className="field__error">登録するには同意が必要です</p> : null}
				</div>

				<Notice tone="info" title="登録の前に知っておいてください">
					<ul className="plain-list">
						<li>
							登録が済むと、<strong>復旧コード</strong>を1度だけ表示します。
							パスキーを使えなくなったときの、唯一の予備の手段です。
						</li>
						<li>
							<strong>パスキーと復旧コードを両方失うと、アカウントは復旧できません。</strong>
						</li>
					</ul>
				</Notice>

				{config.status === "loading" ? <Loading label="確認の準備をしています…" /> : null}
				{config.status === "error" ? <ErrorNotice error={config.error} /> : null}
				{config.status === "ready" ? (
					<TurnstileWidget
						key={widgetKey}
						siteKey={config.data.turnstile_site_key}
						onToken={setToken}
					/>
				) : null}

				{fieldCode(register.error, "turnstile_token") ? (
					<Notice tone="error" role="alert">
						<p>
							自動登録を防ぐための確認に失敗しました。確認が済むのを待って、もう一度お試しください。
						</p>
					</Notice>
				) : fieldCode(register.error, "terms_version") ? (
					<Notice tone="error" role="alert">
						<p>利用規約が更新されています。ページを読み込み直して、もう一度お試しください。</p>
					</Notice>
				) : serverUsernameCode ||
					serverDisplayNameCode ||
					isApiError(register.error, "username_unavailable") ? null : (
					<ErrorNotice error={register.error} />
				)}
				<div className="button-row">
					<Button type="submit" variant="primary" pending={register.pending}>
						パスキーを作成して登録する
					</Button>
				</div>
				{touched && token === null && config.status === "ready" ? (
					<p className="field__error" role="alert">
						上の確認が済むまでお待ちください
					</p>
				) : null}
			</form>
			<hr className="rule" />
			<p>
				すでに登録している方は<Link to="/login">ログイン</Link>してください。
			</p>
		</div>
	);
}

function CodesStep({
	username,
	codes,
	onDone,
}: {
	username: string;
	codes: readonly string[];
	onDone: () => void;
}) {
	const [saved, setSaved] = useState(false);
	return (
		<div className="narrow">
			<PageHeader
				title="復旧コードを保管してください"
				lead={`@${username} の登録が完了しました。続ける前に、復旧コードを保管してください。`}
			/>
			<RecoveryCodes codes={codes} username={username} />
			<div className="form">
				<label className="check">
					<input
						type="checkbox"
						checked={saved}
						onChange={(event) => setSaved(event.target.checked)}
					/>
					<span>復旧コードを安全な場所に保管しました</span>
				</label>
				<div className="button-row">
					<Button variant="primary" disabled={!saved} onClick={onDone}>
						次へ進む
					</Button>
				</div>
			</div>
		</div>
	);
}

function WelcomeStep({ username }: { username: string }) {
	const v1 = useApi();
	const { refresh } = useSession();
	const navigate = useNavigate();
	const [visibility, setVisibility] = useState<Visibility>("private");

	const finish = useAction(async (to: string) => {
		if (visibility === "public") {
			await call(v1.me.$patch({ json: { profile_visibility: "public" } }));
			await refresh();
		}
		navigate(to);
	});

	return (
		<div className="narrow">
			<PageHeader title="ようこそ" lead={`@${username} の図書館ができました。`} />
			<div className="form">
				<ChoiceGroup
					legend="図書館を公開しますか"
					name="visibility"
					value={visibility}
					onChange={setVisibility}
					options={[
						{
							value: "private",
							label: "非公開のままにする",
							description: "本棚は自分だけが見られます。あとから設定で公開できます。",
						},
						{
							value: "public",
							label: "公開する",
							description:
								"誰でも図書館のページを見られ、自分のサイトに埋め込めます。1冊ごとに非公開にもできます。",
						},
					]}
				/>
				<p className="field__hint">{VISIBILITY_NOTE}</p>
				<Notice tone="info" title="パスキーをもう1つ追加しておくと安心です">
					<p>
						別の端末やセキュリティキーにもパスキーを登録しておくと、この端末を失くしてもログインできます。
						設定の「パスキー」から追加できます。
					</p>
				</Notice>
				<ErrorNotice error={finish.error} />
				<div className="button-row">
					<Button
						variant="primary"
						pending={finish.pending}
						onClick={() => void finish.run("/add")}
					>
						最初の本を追加する
					</Button>
					<Button pending={finish.pending} onClick={() => void finish.run("/")}>
						本棚を見る
					</Button>
					<Link className={buttonClass("quiet")} to="/settings">
						設定を開く
					</Link>
				</div>
			</div>
		</div>
	);
}
