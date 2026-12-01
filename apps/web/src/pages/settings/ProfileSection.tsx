import { checkDisplayName, LIMITS } from "@libx/shared";
import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { useMe, useSession } from "../../auth/session";
import { Button, ErrorNotice, Section, TextField } from "../../components/ui";
import { useAction } from "../../lib/hooks";
import { displayNameMessage, fieldCode, isTextRejection } from "../../lib/messages";

export function ProfileSection() {
	const v1 = useApi();
	const me = useMe();
	const { refresh } = useSession();
	const [displayName, setDisplayName] = useState(me.display_name);
	const [saved, setSaved] = useState(false);
	const check = checkDisplayName(displayName);

	const save = useAction(async () => {
		if (!check.ok) return;
		await call(v1.me.$patch({ json: { display_name: check.value } }));
		await refresh();
		setSaved(true);
	});

	const serverCode = fieldCode(save.error, "display_name");
	const error = !check.ok
		? displayNameMessage(check.reason)
		: isTextRejection(serverCode)
			? displayNameMessage(serverCode)
			: undefined;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setSaved(false);
		if (check.ok) void save.run();
	};

	return (
		<Section title="プロフィール" id="profile">
			<dl className="facts">
				<div>
					<dt>ユーザーネーム</dt>
					<dd>@{me.username}（変更できません）</dd>
				</div>
			</dl>
			<form className="form" onSubmit={submit} noValidate>
				<TextField
					label="表示名"
					name="display_name"
					value={displayName}
					onChange={(event) => {
						setDisplayName(event.target.value);
						setSaved(false);
					}}
					maxLength={200}
					required
					hint={`図書館に表示する名前（${LIMITS.displayNameMax} 文字まで）。`}
					error={error}
					status={saved ? "保存しました" : null}
				/>
				{serverCode ? null : <ErrorNotice error={save.error} />}
				<div className="button-row">
					<Button
						type="submit"
						pending={save.pending}
						disabled={!check.ok || (check.ok && check.value === me.display_name)}
					>
						表示名を保存する
					</Button>
				</div>
			</form>
		</Section>
	);
}
