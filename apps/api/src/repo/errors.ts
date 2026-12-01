/** 例外のメッセージを cause をたどって連結する（Drizzle は D1 のエラーを cause に入れて包む）。 */
export function collectErrorMessages(error: unknown): string {
	const parts: string[] = [];
	let current: unknown = error;
	for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
		parts.push(current.message);
		current = current.cause;
	}
	return parts.join("\n");
}
