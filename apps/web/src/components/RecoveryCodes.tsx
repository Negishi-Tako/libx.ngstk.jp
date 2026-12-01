import { useEffect, useRef, useState } from "react";
import { useLeaveGuard } from "../router/router";
import { Button, Notice } from "./ui";

export const LEAVE_MESSAGE =
	"この画面を離れると、復旧コードは二度と表示されません。保管が済んでいれば移動してください。移動しますか？";

/**
 * 復旧コードの表示（登録の直後と、再発行の直後の1回だけ）。
 * 保管の注意を強調する（implementation-plan.md M6b）。
 */
export function RecoveryCodes({ codes, username }: { codes: readonly string[]; username: string }) {
	const [copied, setCopied] = useState(false);
	const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
	const list = useRef<HTMLOListElement>(null);
	// コードは1度しか表示しない。保管する前に画面を離れようとしたら確認する
	useLeaveGuard(LEAVE_MESSAGE);
	const text = `libx 復旧コード（@${username}）\n\n${codes.join("\n")}\n\n各コードは1回だけ使えます。パスワードと同じように厳重に保管してください。\n`;

	// ダウンロード用の URL は、表示している間だけ作る
	useEffect(() => {
		if (typeof URL.createObjectURL !== "function") return;
		const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
		setDownloadUrl(url);
		return () => URL.revokeObjectURL(url);
	}, [text]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
		} catch {
			// クリップボードが使えない環境では、コードを選択状態にして手動でコピーできるようにする
			const selection = window.getSelection();
			if (selection && list.current) {
				selection.removeAllRanges();
				const range = document.createRange();
				range.selectNodeContents(list.current);
				selection.addRange(range);
			}
		}
	};

	return (
		<div className="recovery-codes">
			<Notice tone="warning" title="この画面は1度しか表示されません。必ず今、保管してください。">
				<ul className="plain-list">
					<li>
						<strong>パスワードと同等以上に厳重に保管してください。</strong>
						紙に書く、パスワード管理ソフトに入れるなど、他人の目に触れない場所に置いてください。
					</li>
					<li>
						<strong>復旧コードを盗まれると、アカウントを奪われます。</strong>
						コードだけでログインでき、パスキーの追加・削除やアカウントの削除までできます。
					</li>
					<li>
						<strong>パスキーと復旧コードを両方失うと、アカウントは復旧できません。</strong>
						libx はメールアドレスを預からないため、運営による復旧も行いません。
					</li>
				</ul>
			</Notice>
			<ol className="recovery-codes__list" ref={list} aria-label="復旧コード">
				{codes.map((code) => (
					<li key={code}>
						<code>{code}</code>
					</li>
				))}
			</ol>
			<p className="field__hint">
				各コードは1回だけ使えます。「コピーする」を使うと、端末のクリップボードの履歴や同期に残ることがあります。貼り付けて保管したら、履歴からも消してください。
			</p>
			<div className="button-row">
				<Button onClick={() => void copy()}>コピーする</Button>
				{downloadUrl ? (
					<a
						className="button button--secondary"
						href={downloadUrl}
						download={`libx-recovery-codes-${username}.txt`}
					>
						テキストファイルで保存する
					</a>
				) : null}
				<span className="field__status" aria-live="polite">
					{copied ? "コピーしました" : ""}
				</span>
			</div>
		</div>
	);
}
