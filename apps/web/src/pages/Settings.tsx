import { useEffect } from "react";
import { Notice, PageHeader } from "../components/ui";
import { useDocumentTitle } from "../lib/hooks";
import { useLocation } from "../router/router";
import { DeleteAccountSection, ExportSection } from "./settings/AccountSections";
import { EmbedSection } from "./settings/EmbedSection";
import { PasskeysSection } from "./settings/PasskeysSection";
import { ProfileSection } from "./settings/ProfileSection";
import { RecoveryCodesSection } from "./settings/RecoveryCodesSection";
import { SessionsSection } from "./settings/SessionsSection";
import { VisibilitySection } from "./settings/VisibilitySection";

const SECTIONS: ReadonlyArray<{ id: string; label: string }> = [
	{ id: "profile", label: "プロフィール" },
	{ id: "visibility", label: "公開設定" },
	{ id: "embed", label: "埋め込み" },
	{ id: "passkeys", label: "パスキー" },
	{ id: "recovery-codes", label: "復旧コード" },
	{ id: "sessions", label: "ログイン中の端末" },
	{ id: "export", label: "エクスポート" },
	{ id: "delete-account", label: "アカウント削除" },
];

export function Settings() {
	useDocumentTitle("設定");
	const location = useLocation();
	const notice = (location.state as { notice?: unknown } | null)?.notice;

	// `/settings#passkeys` のように開かれたら、その項目まで移動する
	useEffect(() => {
		const id = window.location.hash.slice(1);
		if (SECTIONS.some((section) => section.id === id)) {
			document.getElementById(id)?.scrollIntoView?.();
		}
	}, []);

	return (
		<div className="settings">
			<PageHeader title="設定" />
			{notice === "passkey_added_after_recovery" ? (
				<Notice tone="success" role="status" title="パスキーを追加しました">
					<p>
						通常のログインに切り替わりました。使った復旧コードはもう使えません。
						「復旧コード」で再発行しておくことをおすすめします。心当たりのないパスキーや端末が無いかも確かめてください。
					</p>
				</Notice>
			) : null}
			<nav className="toc" aria-label="設定の項目">
				<ul>
					{SECTIONS.map((section) => (
						<li key={section.id}>
							<a href={`#${section.id}`}>{section.label}</a>
						</li>
					))}
				</ul>
			</nav>
			<ProfileSection />
			<VisibilitySection />
			<EmbedSection />
			<PasskeysSection />
			<RecoveryCodesSection />
			<SessionsSection />
			<ExportSection />
			<DeleteAccountSection />
		</div>
	);
}
