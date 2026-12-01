import { safeCoverUrl } from "@libx/shared";
import { useState } from "react";
import { authorsText, clipText, spineLook } from "../lib/book-look";

export interface BookFace {
	title: string;
	authors: readonly string[];
	coverUrl?: string | undefined;
}

/**
 * 本1冊の見た目。書影があれば表紙を、無ければ題名から作った背表紙を描く。
 * 書影の読み込みに失敗したときも背表紙に切り替える。
 * 題名は親（リンクやボタン）の名前として読み上げるので、ここは装飾として扱う。
 */
export function BookFigure({ title, authors, coverUrl }: BookFace) {
	const [failed, setFailed] = useState(false);
	const src = failed ? undefined : safeCoverUrl(coverUrl);

	if (src) {
		return (
			<span className="book book--cover" aria-hidden="true">
				<img
					className="book__image"
					src={src}
					alt=""
					loading="lazy"
					decoding="async"
					referrerPolicy="no-referrer"
					onError={() => setFailed(true)}
				/>
			</span>
		);
	}

	const look = spineLook(title);
	const author = authors[0];
	return (
		<span
			className={`book book--spine spine--tone-${look.tone} spine--w-${look.width} spine--h-${look.height}`}
			aria-hidden="true"
		>
			<span className="spine__title">{clipText(title, 26)}</span>
			{author ? <span className="spine__author">{clipText(author, 5)}</span> : null}
		</span>
	);
}

/** 読み上げ用の名前（題名と著者）。 */
export function bookName(title: string, authors: readonly string[]): string {
	return authors.length > 0 ? `${title}（${authorsText(authors)}）` : title;
}
