/**
 * スタブの書誌データ（local 専用）。__LIBX_STUB_MARKER__
 * E2E と手元の開発で使う。実在の本の公開されている書誌事項だけを使っている。
 */
export interface StubBook {
	isbn13: string;
	title: string;
	author: string;
	publisher: string;
	pubdate: string;
	cover: string;
	/** どちらの取得元にあることにするか */
	source: "openbd" | "ndl";
}

export const STUB_BOOKS: StubBook[] = [
	{
		isbn13: "9784101010014",
		title: "吾輩は猫である",
		author: "夏目漱石／著",
		publisher: "新潮社",
		pubdate: "200306",
		cover: "",
		source: "openbd",
	},
	{
		isbn13: "9784062764131",
		title: 'スタブの本 <b>記号</b> & "引用"',
		author: "山田玲子／著 水野菜生／訳",
		publisher: "スタブ出版",
		pubdate: "20140408",
		cover: "https://cover.openbd.jp/9784062764131.jpg",
		source: "openbd",
	},
	{
		isbn13: "9784003101018",
		title: "坊っちゃん",
		author: "夏目漱石 著",
		publisher: "岩波書店",
		pubdate: "1989.5",
		cover: "",
		source: "ndl",
	},
];

/** この ISBN はどちらの取得元も通信に失敗する（502 の確認用）。 */
export const STUB_FAILING_ISBN = "9780000000019";
/** この検索語は通信に失敗する。 */
export const STUB_FAILING_QUERY = "stub:error";
/** この検索語は0件。 */
export const STUB_EMPTY_QUERY = "stub:empty";
