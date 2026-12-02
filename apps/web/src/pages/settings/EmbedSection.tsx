import type { EmbedTheme, EmbedView } from "@libx/shared";
import { recommendedEmbedSize } from "@libx/shared";
import { useId, useState } from "react";
import { useMe } from "../../auth/session";
import { ExternalIcon } from "../../components/icons";
import { Button, Notice, Section } from "../../components/ui";
import { buildEmbedCode, EMBED_LIMIT_CHOICES, embedPreviewPath } from "../../lib/embed";

export function EmbedSection() {
	const me = useMe();
	const id = useId();
	const [open, setOpen] = useState(false);
	const [view, setView] = useState<EmbedView>("shelf");
	const [limit, setLimit] = useState(12);
	const [theme, setTheme] = useState<EmbedTheme>("light");
	const [copied, setCopied] = useState(false);

	const input = { username: me.username, view, limit, theme };
	const code = buildEmbedCode(input);
	const size = recommendedEmbedSize(view, limit);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(code);
			setCopied(true);
		} catch {
			const field = document.getElementById(`${id}-code`);
			if (field instanceof HTMLTextAreaElement) field.select();
		}
	};
	const change = <T,>(setter: (value: T) => void) => {
		return (value: T) => {
			setter(value);
			setCopied(false);
		};
	};

	return (
		<Section title="埋め込み" id="embed">
			<ul className="rows">
				<li className="row">
					<span className="row__label">自分のサイトに表示</span>
					<span className="row__value">本棚を表示するコード（iframe）</span>
					<span className="row__actions">
						<Button small aria-expanded={open} onClick={() => setOpen((value) => !value)}>
							{open ? "閉じる" : "コードを作る"}
						</Button>
					</span>
					{open ? (
						<div className="row__panel">
							{me.profile_visibility === "public" ? null : (
								<Notice tone="warning">
									<p>図書館が非公開のあいだは、埋め込み先には「表示できません」と表示されます。</p>
								</Notice>
							)}
							<div className="field-row">
								<div className="field">
									<label className="field__label" htmlFor={`${id}-view`}>
										表示する内容
									</label>
									<select
										id={`${id}-view`}
										className="field__input"
										value={view}
										onChange={(event) =>
											change(setView)(event.target.value === "reading" ? "reading" : "shelf")
										}
									>
										<option value="shelf">読み終えた本</option>
										<option value="reading">読んでいる本</option>
									</select>
								</div>
								<div className="field">
									<label className="field__label" htmlFor={`${id}-limit`}>
										冊数
									</label>
									<select
										id={`${id}-limit`}
										className="field__input"
										value={limit}
										onChange={(event) => change(setLimit)(Number(event.target.value))}
									>
										{EMBED_LIMIT_CHOICES.map((choice) => (
											<option key={choice} value={choice}>
												{choice} 冊まで
											</option>
										))}
									</select>
								</div>
								<div className="field">
									<label className="field__label" htmlFor={`${id}-theme`}>
										色
									</label>
									<select
										id={`${id}-theme`}
										className="field__input"
										value={theme}
										onChange={(event) =>
											change(setTheme)(event.target.value === "dark" ? "dark" : "light")
										}
									>
										<option value="light">明るい</option>
										<option value="dark">暗い</option>
									</select>
								</div>
							</div>
							<div className="field">
								<label className="field__label" htmlFor={`${id}-code`}>
									埋め込みコード
								</label>
								<p className="field__hint" id={`${id}-hint`}>
									推奨の大きさは 幅 {size.width}px・高さ {size.height}px
									です。高さは自動では変わらないので、貼り付け先に合わせて width と height
									の値を調整してください。
								</p>
								<textarea
									id={`${id}-code`}
									className="field__input field__input--code"
									readOnly
									rows={4}
									value={code}
									aria-describedby={`${id}-hint`}
									onFocus={(event) => event.target.select()}
								/>
							</div>
							<div className="button-row">
								<Button onClick={() => void copy()}>コードをコピーする</Button>
								<a
									className="button button--quiet"
									href={embedPreviewPath(input)}
									target="_blank"
									rel="noopener noreferrer"
								>
									表示を確かめる
									<ExternalIcon />
								</a>
								<span className="field__status" role="status">
									{copied ? "コピーしました" : ""}
								</span>
							</div>
						</div>
					) : null}
				</li>
			</ul>
		</Section>
	);
}
