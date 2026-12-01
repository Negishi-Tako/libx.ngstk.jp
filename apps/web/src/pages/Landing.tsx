import { BookFigure } from "../components/BookFigure";
import { buttonClass } from "../components/ui";
import { useDocumentTitle } from "../lib/hooks";
import { Link } from "../router/router";

/** 見本の棚に並べる本（著作権の切れた作品の題名）。書影は使わず、背表紙のデザインで見せる。 */
const SAMPLE_BOOKS: ReadonlyArray<{ title: string; authors: string[] }> = [
	{ title: "吾輩は猫である", authors: ["夏目漱石"] },
	{ title: "銀河鉄道の夜", authors: ["宮沢賢治"] },
	{ title: "羅生門", authors: ["芥川龍之介"] },
	{ title: "たけくらべ", authors: ["樋口一葉"] },
	{ title: "山月記", authors: ["中島敦"] },
	{ title: "檸檬", authors: ["梶井基次郎"] },
	{ title: "高野聖", authors: ["泉鏡花"] },
	{ title: "走れメロス", authors: ["太宰治"] },
	{ title: "風立ちぬ", authors: ["堀辰雄"] },
	{ title: "舞姫", authors: ["森鷗外"] },
	{ title: "五重塔", authors: ["幸田露伴"] },
	{ title: "夜明け前", authors: ["島崎藤村"] },
	{ title: "みだれ髪", authors: ["与謝野晶子"] },
	{ title: "遠野物語", authors: ["柳田國男"] },
];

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
					libx は、読み始めた本・読み終えた本を記録して、本棚として並べる読書記録サービスです。
					本棚は自分だけで眺めることも、公開して自分のサイトに埋め込むこともできます。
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

			<div className="bookcase bookcase--sample" aria-hidden="true">
				<ul className="shelf">
					{SAMPLE_BOOKS.map((book) => (
						<li className="shelf__slot" key={book.title}>
							<span className="shelf__book">
								<BookFigure title={book.title} authors={book.authors} />
							</span>
						</li>
					))}
				</ul>
			</div>

			<section className="features" aria-label="libx でできること">
				<div className="feature">
					<h2 className="feature__title">読んだ本を棚に並べる</h2>
					<p>
						題名や ISBN で本を探して、読み始めた日と読み終えた日を記録します。
						見つからない本は手で入力できます。
					</p>
				</div>
				<div className="feature">
					<h2 className="feature__title">公開するかは自分で決める</h2>
					<p>
						はじめは非公開です。図書館ごと公開することも、1冊だけ非公開にすることもできます。
						公開した本棚は、自分のサイトに埋め込めます。
					</p>
				</div>
				<div className="feature">
					<h2 className="feature__title">パスワードなしで使える</h2>
					<p>
						ログインはパスキー（端末の指紋・顔認証や画面ロック）だけ。
						メールアドレスもパスワードも預かりません。
					</p>
				</div>
			</section>
		</div>
	);
}
