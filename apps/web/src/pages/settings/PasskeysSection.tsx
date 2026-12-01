import type { PasskeyItem } from "@libx/shared";
import { checkPasskeyLabel, LIMITS } from "@libx/shared";
import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { defaultPasskeyLabel, useAddPasskey } from "../../auth/add-passkey";
import { ReauthCancelledError, useReauth } from "../../auth/reauth";
import { useSession } from "../../auth/session";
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

	const remove = useAction(async () => {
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
		<li className="row">
			{editing ? (
				<form className="form form--inline" onSubmit={submit} noValidate>
					<TextField
						label="パスキーの名前"
						value={label}
						onChange={(event) => setLabel(event.target.value)}
						maxLength={200}
						required
						error={check.ok ? undefined : passkeyLabelMessage(check.reason)}
					/>
					<Button
						type="submit"
						small
						variant="primary"
						pending={rename.pending}
						disabled={!check.ok}
					>
						保存
					</Button>
					<Button
						small
						onClick={() => {
							setEditing(false);
							setLabel(passkey.label);
						}}
					>
						やめる
					</Button>
				</form>
			) : (
				<>
					<div className="row__main">
						<p className="row__title">{passkey.label}</p>
						<p className="row__meta">
							追加 {formatTimestamp(passkey.created_at)}
							{passkey.last_used_at
								? ` ・ 最後に使用 ${formatTimestamp(passkey.last_used_at)}`
								: ""}
							{passkey.backed_up ? " ・ 端末間で同期" : ""}
						</p>
					</div>
					<div className="row__actions">
						<Button
							small
							onClick={() => setEditing(true)}
							aria-label={`「${passkey.label}」の名前を変える`}
						>
							名前を変える
						</Button>
						<Button
							small
							variant="danger"
							pending={remove.pending}
							disabled={!canDelete}
							onClick={() => void remove.run()}
							aria-label={`「${passkey.label}」を削除する`}
						>
							削除
						</Button>
					</div>
				</>
			)}
			<ErrorNotice error={rename.error} />
			<ErrorNotice error={remove.error} />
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
		<Section
			title="パスキー"
			id="passkeys"
			description={
				<p>
					ログインに使うパスキーです。別の端末やセキュリティキーにも登録しておくと、端末を失くしてもログインできます（
					{LIMITS.passkeysPerUser} 個まで）。
				</p>
			}
		>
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
				<p className="field__hint">最後の1つのパスキーは削除できません。</p>
			) : null}

			<form className="form form--inline" onSubmit={submit} noValidate>
				<TextField
					label="追加するパスキーの名前"
					value={label}
					onChange={(event) => setLabel(event.target.value)}
					maxLength={200}
					required
					error={check.ok ? undefined : passkeyLabelMessage(check.reason)}
					status={added ? "パスキーを追加しました" : null}
				/>
				<Button type="submit" pending={add.pending} disabled={!check.ok || full}>
					パスキーを追加する
				</Button>
			</form>
			{full ? <p className="field__hint">パスキーの数が上限に達しています。</p> : null}
			<ErrorNotice error={add.error} />
		</Section>
	);
}
