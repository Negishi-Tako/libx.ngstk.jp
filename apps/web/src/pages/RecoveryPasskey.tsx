import { checkPasskeyLabel } from "@libx/shared";
import type { FormEvent } from "react";
import { useState } from "react";
import { defaultPasskeyLabel, useAddPasskey } from "../auth/add-passkey";
import { useMe, useSession } from "../auth/session";
import { Button, ErrorNotice, Notice, PageHeader, TextField } from "../components/ui";
import { useAction, useDocumentTitle } from "../lib/hooks";
import { passkeyLabelMessage } from "../lib/messages";
import { Redirect, useNavigate } from "../router/router";

/** 復旧コードでログインした後の画面。ここでパスキーを追加すると、通常のログインに切り替わる。 */
export function RecoveryPasskey() {
	useDocumentTitle("パスキーを追加");
	const me = useMe();
	const { refresh } = useSession();
	const navigate = useNavigate();
	const addPasskey = useAddPasskey();
	const [label, setLabel] = useState(defaultPasskeyLabel);
	const labelCheck = checkPasskeyLabel(label);

	const add = useAction(async () => {
		if (!labelCheck.ok) return;
		await addPasskey(labelCheck.value);
		await refresh();
		navigate("/settings/security", {
			replace: true,
			state: { notice: "passkey_added_after_recovery" },
		});
	});

	if (me.session_scope !== "recovery" && !add.pending) return <Redirect to="/" />;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (labelCheck.ok) void add.run();
	};

	return (
		<div className="page page--narrow">
			<PageHeader
				title="新しいパスキーを追加してください"
				lead={`@${me.username} として、復旧コードでログインしています。`}
			/>
			<Notice tone="warning" title="15分以内にパスキーを追加してください">
				<ul className="plain-list">
					<li>
						このログインは、<strong>復旧コードを入力してから15分で切れます</strong>
						（延長されません）。切れると、別の復旧コードが必要になります。
					</li>
					<li>パスキーを追加するまで、本棚や設定は開けません。</li>
					<li>
						残りの復旧コードは {me.recovery_codes_remaining}{" "}
						個です。追加が済んだら、設定で復旧コードを再発行できます。
					</li>
				</ul>
			</Notice>
			<form className="form" onSubmit={submit} noValidate>
				<TextField
					label="パスキーの名前"
					name="label"
					value={label}
					onChange={(event) => setLabel(event.target.value)}
					maxLength={200}
					required
					hint="どの端末のパスキーか、あとで見分けるための名前です。"
					error={labelCheck.ok ? undefined : passkeyLabelMessage(labelCheck.reason)}
				/>
				<ErrorNotice error={add.error} />
				<div className="button-row">
					<Button type="submit" variant="primary" pending={add.pending} disabled={!labelCheck.ok}>
						この端末にパスキーを追加する
					</Button>
				</div>
			</form>
		</div>
	);
}
