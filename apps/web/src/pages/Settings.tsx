import { Notice, PageHeader } from "../components/ui";
import { useDocumentTitle } from "../lib/hooks";
import { Link, Redirect, useLocation } from "../router/router";
import { DeleteAccountSection, ExportSection } from "./settings/AccountSections";
import { EmbedSection } from "./settings/EmbedSection";
import { PasskeysSection } from "./settings/PasskeysSection";
import { ProfileSection } from "./settings/ProfileSection";
import { RecoveryCodesSection } from "./settings/RecoveryCodesSection";
import { SessionsSection } from "./settings/SessionsSection";
import { VisibilitySection } from "./settings/VisibilitySection";

/**
 * 設定は、区分ごとの画面に分ける（1枚の長いページにしない）。URL で直接開ける。
 *
 *   /settings/profile   プロフィール
 *   /settings/sharing   公開と埋め込み
 *   /settings/security  ログインと安全（パスキー、復旧コード、ログイン中の端末）
 *   /settings/data      データ（エクスポート、アカウントの削除）
 */
export const SETTINGS_AREAS = [
	{ id: "profile", label: "プロフィール" },
	{ id: "sharing", label: "公開と埋め込み" },
	{ id: "security", label: "ログインと安全" },
	{ id: "data", label: "データ" },
] as const;

export type SettingsArea = (typeof SETTINGS_AREAS)[number]["id"];

export function isSettingsArea(value: string | undefined): value is SettingsArea {
	return SETTINGS_AREAS.some((area) => area.id === value);
}

export function Settings({ area }: { area: string | undefined }) {
	const location = useLocation();
	const notice = (location.state as { notice?: unknown } | null)?.notice;
	const current = SETTINGS_AREAS.find((entry) => entry.id === area);
	useDocumentTitle(current ? `設定: ${current.label}` : "設定");

	// `/settings` と、知らない区分は、最初の区分へ
	if (!current) return <Redirect to="/settings/profile" state={location.state} />;

	return (
		<div className="page">
			<PageHeader title="設定" />
			<div className="settings">
				<nav className="settings__nav" aria-label="設定の区分">
					<ul>
						{SETTINGS_AREAS.map((entry) => (
							<li key={entry.id}>
								<Link className="settings__link" to={`/settings/${entry.id}`}>
									{entry.label}
								</Link>
							</li>
						))}
					</ul>
				</nav>
				<div className="settings__body">
					{notice === "passkey_added_after_recovery" ? (
						<Notice role="status" title="パスキーを追加しました">
							<p>
								通常のログインに切り替わりました。使った復旧コードはもう使えないので、下の「復旧コード」で再発行しておくことをおすすめします。心当たりのないパスキーや端末が無いかも確かめてください。
							</p>
						</Notice>
					) : null}
					{current.id === "profile" ? <ProfileSection /> : null}
					{current.id === "sharing" ? (
						<>
							<VisibilitySection />
							<EmbedSection />
						</>
					) : null}
					{current.id === "security" ? (
						<>
							<PasskeysSection />
							<RecoveryCodesSection />
							<SessionsSection />
						</>
					) : null}
					{current.id === "data" ? (
						<>
							<ExportSection />
							<DeleteAccountSection />
						</>
					) : null}
				</div>
			</div>
		</div>
	);
}
