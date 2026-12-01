/** JSONC（コメントと末尾カンマつきの JSON）を読む。wrangler.jsonc 用。 */
export function parseJsonc(text: string): unknown {
	let result = "";
	let inString = false;
	for (let i = 0; i < text.length; i += 1) {
		const char = text.charAt(i);
		const next = text.charAt(i + 1);
		if (inString) {
			result += char;
			if (char === "\\") {
				result += next;
				i += 1;
			} else if (char === '"') {
				inString = false;
			}
			continue;
		}
		if (char === '"') {
			inString = true;
			result += char;
		} else if (char === "/" && next === "/") {
			while (i < text.length && text.charAt(i) !== "\n") i += 1;
			result += "\n";
		} else if (char === "/" && next === "*") {
			i += 2;
			while (i < text.length && !(text.charAt(i) === "*" && text.charAt(i + 1) === "/")) i += 1;
			i += 1;
		} else {
			result += char;
		}
	}
	// 末尾カンマを取り除く（文字列の中は対象外になるよう、上でコメントだけ先に落としている）
	return JSON.parse(removeTrailingCommas(result));
}

function removeTrailingCommas(text: string): string {
	let result = "";
	let inString = false;
	for (let i = 0; i < text.length; i += 1) {
		const char = text.charAt(i);
		if (inString) {
			result += char;
			if (char === "\\") {
				result += text.charAt(i + 1);
				i += 1;
			} else if (char === '"') {
				inString = false;
			}
			continue;
		}
		if (char === '"') {
			inString = true;
			result += char;
			continue;
		}
		if (char === ",") {
			let j = i + 1;
			while (j < text.length && /\s/.test(text.charAt(j))) j += 1;
			if (text.charAt(j) === "}" || text.charAt(j) === "]") continue;
		}
		result += char;
	}
	return result;
}
