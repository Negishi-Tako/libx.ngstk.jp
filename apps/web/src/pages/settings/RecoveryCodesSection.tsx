import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { ReauthCancelledError, useReauth } from "../../auth/reauth";
import { useMe, useSession } from "../../auth/session";
import { Dialog } from "../../components/Dialog";
import { RecoveryCodes } from "../../components/RecoveryCodes";
import { Button, ErrorNotice, Section } from "../../components/ui";
import { useAction } from "../../lib/hooks";

export function RecoveryCodesSection() {
	const v1 = useApi();
	const me = useMe();
	const { refresh } = useSession();
	const withReauth = useReauth();
	const [confirming, setConfirming] = useState(false);
	const [codes, setCodes] = useState<readonly string[] | null>(null);

	const regenerate = useAction(async () => {
		setConfirming(false);
		try {
			const result = await withReauth(() => call(v1.me["recovery-codes"].$post({ json: {} })));
			setCodes(result.recovery_codes);
		} catch (error) {
			if (error instanceof ReauthCancelledError) return;
			throw error;
		}
		void refresh();
	});

	return (
		<Section title="復旧コード" id="recovery-codes">
			<ul className="rows">
				<li className="row">
					<span className="row__label">未使用のコード</span>
					<span className="row__value">{me.recovery_codes_remaining} 個</span>
					<span className="row__actions">
						{codes ? null : (
							<Button small pending={regenerate.pending} onClick={() => setConfirming(true)}>
								再発行
							</Button>
						)}
					</span>
					{codes ? (
						<div className="row__panel">
							<RecoveryCodes codes={codes} username={me.username} />
							<div className="button-row">
								<Button onClick={() => setCodes(null)}>保管したので閉じる</Button>
							</div>
						</div>
					) : null}
					{regenerate.error ? (
						<div className="row__panel">
							<ErrorNotice error={regenerate.error} />
						</div>
					) : null}
				</li>
			</ul>
			<p className="field__hint">
				パスキーを使えなくなったときにログインするための、1回ずつ使えるコードです。
			</p>

			{/* 告知は、実行の直前（確認ダイアログ）に出す */}
			<Dialog
				open={confirming}
				title="復旧コードを再発行しますか"
				onClose={() => setConfirming(false)}
				description={
					<>
						<p>再発行すると、いま持っている復旧コードはすべて使えなくなります。</p>
						<p>
							新しいコードは、この後の画面で1度だけ表示します。
							<strong>パスキーと復旧コードを両方失うと、アカウントは復旧できません。</strong>
						</p>
					</>
				}
			>
				<div className="dialog__actions">
					<Button onClick={() => setConfirming(false)}>やめる</Button>
					<Button variant="primary" onClick={() => void regenerate.run()}>
						再発行する
					</Button>
				</div>
			</Dialog>
		</Section>
	);
}
