import fs from "node:fs";
import path from "node:path";

/** ディレクトリ以下のファイルを再帰的に列挙する（絶対パス）。無ければ空。 */
export function listFiles(
	directory: string,
	skip: (name: string) => boolean = () => false,
): string[] {
	if (!fs.existsSync(directory)) return [];
	const files: string[] = [];
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		if (skip(entry.name)) continue;
		const full = path.join(directory, entry.name);
		if (entry.isDirectory()) files.push(...listFiles(full, skip));
		else if (entry.isFile()) files.push(full);
	}
	return files.sort();
}
