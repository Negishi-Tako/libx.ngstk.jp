import { authorsText, safeCoverUrl, spineText, spineTone } from "@libx/shared";
import { useState } from "react";

export interface BookFace {
	title: string;
	authors: readonly string[];
	coverUrl?: string | undefined;
	isbn13?: string | undefined;
}

/** 背と表紙に共通の色のクラス。出版社ごと（ISBN の無い本は無地）。`tone` は見本の棚用の指定。 */
function toneClass(isbn13: string | undefined, tone?: number): string {
	const value = tone ?? spineTone(isbn13);
	return value === null ? "" : ` tone-${value}`;
}

/**
 * 表紙。決まった枠（2:3）に、書影を切り抜かずに収める。
 * 書影が無い本・読み込めなかった本は、同じ枠に背と同じ色の面を出し、題名と著者を載せる。
 * 題名は親（リンクやボタン）や隣の文字で読み上げるので、ここは装飾として扱う。
 */
export function BookCover({
	title,
	authors,
	coverUrl,
	isbn13,
	size,
}: BookFace & { size?: "small" | "large" }) {
	const [failed, setFailed] = useState(false);
	const src = failed ? undefined : safeCoverUrl(coverUrl);
	const sizeClass = size ? ` cover--${size}` : "";

	if (src) {
		return (
			<span className={`cover${sizeClass}`} aria-hidden="true">
				<img
					className="cover__image"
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
	return (
		<span className={`cover cover--plain${sizeClass}${toneClass(isbn13)}`} aria-hidden="true">
			<span className="cover__title">{title}</span>
			{authors.length > 0 ? <span className="cover__author">{authors[0]}</span> : null}
		</span>
	);
}

/**
 * 背。厚さと高さは全部同じ。題名は縦書き2行まで（欧文だけの題名は横倒しの1行）、著者は下に小さく。
 * 収まらない題名は省略し、全文は親が読み上げ用の名前とキャプションで出す。
 */
export function BookSpine({
	title,
	authors,
	isbn13,
	tone,
	locked = false,
}: BookFace & { tone?: number; locked?: boolean }) {
	const text = spineText(title, authors);
	return (
		<span
			className={`spine${text.latin ? " spine--latin" : ""}${locked ? " spine--locked" : ""}${toneClass(isbn13, tone)}`}
			aria-hidden="true"
		>
			<span className="spine__title">{text.title}</span>
			{text.author !== "" ? <span className="spine__author">{text.author}</span> : null}
		</span>
	);
}

/** 読み上げ用の名前（題名と著者）。 */
export function bookName(title: string, authors: readonly string[]): string {
	return authors.length > 0 ? `${title}（${authorsText(authors)}）` : title;
}
