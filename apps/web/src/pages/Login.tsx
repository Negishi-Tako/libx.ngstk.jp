import { safeRedirectPath } from "@libx/shared";
import { call } from "../api/call";
import { useApi, useServices } from "../app/services";
import { useSession } from "../auth/session";
import { KeyIcon } from "../components/icons";
import { Button, ErrorNotice, Notice, PageHeader } from "../components/ui";
import { useAction, useDocumentTitle } from "../lib/hooks";
import { Link, Redirect, useLocation, useNavigate } from "../router/router";

/** ログイン後の遷移先。クエリ引数の値は、検証関数を通したサイト内のパスだけを使う。 */
export function nextPathFrom(search: string): string {
	return safeRedirectPath(new URLSearchParams(search).get("next"), "/");
}

export function Login() {
	useDocumentTitle("ログイン");
	const v1 = useApi();
	const { passkeys } = useServices();
	const { state, refresh } = useSession();
	const navigate = useNavigate();
	const { search } = useLocation();
	const next = nextPathFrom(search);

	const login = useAction(async () => {
		const options = await call(v1.auth.passkey.login.options.$post({ json: {} }));
		const response = await passkeys.get(options);
		await call(v1.auth.passkey.login.verify.$post({ json: { response } }));
		await refresh();
		navigate(next, { replace: true });
	});

	if (state.status === "authenticated" && !login.pending) return <Redirect to={next} />;

	return (
		<div className="narrow">
			<PageHeader title="ログイン" lead="登録したパスキーでログインします。" />
			{passkeys.isSupported() ? null : (
				<Notice tone="warning">
					<p>このブラウザはパスキーに対応していません。対応したブラウザでお試しください。</p>
				</Notice>
			)}
			<ErrorNotice error={login.error} />
			<div className="stack">
				<Button variant="primary" pending={login.pending} onClick={() => void login.run()}>
					<KeyIcon />
					パスキーでログイン
				</Button>
				<p className="muted">
					ユーザーネームの入力は要りません。端末が、このサイトに登録したパスキーを表示します。
				</p>
			</div>
			<hr className="rule" />
			<ul className="plain-list">
				<li>
					パスキーを使えなくなったときは、<Link to="/recovery">復旧コードでログイン</Link>
					できます。
				</li>
				<li>
					はじめての方は<Link to="/signup">登録</Link>してください。
				</li>
			</ul>
		</div>
	);
}
