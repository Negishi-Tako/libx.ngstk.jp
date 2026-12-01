import type { Visibility } from "@libx/shared";
import type { FormEvent } from "react";
import { useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { useMe, useSession } from "../../auth/session";
import { Button, ChoiceGroup, ErrorNotice, Notice, Section } from "../../components/ui";
import { useAction } from "../../lib/hooks";
import { Link } from "../../router/router";

/** 非公開化の扱いの説明（architecture.md 6章の文言。数字は「60秒」だけを使う）。 */
export const VISIBILITY_NOTE =
	"非公開にすると、libx はただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。すでに第三者（X のカード、埋め込み先、アーカイブ）が取得・保存したものは、libx からは消せません。";

export function VisibilitySection() {
	const v1 = useApi();
	const me = useMe();
	const { refresh } = useSession();
	// 選ぶだけでは保存しない（矢印キーで選択が動くだけで公開されないように）。「保存する」で確定する
	const [choice, setChoice] = useState<Visibility>(me.profile_visibility);
	const [saved, setSaved] = useState(false);
	const changed = choice !== me.profile_visibility;

	const save = useAction(async () => {
		if (!changed) return;
		await call(v1.me.$patch({ json: { profile_visibility: choice } }));
		await refresh();
		setSaved(true);
	});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		void save.run();
	};

	return (
		<Section title="公開設定" id="visibility">
			<form className="form" onSubmit={submit} noValidate aria-busy={save.pending}>
				<ChoiceGroup
					legend="図書館を"
					name="profile-visibility"
					value={choice}
					onChange={(value) => {
						setChoice(value);
						setSaved(false);
						save.clearError();
					}}
					options={[
						{
							value: "private",
							label: "非公開にする",
							description:
								"本棚は自分だけが見られます。公開ページと埋め込みは「表示できません」になります。",
						},
						{
							value: "public",
							label: "公開する",
							description:
								"誰でも図書館のページを見られ、埋め込みや公開 API でも取得できます。非公開にした記録は表示されません。",
						},
					]}
				/>
				{changed && choice === "public" ? (
					<Notice tone="warning" title="保存すると、次の内容が誰にでも見えるようになります">
						<ul className="plain-list">
							<li>
								表示名（{me.display_name}）とユーザーネーム（@{me.username}）
							</li>
							<li>
								「非公開」にしていない読書記録すべて（本の題名・著者・出版社、読み始めた日、読み終えた日）と、その冊数。
								いまの記録は全部で {me.counts.total}{" "}
								冊で、このうち「非公開」にしていないものが公開されます。
							</li>
							<li>
								公開ページ（/users/{me.username}）、埋め込み、公開 API のどれからも取得できます。
							</li>
						</ul>
					</Notice>
				) : null}
				{changed && choice === "private" ? (
					<Notice tone="info">
						<p>保存すると、公開ページ・埋め込み・公開 API はすべて「表示できません」になります。</p>
					</Notice>
				) : null}
				<p className="field__hint">{VISIBILITY_NOTE}</p>
				<p className="field__hint">
					公開した図書館は、検索エンジンには載らない設定（noindex）にしています。
				</p>
				<ErrorNotice error={save.error} />
				<div className="button-row">
					<Button type="submit" variant="primary" pending={save.pending} inactive={!changed}>
						公開設定を保存する
					</Button>
					<span className="field__status" role="status">
						{saved && !changed ? "保存しました" : ""}
					</span>
				</div>
			</form>
			<p className="field__status" role="status">
				{me.profile_visibility === "public" ? (
					<>
						公開中です。<Link to={`/users/${me.username}`}>公開ページを見る</Link>
					</>
				) : (
					"いまは非公開です。"
				)}
			</p>
		</Section>
	);
}
