import type { Context } from "hono";

/**
 * クライアントの IP。Cloudflare が付ける `CF-Connecting-IP` だけを使う
 * （クライアントが自由に書けるヘッダは使わない。api.md 7章）。
 * 本番では必ず付く。付いていない場合（ローカル）は全員を同じ鍵 "unknown" として扱う。
 */
export function clientIp(c: Context): string {
	const ip = c.req.header("CF-Connecting-IP");
	return ip !== undefined && ip.length > 0 && ip.length <= 64 ? ip : "unknown";
}

/**
 * IP 単位の制限のキー（レート制限、登録数のカウンタ）。
 *
 * IPv6 では、利用者1人（1回線）に通常 /64 以上が割り当てられ、その中のアドレスは自由に選べる。
 * アドレス全体をキーにすると、/64 の中でアドレスを替えるだけで制限を回避できるので、
 * **IPv6 は先頭 64 ビット（/64）に丸めてからキーにする。** IPv4 と、IPv4 射影アドレス
 * （::ffff:a.b.c.d）は IPv4 アドレスそのものをキーにする。
 */
export function rateLimitKeyForIp(ip: string): string {
	const value = ip.trim().toLowerCase();
	if (!value.includes(":")) return value;

	// ゾーン ID（%eth0 など）は捨てる
	let address = value.split("%", 1)[0] ?? value;
	// 末尾が IPv4 の表記（::ffff:192.0.2.1 など）なら、16進の2グループに直す
	const dotted = /^(.*:)([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/.exec(address);
	if (dotted) {
		const [a, b, c, d] = [dotted[2], dotted[3], dotted[4], dotted[5]].map(Number);
		if ([a, b, c, d].some((part) => part === undefined || part > 255)) return value;
		const high = (((a ?? 0) << 8) | (b ?? 0)).toString(16);
		const low = (((c ?? 0) << 8) | (d ?? 0)).toString(16);
		address = `${dotted[1]}${high}:${low}`;
	}

	const halves = address.split("::");
	if (halves.length > 2) return value;
	const head = halves[0] ? halves[0].split(":") : [];
	const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? head.length !== 8 : missing < 1) return value;
	const groups = [
		...head,
		...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"),
		...tail,
	];
	if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return value;
	const numbers = groups.map((group) => Number.parseInt(group, 16));

	// IPv4 射影アドレス（::ffff:a.b.c.d）は IPv4 として扱う
	if (numbers.slice(0, 5).every((n) => n === 0) && numbers[5] === 0xffff) {
		const high = numbers[6] ?? 0;
		const low = numbers[7] ?? 0;
		return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
	}
	return `${numbers
		.slice(0, 4)
		.map((n) => n.toString(16))
		.join(":")}::/64`;
}

/** 現在のリクエストの、IP 単位の制限のキー。 */
export function clientRateLimitKey(c: Context): string {
	return rateLimitKeyForIp(clientIp(c));
}

/** User-Agent の要約（セッション一覧に出す。生の値は保存しない）。例: "Chrome / macOS" */
export function summarizeUserAgent(userAgent: string | undefined): string {
	if (!userAgent) return "";
	const ua = userAgent.slice(0, 512);
	const browser = /Edg\//.test(ua)
		? "Edge"
		: /OPR\//.test(ua)
			? "Opera"
			: /Firefox\//.test(ua)
				? "Firefox"
				: /Chrome\//.test(ua)
					? "Chrome"
					: /Safari\//.test(ua)
						? "Safari"
						: "";
	const os = /iPhone|iPad|iPod/.test(ua)
		? "iOS"
		: /Android/.test(ua)
			? "Android"
			: /Windows/.test(ua)
				? "Windows"
				: /Mac OS X/.test(ua)
					? "macOS"
					: /Linux/.test(ua)
						? "Linux"
						: "";
	return [browser, os].filter((part) => part.length > 0).join(" / ");
}
