import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { ReauthCancelledError, useReauth } from "../../auth/reauth";
import { useMe, useSession } from "../../auth/session";
import { RecoveryCodes } from "../../components/RecoveryCodes";
import { Button, ErrorNotice, Section } from "../../components/ui";
import { useAction } from "../../lib/hooks";

export function RecoveryCodesSection() {
	const v1 = useApi();
	const me = useMe();
	const { refresh } = useSession();
	const withReauth = useReauth();
	const [codes, setCodes] = useState<readonly string[] | null>(null);

	const regenerate = useAction(async () => {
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
		<Section
			title="復旧コード"
			id="recovery-codes"
			description={
				<p>
					パスキーを使えなくなったときにログインするための、1回ずつ使えるコードです。
					<strong>パスキーと復旧コードを両方失うと、アカウントは復旧できません。</strong>
				</p>
			}
		>
			<p>
				未使用の復旧コード: <strong>{me.recovery_codes_remaining} 個</strong>
			</p>
			{codes ? (
				<>
					<RecoveryCodes codes={codes} username={me.username} />
					<div className="button-row">
						<Button onClick={() => setCodes(null)}>保管したので閉じる</Button>
					</div>
				</>
			) : (
				<>
					<p className="field__hint">
						再発行すると、いま持っている復旧コードはすべて使えなくなります。
					</p>
					<ErrorNotice error={regenerate.error} />
					<div className="button-row">
						<Button pending={regenerate.pending} onClick={() => void regenerate.run()}>
							復旧コードを再発行する
						</Button>
					</div>
				</>
			)}
		</Section>
	);
}
