import { authorsText } from "@libx/shared";
import type { ReactNode } from "react";
import { useState } from "react";
import { Link } from "../router/router";
import type { BookFace } from "./BookFigure";
import { BookSpine, bookName } from "./BookFigure";
import { LockIcon } from "./icons";

export interface ShelfItem extends BookFace {
	key: string;
	/** 非公開の記録（本人の本棚でだけ印を付ける）。 */
	isPrivate?: boolean;
	/** 記録の詳細へのリンク（本人の本棚）。 */
	to?: string;
	/** 押したときの動作（公開ページで本の情報を開く）。 */
	onSelect?: () => void;
	/** 見本の棚用の色の指定。 */
	tone?: number;
}

/**
 * 棚。本は背を向けて並び、幅に収まらなければ次の段に折り返す（段ごとに棚板の線が付く）。
 * 背に収まらない題名があるので、カーソルを合わせた本・フォーカスした本の題名と著者の全文を、
 * 棚の下の1行に出す（読み上げには、各本の名前として全文が入っている）。
 */
export function Shelf({ label, items }: { label: string; items: readonly ShelfItem[] }) {
	const [active, setActive] = useState<ShelfItem | null>(null);
	return (
		<div>
			<ul className="shelf" aria-label={label}>
				{items.map((item) => {
					const name = `${bookName(item.title, item.authors)}${item.isPrivate ? "、非公開" : ""}`;
					const figure = (
						<>
							{item.isPrivate ? (
								<span className="shelf__lock">
									<LockIcon />
								</span>
							) : null}
							<BookSpine
								title={item.title}
								authors={item.authors}
								isbn13={item.isbn13}
								locked={item.isPrivate ?? false}
								{...(item.tone === undefined ? {} : { tone: item.tone })}
							/>
							{/* 読み上げ用の名前。背の文字は装飾（途中で切れることがある）なので、全文をここに置く */}
							<span className="visually-hidden">{name}</span>
						</>
					);
					const handlers = {
						onMouseEnter: () => setActive(item),
						onMouseLeave: () => setActive((current) => (current === item ? null : current)),
						onFocus: () => setActive(item),
						onBlur: () => setActive((current) => (current === item ? null : current)),
					};
					return (
						<li className="shelf__slot" key={item.key}>
							{item.to ? (
								<Link className="shelf__book" to={item.to} {...handlers}>
									{figure}
								</Link>
							) : item.onSelect ? (
								<button type="button" className="shelf__book" onClick={item.onSelect} {...handlers}>
									{figure}
								</button>
							) : (
								<span className="shelf__book">{figure}</span>
							)}
						</li>
					);
				})}
			</ul>
			<p className="shelf-caption user-text" aria-hidden="true">
				{active
					? `${active.title}${active.authors.length > 0 ? ` ／ ${authorsText(active.authors)}` : ""}${active.isPrivate ? "（非公開）" : ""}`
					: ""}
			</p>
		</div>
	);
}

/** 年ごとなどの区切りつきの棚。 */
export function ShelfGroup({
	title,
	count,
	children,
}: {
	title: string;
	count: number;
	children: ReactNode;
}) {
	return (
		<div className="shelf-group">
			<h3 className="shelf-group__title">
				{title}
				<span className="shelf-group__count">{count} 冊</span>
			</h3>
			{children}
		</div>
	);
}

/** 本の並べ方の決まりを、1行で示す。 */
export function ShelfRule() {
	return (
		<p className="shelf-rule">
			読んでいる本は表紙、読み終えた本は背で並びます。背の色は出版社ごと（日本と英語圏以外の本は国・言語圏ごと）で、手で入力した本は灰色です。
		</p>
	);
}
