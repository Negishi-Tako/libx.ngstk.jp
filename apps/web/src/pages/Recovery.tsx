import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../api/call";
import { useApi } from "../app/services";
import { useSession } from "../auth/session";
import { Button, ErrorNotice, Notice, PageHeader, TextField } from "../components/ui";
import { useAction, useDocumentTitle } from "../lib/hooks";
import { Link, Redirect, useNavigate } from "../router/router";

/** 復旧コードの入力。成功すると、パスキーの追加だけができる15分間のログインになる。 */
export function Recovery() {
	useDocumentTitle("復旧コードでログイン");
	const v1 = useApi();
	const { state, refresh } = useSession();
	const navigate = useNavigate();
	const [code, setCode] = useState("");

	const recover = useAction(async () => {
		await call(v1.auth.recovery.$post({ json: { recovery_code: code.trim() } }));
		await refresh();
		navigate("/recovery/passkey", { replace: true });
	});

	if (state.status === "authenticated" && !recover.pending) {
		return <Redirect to={state.me.session_scope === "recovery" ? "/recovery/passkey" : "/"} />;
	}

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (code.trim() !== "") void recover.run();
	};

	return (
		<div className="narrow">
			<PageHeader
				title="復旧コードでログイン"
				lead="パスキーを使えなくなったときは、登録時に保管した復旧コードを1つ入力してください。"
			/>
			<Notice tone="info">
				<ul className="plain-list">
					<li>コードは1回だけ使えます。使ったコードは、もう使えません。</li>
					<li>
						ログイン後は、<strong>15分以内に新しいパスキーを追加</strong>
						する必要があります。追加するまで、本棚や設定は開けません。
					</li>
				</ul>
			</Notice>
			<form className="form" onSubmit={submit} noValidate>
				<TextField
					label="復旧コード"
					name="recovery_code"
					value={code}
					onChange={(event) => setCode(event.target.value)}
					autoComplete="off"
					autoCapitalize="none"
					spellCheck={false}
					maxLength={128}
					required
					hint="ユーザーネームの入力は要りません。"
				/>
				<ErrorNotice error={recover.error} />
				<div className="button-row">
					<Button
						type="submit"
						variant="primary"
						pending={recover.pending}
						disabled={code.trim() === ""}
					>
						ログインする
					</Button>
				</div>
			</form>
			<hr className="rule" />
			<p>
				パスキーが使える方は<Link to="/login">通常のログイン</Link>へ。
			</p>
		</div>
	);
}
