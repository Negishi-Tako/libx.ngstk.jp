import type { ShelfItem } from "../components/Shelf";
import { Shelf } from "../components/Shelf";
import { buttonClass } from "../components/ui";
import { useDocumentTitle } from "../lib/hooks";
import { Link } from "../router/router";

/**
 * 見本の棚に並べる本（著作権の切れた作品の題名）。
 * 見本なので ISBN は無い。色は、本物の棚で「出版社ごとに色が決まる」様子が分かるように指定している。
 */
const SAMPLE_BOOKS: ReadonlyArray<[title: string, author: string, tone: number]> = [
	["吾輩は猫である", "夏目漱石", 0],
	["こころ", "夏目漱石", 0],
	["銀河鉄道の夜", "宮沢賢治", 2],
	["羅生門", "芥川龍之介", 1],
	["山月記", "中島敦", 1],
	["檸檬", "梶井基次郎", 4],
	["高野聖", "泉鏡花", 3],
	["走れメロス", "太宰治", 5],
	["風立ちぬ", "堀辰雄", 2],
	["舞姫", "森鷗外", 0],
	["遠野物語", "柳田國男", 4],
];

const SAMPLE_ITEMS: ShelfItem[] = SAMPLE_BOOKS.map(([title, author, tone]) => ({
	key: title,
	title,
	authors: [author],
	tone,
}));

export function Landing() {
	useDocumentTitle("");
	return (
		<div className="landing">
			<section className="hero">
				<h1 className="hero__title">
					読んだ本が、
					<wbr />
					あなたの図書館になる。
				</h1>
				<p className="hero__lead">
					読み始めた本と読み終えた本を記録して、本棚に並べる読書記録サービスです。
				</p>
				<div className="button-row">
					<Link className={buttonClass("primary")} to="/signup">
						図書館をつくる
					</Link>
					<Link className={buttonClass("secondary")} to="/login">
						ログイン
					</Link>
				</div>
			</section>

			<div aria-hidden="true">
				<Shelf label="見本の棚" items={SAMPLE_ITEMS} />
			</div>

			<section className="features" aria-label="libx でできること">
				<div className="feature">
					<h2 className="section__title">本を棚に並べる</h2>
					<p>題名や ISBN で本を探して記録します。見つからない本は手で入力できます。</p>
				</div>
				<div className="feature">
					<h2 className="section__title">公開するかは自分で決める</h2>
					<p>はじめは非公開です。公開した本棚は、自分のサイトに埋め込めます。</p>
				</div>
				<div className="feature">
					<h2 className="section__title">パスワードなしで使える</h2>
					<p>ログインはパスキーだけ。メールアドレスもパスワードも預かりません。</p>
				</div>
			</section>
		</div>
	);
}
