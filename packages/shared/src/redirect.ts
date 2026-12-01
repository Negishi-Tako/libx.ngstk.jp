/**
 * 画面遷移先の検証（quality.md 3.2、SEC-22）。
 * ログイン後の `?next=` などクエリ引数で受け取る遷移先は、必ずこれを通したパスだけを使う。
 *
 * 通すのは「`/` で始まり、`//` と `/\` で始まらない」サイト内のパスだけ。
 * 加えて、バックスラッシュと制御文字（ブラウザが URL から取り除くタブ・改行を含む）を
 * 含むものは拒否し、URL として解釈し直してもオリジンが変わらないことを確かめる。
 */
const BASE = "https://libx.invalid";

export function isSafeRedirectPath(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 2000) return false;
	if (!value.startsWith("/")) return false;
	if (value.startsWith("//") || value.startsWith("/\\")) return false;
	if (value.includes("\\")) return false;
	if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return false;

	// パスの部分（? と # より前）に、正規化で別のパスに変わる書き方を認めない:
	// 空のセグメント（//）、ドットセグメント（. と ..。%2e を含む）、エンコードした区切り（%2f、%5c）。
	// `/.//evil.example` は正規化すると `//evil.example`（スキーム相対 URL）になり、
	// `/users/..%2F..%2Fme` は画面側でデコードされると別の API を指す。
	const path = value.split(/[?#]/, 1)[0] ?? "";
	if (/%2f|%5c|%2e/i.test(path)) return false;
	const segments = path.split("/").slice(1);
	for (const [index, segment] of segments.entries()) {
		if (segment === "." || segment === "..") return false;
		// 末尾のスラッシュ（最後の空セグメント）だけは認める
		if (segment === "" && index !== segments.length - 1) return false;
	}

	try {
		const url = new URL(value, BASE);
		return url.origin === BASE && !url.pathname.startsWith("//");
	} catch {
		return false;
	}
}

/** 安全なパスならそのまま、そうでなければ fallback（既定は `/`）を返す。 */
export function safeRedirectPath(value: unknown, fallback = "/"): string {
	return isSafeRedirectPath(value) ? value : fallback;
}
