import { ASSETS_HEADERS } from "./security-headers";

/**
 * Workers Static Assets の `_headers` ファイルの内容を作る。
 * `/assets/*` 以外は Worker（Hono のミドルウェア）がヘッダを付けるので、ここには書かない。
 */
export function buildHeadersFile(): string {
	const lines = ["/assets/*"];
	for (const [name, value] of Object.entries(ASSETS_HEADERS)) {
		lines.push(`  ${name}: ${value}`);
	}
	return `${lines.join("\n")}\n`;
}
