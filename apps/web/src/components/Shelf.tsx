import type { ReactNode } from "react";
import { Link } from "../router/router";
import type { BookFace } from "./BookFigure";
import { BookFigure, bookName } from "./BookFigure";
import { LockIcon } from "./icons";

export interface ShelfItem extends BookFace {
	key: string;
	/** 非公開の記録（本人の本棚でだけ印を付ける）。 */
	isPrivate?: boolean;
	/** 記録の詳細へのリンク（本人の本棚）。 */
	to?: string;
	/** 押したときの動作（公開ページで本の情報を開く）。 */
	onSelect?: () => void;
}

/**
 * 本棚。本は棚板の上に並び、幅に収まらなければ次の段に折り返す（段ごとに棚板が付く）。
 */
export function Shelf({
	label,
	items,
	plate,
}: {
	label: string;
	items: readonly ShelfItem[];
	/** 棚の上に付ける札（「2026年 12冊」など）。 */
	plate?: ReactNode;
}) {
	return (
		<div className="bookcase">
			{plate ? <div className="bookcase__plate">{plate}</div> : null}
			<ul className="shelf" aria-label={label}>
				{items.map((item) => {
					const name = `${bookName(item.title, item.authors)}${item.isPrivate ? "、非公開" : ""}`;
					const figure = (
						<>
							<BookFigure title={item.title} authors={item.authors} coverUrl={item.coverUrl} />
							{item.isPrivate ? (
								<span className="shelf__badge">
									<LockIcon />
								</span>
							) : null}
							{/* 読み上げ用の名前。背表紙の文字は装飾（途中で切れることがある）なので、全文をここに置く */}
							<span className="visually-hidden">{name}</span>
						</>
					);
					return (
						<li className="shelf__slot" key={item.key}>
							{item.to ? (
								<Link className="shelf__book" to={item.to} title={item.title}>
									{figure}
								</Link>
							) : (
								<button
									type="button"
									className="shelf__book"
									title={item.title}
									onClick={item.onSelect}
								>
									{figure}
								</button>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

/** まだ本が無いときの、空の棚。 */
export function EmptyShelf({ children }: { children: ReactNode }) {
	return (
		<div className="bookcase bookcase--empty">
			<div className="shelf shelf--empty">
				<div className="shelf__empty-message">{children}</div>
			</div>
		</div>
	);
}
