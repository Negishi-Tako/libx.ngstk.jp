import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Bindings } from "../../src/env";
import worker from "../../src/index";

/** テストでの Worker のオリジン。local の `ALLOWED_ORIGIN` と同じ。 */
export const ORIGIN = "http://localhost:8787";

let ipSequence = 0;
/**
 * テスト用の IP（文書用の範囲 2001:db8::/32）。IP 単位の制限は IPv6 を /64 に丸めてキーにするので、
 * 呼び出しごとに別の /64 を払い出す。
 */
export function nextIp(): string {
	ipSequence += 1;
	return `2001:db8:${(ipSequence >> 16).toString(16)}:${(ipSequence & 0xffff).toString(16)}::1`;
}

export interface CallOptions {
	method?: string;
	headers?: Record<string, string>;
	/** オブジェクトは JSON にする。文字列・ストリームはそのまま送る */
	body?: unknown;
	/** `Cookie` ヘッダの値（fixtures の createSession が返す `cookie`） */
	cookie?: string;
	/**
	 * `Origin` ヘッダ。GET/HEAD 以外では既定で正しいオリジンを付ける。
	 * `null` を渡すと付けない（Origin 欠落のテスト用）。
	 */
	origin?: string | null;
	/** `Content-Type` ヘッダ。GET/HEAD 以外では既定で application/json。`null` で付けない */
	contentType?: string | null;
	/**
	 * `CF-Connecting-IP` ヘッダ。既定では呼び出しごとに別の IP を付ける（IP 単位のレート制限に
	 * 掛からないように）。レート制限のテストでは固定の値を渡す。`null` で付けない
	 */
	ip?: string | null;
	/** バインディング・設定値の上書き（ENVIRONMENT の検査、ASSETS の差し替えなど） */
	env?: Partial<Bindings>;
}

/**
 * Worker の fetch ハンドラを HTTP レベルで呼ぶ（workerd 内、実 D1）。
 * アプリ側にテスト用の分岐は無い。ログイン状態は fixtures で D1 に行を作って用意する。
 */
export async function call(path: string, options: CallOptions = {}): Promise<Response> {
	const method = (options.method ?? "GET").toUpperCase();
	const safe = method === "GET" || method === "HEAD";
	const headers = new Headers(options.headers);

	if (options.cookie !== undefined) headers.set("Cookie", options.cookie);
	const ip = options.ip === undefined ? nextIp() : options.ip;
	if (ip !== null && !headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", ip);
	const origin = options.origin === undefined ? (safe ? null : ORIGIN) : options.origin;
	if (origin !== null) headers.set("Origin", origin);
	const contentType =
		options.contentType === undefined ? (safe ? null : "application/json") : options.contentType;
	if (contentType !== null) headers.set("Content-Type", contentType);

	let body: BodyInit | null = null;
	if (options.body !== undefined && options.body !== null) {
		body =
			typeof options.body === "string" || options.body instanceof ReadableStream
				? options.body
				: JSON.stringify(options.body);
	}

	const init: RequestInit = { method, headers, body, redirect: "manual" };
	if (body instanceof ReadableStream) (init as RequestInit & { duplex: string }).duplex = "half";
	const request = new Request(new URL(path, ORIGIN), init);

	const ctx = createExecutionContext();
	const response = await worker.fetch(request, { ...env, ...options.env } as Bindings, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

export async function errorCode(response: Response): Promise<string | undefined> {
	const body = (await response.clone().json()) as { error?: { code?: string } };
	return body.error?.code;
}

/** 静的アセット（ASSETS）の代わり。Vitest 連携では本物のアセットを取得できないため。 */
export function fakeAssets(handler: (request: Request) => Response | Promise<Response>): Fetcher {
	return {
		fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
			handler(new Request(input, init)),
	} as unknown as Fetcher;
}

/** 応答の Set-Cookie を `名前 → { value, attributes }` にする。 */
export function setCookies(
	response: Response,
): Record<string, { value: string; attributes: string }> {
	const result: Record<string, { value: string; attributes: string }> = {};
	for (const line of response.headers.getSetCookie()) {
		const [pair = "", ...rest] = line.split(";");
		const index = pair.indexOf("=");
		if (index === -1) continue;
		result[pair.slice(0, index).trim()] = {
			value: pair.slice(index + 1).trim(),
			attributes: rest.map((part) => part.trim()).join("; "),
		};
	}
	return result;
}

/** 複数の Cookie を1つの `Cookie` ヘッダの値にする。 */
export function cookieHeader(cookies: Record<string, string | undefined>): string {
	return Object.entries(cookies)
		.filter((entry): entry is [string, string] => entry[1] !== undefined)
		.map(([name, value]) => `${name}=${value}`)
		.join("; ");
}

/**
 * レート制限に掛かるまで呼ぶ。制限の窓（60秒）は時計に合わせて切り替わるので、途中で窓が替わっても
 * 必ず 429 に達するよう、上限の2倍 + 2回まで呼ぶ。戻り値は最初の 429 と、それまでに通った回数。
 */
export async function untilRateLimited(
	limit: number,
	run: (index: number) => Promise<Response>,
): Promise<{ limited: Response; allowed: number }> {
	let allowed = 0;
	for (let index = 0; index < limit * 2 + 2; index += 1) {
		const response = await run(index);
		if (response.status === 429) return { limited: response, allowed };
		allowed += 1;
	}
	throw new Error(`rate limit (${limit}) was never reached after ${allowed} requests`);
}

/** apps/web/index.html と同じ meta を持つテンプレート（OGP の書き換え先）。 */
export const INDEX_TEMPLATE = `<!doctype html>
<html lang="ja">
	<head>
		<meta charset="utf-8" />
		<title>libx</title>
		<meta name="description" content="読んだ本を記録して、自分の図書館として公開できる読書記録サービス" />
		<meta name="robots" content="all" />
		<meta property="og:site_name" content="libx" />
		<meta property="og:type" content="website" />
		<meta property="og:title" content="libx" />
		<meta property="og:description" content="読んだ本を記録して、自分の図書館として公開できる読書記録サービス" />
		<meta property="og:url" content="https://libx.ngstk.jp/" />
		<meta property="og:image" content="https://libx.ngstk.jp/og/default.png" />
		<meta name="twitter:card" content="summary" />
		<script type="module" src="/assets/index-abc.js"></script>
	</head>
	<body><div id="root"></div></body>
</html>`;

/** `/` で index.html を返し、それ以外は 404 を返す ASSETS（not_found_handling: "none" と同じ）。 */
export function indexAssets(requests: Request[] = []): Fetcher {
	return fakeAssets((request) => {
		requests.push(request);
		if (new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
		return new Response(INDEX_TEMPLATE, {
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	});
}
