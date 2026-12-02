import type { Visibility } from "@libx/shared";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { useMe, useSession } from "../../auth/session";
import { Button, ChoiceGroup, ErrorNotice, Notice, Section } from "../../components/ui";
import { useAction, useInlineEditor } from "../../lib/hooks";
import { Link } from "../../router/router";

/** 非公開化の扱いの説明（architecture.md 6章の文言。数字は「60秒」だけを使う）。 */
export const VISIBILITY_NOTE =
	"非公開にすると、libx はただちに配信を止めます。直前に閲覧していた人の画面には最大60秒残ることがあります。すでに第三者（X のカード、埋め込み先、アーカイブ）が取得・保存したものは、libx からは消せません。";

/**
 * 図書館の公開設定。ふだんは「いまの状態」を1行で示し、「変更」を押したときだけ選択肢を出す。
 * 選ぶだけでは保存しない（矢印キーで選択が動くだけで公開されないように）。「保存する」で確定する。
 * 何が公開されるか・非公開にしても消せないものの告知は、選んだ時点（保存の直前）に出す。
 */
export function VisibilitySection() {
	const v1 = useApi();
	const me = useMe();
	const { refresh } = useSession();
	const editor = useInlineEditor();
	const editing = editor.editing;
	const [choice, setChoice] = useState<Visibility>(me.profile_visibility);
	const [saved, setSaved] = useState(false);
	const changed = choice !== me.profile_visibility;
	const noticeId = useId();

	const save = useAction(async () => {
		if (!changed) return;
		await call(v1.me.$patch({ json: { profile_visibility: choice } }));
		await refresh();
		setSaved(true);
		editor.close();
	});

	const submit = (event: FormEvent) => {
		event.preventDefault();
		void save.run();
	};

	const isPublic = me.profile_visibility === "public";
	return (
		<Section title="公開設定" id="visibility">
			<ul className="rows">
				<li className="row">
					<span className="row__label">図書館</span>
					<span className="row__value" role="status">
						{isPublic ? "公開中です。" : "いまは非公開です。"}
						{saved && !editing ? <span className="tag">保存しました</span> : null}
					</span>
					<span className="row__actions">
						{
							<Button
								small
								ref={editor.trigger}
								hidden={editing}
								onClick={() => {
									setChoice(me.profile_visibility);
									setSaved(false);
									editor.open();
								}}
							>
								変更
							</Button>
						}
					</span>
					{editing ? (
						<form
							className="row__panel"
							onSubmit={submit}
							noValidate
							aria-busy={save.pending}
							aria-label="図書館の公開設定の変更"
						>
							<ChoiceGroup
								legend="図書館を"
								name="profile-visibility"
								value={choice}
								onChange={(value) => {
									setChoice(value);
									save.clearError();
								}}
								options={[
									{
										value: "private",
										label: "非公開にする",
										description: "本棚は自分だけが見られます。",
									},
									{
										value: "public",
										label: "公開する",
										description: "誰でも図書館のページを見られ、自分のサイトに埋め込めます。",
									},
								]}
							/>
							{changed && choice === "public" ? (
								<Notice
									tone="warning"
									role="status"
									id={noticeId}
									title="保存すると、次の内容が誰にでも見えるようになります"
								>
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
											公開ページ（/users/{me.username}）、埋め込み、公開 API
											のどれからも取得できます。検索エンジンには載らない設定（noindex）にしています。
										</li>
									</ul>
									<p>{VISIBILITY_NOTE}</p>
								</Notice>
							) : null}
							{changed && choice === "private" ? (
								<Notice role="status" id={noticeId}>
									<p>
										保存すると、公開ページ・埋め込み・公開 API
										はすべて「表示できません」になります。
									</p>
									<p>{VISIBILITY_NOTE}</p>
								</Notice>
							) : null}
							<ErrorNotice error={save.error} />
							<div className="button-row">
								{/* 告知を保存ボタンに結ぶ: Tab で保存ボタンに来たときに、告知が読み上げられる */}
								<Button
									type="submit"
									variant="primary"
									pending={save.pending}
									inactive={!changed}
									aria-describedby={changed ? noticeId : undefined}
								>
									公開設定を保存する
								</Button>
								<Button onClick={() => editor.close()}>やめる</Button>
							</div>
						</form>
					) : null}
				</li>
				{isPublic ? (
					<li className="row">
						<span className="row__label">公開ページ</span>
						<span className="row__value user-text">
							<Link to={`/users/${me.username}`}>/users/{me.username}</Link>
						</span>
						<span className="row__actions" />
					</li>
				) : null}
			</ul>
		</Section>
	);
}
