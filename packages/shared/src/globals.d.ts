// packages/shared は Workers 固有 API・DOM API を使わない（quality.md 2章）。
// tsconfig の lib を ES のみにしているので、ブラウザ・workerd・Node のすべてに
// ある Web 標準 API のうち、このパッケージが使うものだけをここで宣言する。
declare class URL {
	constructor(url: string, base?: string | URL);
	readonly origin: string;
	readonly protocol: string;
	readonly hostname: string;
	readonly username: string;
	readonly password: string;
	readonly port: string;
	readonly pathname: string;
	readonly search: string;
	readonly hash: string;
	readonly searchParams: URLSearchParams;
	toString(): string;
}

declare class URLSearchParams {
	constructor(init?: Record<string, string> | string);
	set(name: string, value: string): void;
	get(name: string): string | null;
	keys(): IterableIterator<string>;
	toString(): string;
}

declare class TextEncoder {
	encode(input?: string): Uint8Array;
}

declare class TextDecoder {
	constructor(label?: string, options?: { fatal?: boolean });
	decode(input?: Uint8Array): string;
}

declare function btoa(data: string): string;
declare function atob(data: string): string;
