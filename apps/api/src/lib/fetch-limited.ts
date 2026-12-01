/**
 * 外部への通信の共通規則（quality.md 7章）: 5秒のタイムアウト、応答は 1MB で読み取りを打ち切る。
 * 失敗（通信エラー、タイムアウト、HTTP エラー、大きすぎる応答）は例外にする。
 */
export const EXTERNAL_TIMEOUT_MS = 5000;
export const EXTERNAL_MAX_BYTES = 1024 * 1024;

export class ExternalFetchError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ExternalFetchError";
	}
}

export async function fetchTextLimited(url: string, init: RequestInit = {}): Promise<string> {
	const response = await fetch(url, {
		...init,
		// リダイレクトはたどらない（3xx は下の ok 判定で失敗になる）。workerd は "error" を受け付けない
		redirect: "manual",
		signal: AbortSignal.timeout(EXTERNAL_TIMEOUT_MS),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new ExternalFetchError(`upstream responded with ${response.status}`);
	}
	if (!response.body) return "";

	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.length;
		if (total > EXTERNAL_MAX_BYTES) {
			await reader.cancel();
			throw new ExternalFetchError("upstream response is too large");
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}
	return new TextDecoder().decode(bytes);
}
