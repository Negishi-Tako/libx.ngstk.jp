import type { Visibility } from "@libx/shared";
import { buildShareIntent } from "@libx/shared";
import { ExternalIcon } from "./icons";
import { buttonClass } from "./ui";

/**
 * 「X に投稿」ボタン（api.md 8章）。X の投稿画面を新しいタブで開くだけで、libx は投稿しない。
 *
 * - 記録が非公開: ボタンを出さない
 * - 記録が公開・図書館が公開: 図書館の URL つき
 * - 記録が公開・図書館が非公開: URL なし（非公開のページへ誘導しない）
 */
export function ShareButton({
	kind,
	bookTitle,
	username,
	profileVisibility,
	readingVisibility,
}: {
	kind: "started" | "finished";
	bookTitle: string;
	username: string;
	profileVisibility: Visibility;
	readingVisibility: Visibility;
}) {
	const intent = buildShareIntent({
		kind,
		bookTitle,
		username,
		profileVisibility,
		readingVisibility,
	});
	if (!intent) return null;
	return (
		<div className="share">
			<a
				className={buttonClass("secondary")}
				href={intent.intentUrl}
				target="_blank"
				rel="noopener noreferrer"
			>
				X に投稿
				<ExternalIcon />
			</a>
			<p className="share__note">
				{intent.url
					? "X の投稿画面が開きます。文面はそこで編集できます。図書館の URL が付きます。"
					: "X の投稿画面が開きます。図書館が非公開なので、URL は付きません。"}
			</p>
		</div>
	);
}
