/**
 * 構造化ログ（JSON）。console を直接使ってよいのはこのファイルだけ（Biome の noConsole）。
 * ユーザーネーム、トークン、Cookie、IP を出さない。エラーコードとルート名を出す（quality.md 6.3）。
 */
export type LogFields = Record<string, string | number | boolean | null | undefined>;

function write(level: "info" | "warn" | "error", event: string, fields: LogFields): void {
	const line = JSON.stringify({ level, event, ...fields });
	if (level === "error") console.error(line);
	else if (level === "warn") console.warn(line);
	else console.log(line);
}

export const log = {
	info: (event: string, fields: LogFields = {}) => write("info", event, fields),
	warn: (event: string, fields: LogFields = {}) => write("warn", event, fields),
	error: (event: string, fields: LogFields = {}) => write("error", event, fields),
};

/**
 * 例外をログ用の値にする。
 *
 * メッセージには入力値が入りうる（Drizzle の「Failed query: ...\nparams: ...」は引数の値を含む）ので、
 * 1行目だけを、`params:` より前で切って出す。SQL 文そのものはプレースホルダだけで値を含まない。
 * 原因（cause）は D1 のエラー（「UNIQUE constraint failed: users.username」など。値を含まない）。
 */
export function describeError(error: unknown): LogFields {
	if (!(error instanceof Error)) return { error_name: "non_error" };
	const fields: LogFields = { error_name: error.name, error_message: safeMessage(error.message) };
	if (error.cause instanceof Error) {
		fields.cause_name = error.cause.name;
		fields.cause_message = safeMessage(error.cause.message);
	}
	return fields;
}

function safeMessage(message: string): string {
	const firstLine = message.split("\n")[0] ?? "";
	const withoutParams = firstLine.split(/\bparams:/i)[0] ?? "";
	return withoutParams.trim().slice(0, 200);
}
