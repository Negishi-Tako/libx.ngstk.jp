import type { PasskeyItem } from "@libx/shared";
import { checkPasskeyLabel, LIMITS } from "@libx/shared";
import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { defaultPasskeyLabel, useAddPasskey } from "../../auth/add-passkey";
import { ReauthCancelledError, useReauth } from "../../auth/reauth";
import { useSession } from "../../auth/session";
import { Dialog } from "../../components/Dialog";
import { Button, ErrorNotice, Loading, Section, TextField } from "../../components/ui";
import { formatTimestamp } from "../../lib/dates";
import { useAction, useLoad } from "../../lib/hooks";
import { passkeyLabelMessage } from "../../lib/messages";

function PasskeyRow({
	passkey,
	canDelete,
	onRenamed,
	onDeleted,
}: {
	passkey: PasskeyItem;
	canDelete: boolean;
	onRenamed: (passkey: PasskeyItem) => void;
	onDeleted: () => void;
}) {
	const v1 = useApi();
	const withReauth = useReauth();
	const [editing, setEditing] = useState(false);
	const [label, setLabel] = useState(passkey.label);
	const check = checkPasskeyLabel(label);
	const param = { id: passkey.id };

	const rename = useAction(async () => {
		if (!check.ok) return;
		onRenamed(await call(v1.me.passkeys[":id"].$patch({ param, json: { label: check.value } })));
		setEditing(false);
	});

	const [confirming, setConfirming] = useState(false);
	const remove = useAction(async () => {
		setConfirming(false);
		try {
			await withReauth(() => call(v1.me.passkeys[":id"].$delete({ param })));
		} catch (error) {
			if (error instanceof ReauthCancelledError) return;
			throw error;
		}
		onDeleted();
	});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (check.ok) void rename.run();
	};

	return (
		<li className="row row--item">
			<div className="row__value">
				<p className="user-text">{passkey.label}</p>
				<p className="row__meta">
					追加 {formatTimestamp(passkey.created_at)}
					{passkey.last_used_at ? ` ・ 最後に使用 ${formatTimestamp(passkey.last_used_at)}` : ""}
					{passkey.backed_up ? " ・ 端末間で同期" : ""}
				</p>
			</div>
			<div className="row__actions">
				{editing ? null : (
					<>
						<Button
							small
							onClick={() => setEditing(true)}
							aria-label={`「${passkey.label}」の名前を変える`}
						>
							名前を変える
						</Button>
						<Button
							small
							variant="danger-quiet"
							pending={remove.pending}
							disabled={!canDelete}
							onClick={() => setConfirming(true)}
							aria-label={`「${passkey.label}」を削除する`}
						>
							削除
						</Button>
					</>
				)}
			</div>
			{editing ? (
				<form className="row__panel form--inline" onSubmit={submit} noValidate>
					<TextField
						label="パスキーの名前"
						value={label}
						onChange={(event) => setLabel(event.target.value)}
						maxLength={200}
						required
						error={check.ok ? undefined : passkeyLabelMessage(check.reason)}
					/>
					<div className="button-row">
						<Button type="submit" variant="primary" pending={rename.pending} disabled={!check.ok}>
							保存
						</Button>
						<Button
							onClick={() => {
								setEditing(false);
								setLabel(passkey.label);
							}}
						>
							やめる
						</Button>
					</div>
				</form>
			) : null}
			{/* 取り消せない操作なので、実行の前に確かめる（この後、必要なら再認証を求める） */}
			<Dialog
				open={confirming}
				title="パスキーを削除しますか"
				onClose={() => setConfirming(false)}
				description={
					<>
						<p className="user-text">「{passkey.label}」を削除します。元に戻せません。</p>
						<p>
							このパスキーを登録した端末では、削除した後はこのパスキーでログインできなくなります。別の端末のパスキーを消そうとしていないか、名前を確かめてください。
						</p>
					</>
				}
			>
				<div className="dialog__actions">
					<Button onClick={() => setConfirming(false)}>やめる</Button>
					<Button variant="danger" onClick={() => void remove.run()}>
						削除する
					</Button>
				</div>
			</Dialog>
			{rename.error || remove.error ? (
				<div className="row__panel">
					<ErrorNotice error={rename.error} />
					<ErrorNotice error={remove.error} />
				</div>
			) : null}
		</li>
	);
}

export function PasskeysSection() {
	const v1 = useApi();
	const { refresh } = useSession();
	const addPasskey = useAddPasskey();
	const withReauth = useReauth();
	const passkeys = useLoad(() => call(v1.me.passkeys.$get()), "passkeys");
	const [label, setLabel] = useState(defaultPasskeyLabel);
	const [added, setAdded] = useState(false);
	const [adding, setAdding] = useState(false);
	const check = checkPasskeyLabel(label);

	const add = useAction(async () => {
		if (!check.ok) return;
		setAdded(false);
		// 通常のログイン中のパスキー追加は、再認証（10分以内の本人確認）が要る
		try {
			await withReauth(() => addPasskey(check.value));
		} catch (error) {
			if (error instanceof ReauthCancelledError) return;
			throw error;
		}
		setAdded(true);
		setAdding(false);
		passkeys.reload();
		void refresh();
	});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (check.ok) void add.run();
	};

	const items = passkeys.state.status === "ready" ? passkeys.state.data.items : [];
	const full = items.length >= LIMITS.passkeysPerUser;

	return (
		<Section title="パスキー" id="passkeys">
			{passkeys.state.status === "loading" ? <Loading /> : null}
			{passkeys.state.status === "error" ? <ErrorNotice error={passkeys.state.error} /> : null}
			{passkeys.state.status === "ready" ? (
				<ul className="rows" aria-label="登録済みのパスキー">
					{items.map((passkey) => (
						<PasskeyRow
							key={passkey.id}
							passkey={passkey}
							canDelete={items.length > 1}
							onRenamed={(next) =>
								passkeys.setData((current) => ({
									items: current.items.map((item) => (item.id === next.id ? next : item)),
								}))
							}
							onDeleted={() => {
								passkeys.reload();
								void refresh();
							}}
						/>
					))}
				</ul>
			) : null}
			{items.length === 1 ? (
				<p className="field__hint">
					パスキーが1つだけです（最後の1つは削除できません）。別の端末にも追加しておくと、この端末を失くしてもログインできます。
				</p>
			) : null}

			{adding ? (
				<form className="form form--inline" onSubmit={submit} noValidate>
					<TextField
						label="追加するパスキーの名前"
						value={label}
						onChange={(event) => setLabel(event.target.value)}
						maxLength={200}
						required
						hint="どの端末のパスキーか、あとで見分けるための名前です。"
						error={check.ok ? undefined : passkeyLabelMessage(check.reason)}
					/>
					<div className="button-row">
						<Button type="submit" variant="primary" pending={add.pending} disabled={!check.ok}>
							この端末に追加する
						</Button>
						<Button onClick={() => setAdding(false)}>やめる</Button>
					</div>
				</form>
			) : (
				<div className="button-row">
					<Button
						disabled={full}
						onClick={() => {
							setAdded(false);
							setAdding(true);
						}}
					>
						パスキーを追加
					</Button>
					<span className="field__status" role="status">
						{added ? "パスキーを追加しました" : ""}
						{full ? `パスキーは ${LIMITS.passkeysPerUser} 個までです。` : ""}
					</span>
				</div>
			)}
			<ErrorNotice error={add.error} />
		</Section>
	);
}
