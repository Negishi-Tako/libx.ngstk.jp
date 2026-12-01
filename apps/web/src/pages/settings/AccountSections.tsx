import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { ReauthCancelledError, useReauth } from "../../auth/reauth";
import { useMe, useSession } from "../../auth/session";
import { Button, ErrorNotice, Notice, Section, TextField } from "../../components/ui";
import { todayLocal } from "../../lib/dates";
import { useAction } from "../../lib/hooks";
import { useNavigate } from "../../router/router";

/** JSON をファイルとして保存させる（Blob の URL を一時的に作る）。 */
function downloadJson(filename: string, data: unknown): void {
	const url = URL.createObjectURL(
		new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportSection() {
	const v1 = useApi();
	const me = useMe();
	const [done, setDone] = useState(false);
	const exportData = useAction(async () => {
		setDone(false);
		const data = await call(v1.me.export.$get());
		downloadJson(`libx-export-${me.username}-${todayLocal()}.json`, data);
		setDone(true);
	});
	return (
		<Section
			title="データのエクスポート"
			id="export"
			description={
				<p>
					あなたが入力した内容（プロフィール、読書記録、手入力した本、パスキーの名前）を JSON
					ファイルで保存します。
				</p>
			}
		>
			<ErrorNotice error={exportData.error} />
			<div className="button-row">
				<Button pending={exportData.pending} onClick={() => void exportData.run()}>
					エクスポートする
				</Button>
				<span className="field__status" role="status">
					{done ? "ファイルを保存しました" : ""}
				</span>
			</div>
		</Section>
	);
}

export function DeleteAccountSection() {
	const v1 = useApi();
	const me = useMe();
	const { clear } = useSession();
	const withReauth = useReauth();
	const navigate = useNavigate();
	const [confirm, setConfirm] = useState("");
	const matches = confirm.trim().toLowerCase() === me.username;

	const remove = useAction(async () => {
		if (!matches) return;
		try {
			await withReauth(() => call(v1.me.$delete({ json: { confirm_username: me.username } })));
		} catch (error) {
			if (error instanceof ReauthCancelledError) return;
			throw error;
		}
		navigate("/", { replace: true, state: { notice: "account_deleted" } });
		clear();
	});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (matches) void remove.run();
	};

	return (
		<Section title="アカウントを削除する" id="delete-account" tone="danger">
			<Notice tone="warning" title="削除すると元に戻せません">
				<ul className="plain-list">
					<li>読書記録、手入力した本、パスキー、復旧コードを、ただちにすべて削除します。</li>
					<li>
						<strong>
							ユーザーネーム @{me.username} は、あなたを含め誰も二度と使えなくなります。
						</strong>
						（過去のリンクが別人のページを指さないようにするためです）
					</li>
					<li>
						<strong>すでに X に投稿した内容は、libx からは消せません。</strong>
						必要なら、X の側で削除してください。埋め込み先やアーカイブに残ったものも消せません。
					</li>
					<li>必要なら、先にデータをエクスポートしてください。</li>
				</ul>
			</Notice>
			<form className="form" onSubmit={submit} noValidate>
				<TextField
					label={`確認のため、ユーザーネーム（${me.username}）を入力してください`}
					name="confirm_username"
					value={confirm}
					onChange={(event) => setConfirm(event.target.value)}
					autoComplete="off"
					autoCapitalize="none"
					spellCheck={false}
					maxLength={64}
				/>
				<ErrorNotice error={remove.error} />
				<div className="button-row">
					<Button type="submit" variant="danger" pending={remove.pending} disabled={!matches}>
						アカウントを削除する
					</Button>
				</div>
			</form>
		</Section>
	);
}
