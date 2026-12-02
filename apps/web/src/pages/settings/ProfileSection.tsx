import { checkDisplayName, LIMITS } from "@libx/shared";
import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { useMe, useSession } from "../../auth/session";
import { Button, ErrorNotice, Section, TextField } from "../../components/ui";
import { useAction, useInlineEditor } from "../../lib/hooks";
import { displayNameMessage, fieldCode, isTextRejection } from "../../lib/messages";

export function ProfileSection() {
	const v1 = useApi();
	const me = useMe();
	const { refresh } = useSession();
	const editor = useInlineEditor();
	const editing = editor.editing;
	const [displayName, setDisplayName] = useState(me.display_name);
	const [saved, setSaved] = useState(false);
	const check = checkDisplayName(displayName);

	const save = useAction(async () => {
		if (!check.ok) return;
		await call(v1.me.$patch({ json: { display_name: check.value } }));
		await refresh();
		setSaved(true);
		editor.close();
	});

	const serverCode = fieldCode(save.error, "display_name");
	const error = !check.ok
		? displayNameMessage(check.reason)
		: isTextRejection(serverCode)
			? displayNameMessage(serverCode)
			: undefined;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (check.ok) void save.run();
	};

	return (
		<Section title="プロフィール" id="profile">
			<ul className="rows">
				<li className="row">
					<span className="row__label">ユーザーネーム</span>
					<span className="row__value user-text">@{me.username}</span>
					<span className="row__actions row__meta">変更できません</span>
				</li>
				<li className="row">
					<span className="row__label">表示名</span>
					<span className="row__value user-text" role="status">
						{me.display_name}
						{saved && !editing ? <span className="tag">保存しました</span> : null}
					</span>
					<span className="row__actions">
						{
							<Button
								small
								ref={editor.trigger}
								hidden={editing}
								onClick={() => {
									setDisplayName(me.display_name);
									setSaved(false);
									editor.open();
								}}
							>
								変更
							</Button>
						}
					</span>
					{editing ? (
						<form className="row__panel" onSubmit={submit} noValidate>
							<TextField
								label="新しい表示名"
								name="display_name"
								value={displayName}
								onChange={(event) => setDisplayName(event.target.value)}
								maxLength={200}
								required
								hint={`図書館に表示する名前（${LIMITS.displayNameMax} 文字まで）。`}
								error={error}
							/>
							{serverCode ? null : <ErrorNotice error={save.error} />}
							<div className="button-row">
								<Button
									type="submit"
									variant="primary"
									pending={save.pending}
									disabled={!check.ok || (check.ok && check.value === me.display_name)}
								>
									表示名を保存する
								</Button>
								<Button onClick={() => editor.close()}>やめる</Button>
							</div>
						</form>
					) : null}
				</li>
			</ul>
		</Section>
	);
}
