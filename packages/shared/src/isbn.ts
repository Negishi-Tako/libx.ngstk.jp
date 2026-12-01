/** ISBN-10 / ISBN-13 を検証し、ISBN-13（ハイフンなし13桁）に正規化する。不正なら null。 */
export function normalizeIsbn(input: string): string | null {
	if (typeof input !== "string" || input.length > 32) return null;
	const compact = input.replace(/[\s-]/g, "").toUpperCase();
	if (/^[0-9]{13}$/.test(compact)) {
		if (!compact.startsWith("978") && !compact.startsWith("979")) return null;
		return isbn13CheckDigit(compact.slice(0, 12)) === compact[12] ? compact : null;
	}
	if (/^[0-9]{9}[0-9X]$/.test(compact)) {
		let sum = 0;
		for (let i = 0; i < 10; i += 1) {
			const char = compact.charAt(i);
			const digit = char === "X" ? 10 : Number(char);
			sum += digit * (10 - i);
		}
		if (sum % 11 !== 0) return null;
		const body = `978${compact.slice(0, 9)}`;
		return `${body}${isbn13CheckDigit(body)}`;
	}
	return null;
}

function isbn13CheckDigit(first12: string): string {
	let sum = 0;
	for (let i = 0; i < 12; i += 1) {
		sum += Number(first12.charAt(i)) * (i % 2 === 0 ? 1 : 3);
	}
	return String((10 - (sum % 10)) % 10);
}

export const ISBN13_PATTERN = /^97[89][0-9]{10}$/;
