import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { ReauthCancelledError, useReauth } from "../../auth/reauth";
import { useMe, useSession } from "../../auth/session";
import { Dialog } from "../../components/Dialog";
import { Button, ErrorNotice, Section, TextField } from "../../components/ui";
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
		<Section title="エクスポート" id="export">
			<ul className="rows">
				<li className="row">
					<span className="row__label">自分のデータ</span>
					<span className="row__value">
						JSON ファイルで保存
						<span className="tag" role="status">
							{done ? "ファイルを保存しました" : ""}
						</span>
					</span>
					<span className="row__actions">
						<Button small pending={exportData.pending} onClick={() => void exportData.run()}>
							エクスポートする
						</Button>
					</span>
					{exportData.error ? (
						<div className="row__panel">
							<ErrorNotice error={exportData.error} />
						</div>
					) : null}
				</li>
			</ul>
		</Section>
	);
}

/**
 * アカウントの削除。ふだんは1行だけ出し、不可逆であることなどの告知は、
 * 実行の直前（確認ダイアログ）にまとめて出す。
 */
export function DeleteAccountSection() {
	const v1 = useApi();
	const me = useMe();
	const { clear } = useSession();
	const withReauth = useReauth();
	const navigate = useNavigate();
	const [open, setOpen] = useState(false);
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
	const close = () => {
		setOpen(false);
		setConfirm("");
		remove.clearError();
	};

	return (
		<Section title="アカウントの削除" id="delete-account">
			<ul className="rows">
				<li className="row">
					<span className="row__label">アカウント</span>
					<span className="row__value">すべてのデータを削除します（元に戻せません）</span>
					<span className="row__actions">
						<Button small variant="danger" onClick={() => setOpen(true)}>
							削除する…
						</Button>
					</span>
				</li>
			</ul>

			<Dialog
				open={open}
				title="アカウントを削除しますか"
				onClose={close}
				description={
					<ul className="plain-list small">
						<li>
							読書記録、手入力した本、パスキー、復旧コードを、ただちにすべて削除します。元に戻せません。
						</li>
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
						<li>必要なら、先に「エクスポート」でデータを保存してください。</li>
					</ul>
				}
			>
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
					<div className="dialog__actions">
						<Button onClick={close}>やめる</Button>
						<Button type="submit" variant="danger" pending={remove.pending} disabled={!matches}>
							アカウントを削除する
						</Button>
					</div>
				</form>
			</Dialog>
		</Section>
	);
}
