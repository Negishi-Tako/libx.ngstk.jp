import { base64UrlToBytes, bytesToBase64Url } from "@libx/shared";
import { ORIGIN } from "./worker";

/**
 * テスト用のソフトウェア認証器（ES256、attestation "none"）。
 * WebAuthn の登録（create）と認証（get）の応答を、ブラウザの `@simplewebauthn/browser` が
 * 返すのと同じ JSON の形で作る。`apps/api/src` からは import しない（lint で禁止）。
 */

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const result = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

// --- 最小の CBOR エンコーダ（この認証器が使う型だけ） ---
type CborValue = number | string | Uint8Array | Map<number | string, CborValue>;

function cborHead(major: number, value: number): Uint8Array {
	const prefix = major << 5;
	if (value < 24) return new Uint8Array([prefix | value]);
	if (value < 0x100) return new Uint8Array([prefix | 24, value]);
	if (value < 0x10000) return new Uint8Array([prefix | 25, value >> 8, value & 0xff]);
	return new Uint8Array([
		prefix | 26,
		(value >>> 24) & 0xff,
		(value >>> 16) & 0xff,
		(value >>> 8) & 0xff,
		value & 0xff,
	]);
}

function cborEncode(value: CborValue): Uint8Array {
	if (typeof value === "number") {
		return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
	}
	if (typeof value === "string") {
		const bytes = encoder.encode(value);
		return concat(cborHead(3, bytes.length), bytes);
	}
	if (value instanceof Uint8Array) {
		return concat(cborHead(2, value.length), value);
	}
	const parts: Uint8Array[] = [cborHead(5, value.size)];
	for (const [key, item] of value) parts.push(cborEncode(key), cborEncode(item));
	return concat(...parts);
}

/** ECDSA の署名（r || s の64バイト）を ASN.1 DER にする。 */
function rawSignatureToDer(raw: Uint8Array): Uint8Array {
	const encodeInteger = (bytes: Uint8Array): Uint8Array => {
		let start = 0;
		while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
		let body: Uint8Array = bytes.slice(start);
		if (((body[0] ?? 0) & 0x80) !== 0) body = concat(new Uint8Array([0]), body);
		return concat(new Uint8Array([0x02, body.length]), body);
	};
	const r = encodeInteger(raw.slice(0, 32));
	const s = encodeInteger(raw.slice(32));
	return concat(new Uint8Array([0x30, r.length + s.length]), r, s);
}

export interface AuthenticatorOptions {
	/** 既定は local の RP ID（localhost） */
	rpId?: string;
	/** clientDataJSON に入るオリジン。既定は local の許可オリジン */
	origin?: string;
	/** User Verification を行ったことにするか（UV フラグ）。既定は true */
	userVerified?: boolean;
	/** 同期パスキー（BE・BS フラグ）として振る舞うか。既定は true */
	backedUp?: boolean;
}

export interface CeremonyOverrides {
	origin?: string;
	rpId?: string;
	userVerified?: boolean;
	/** 応答に入れる userHandle（認証のみ）。null で省略 */
	userHandle?: string | null;
	/** 署名カウンタを指定する（既定は前回 + 1） */
	counter?: number;
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;

export class SoftAuthenticator {
	readonly credentialId: string;
	private readonly credentialIdBytes: Uint8Array;
	private counter = 0;
	/** 登録時に RP から渡された user handle（base64url）。discoverable credential として保持する */
	userHandle: string | null = null;

	private constructor(
		private readonly keyPair: CryptoKeyPair,
		private readonly options: Required<AuthenticatorOptions>,
	) {
		this.credentialIdBytes = crypto.getRandomValues(new Uint8Array(32));
		this.credentialId = bytesToBase64Url(this.credentialIdBytes);
	}

	static async create(options: AuthenticatorOptions = {}): Promise<SoftAuthenticator> {
		const keyPair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
			"sign",
			"verify",
		])) as CryptoKeyPair;
		return new SoftAuthenticator(keyPair, {
			rpId: options.rpId ?? "localhost",
			origin: options.origin ?? ORIGIN,
			userVerified: options.userVerified ?? true,
			backedUp: options.backedUp ?? true,
		});
	}

	private flags(userVerified: boolean, attested: boolean): number {
		let flags = FLAG_UP;
		if (userVerified) flags |= FLAG_UV;
		if (this.options.backedUp) flags |= FLAG_BE | FLAG_BS;
		if (attested) flags |= FLAG_AT;
		return flags;
	}

	private async authenticatorData(
		rpId: string,
		userVerified: boolean,
		counter: number,
		attestedCredentialData?: Uint8Array,
	): Promise<Uint8Array> {
		const rpIdHash = await sha256(encoder.encode(rpId));
		const counterBytes = new Uint8Array([
			(counter >>> 24) & 0xff,
			(counter >>> 16) & 0xff,
			(counter >>> 8) & 0xff,
			counter & 0xff,
		]);
		return concat(
			rpIdHash,
			new Uint8Array([this.flags(userVerified, attestedCredentialData !== undefined)]),
			counterBytes,
			attestedCredentialData ?? new Uint8Array(),
		);
	}

	/** `navigator.credentials.create()` に相当。options は `/options` エンドポイントの応答。 */
	async register(
		options: { challenge: string; user: { id: string } },
		overrides: CeremonyOverrides = {},
	) {
		this.userHandle = options.user.id;
		const jwk = (await crypto.subtle.exportKey("jwk", this.keyPair.publicKey)) as JsonWebKey;
		const x = base64UrlToBytes(jwk.x ?? "");
		const y = base64UrlToBytes(jwk.y ?? "");
		if (!x || !y) throw new Error("failed to export public key");
		const coseKey = cborEncode(
			new Map<number, CborValue>([
				[1, 2], // kty: EC2
				[3, -7], // alg: ES256
				[-1, 1], // crv: P-256
				[-2, x],
				[-3, y],
			]),
		);
		const attested = concat(
			new Uint8Array(16), // aaguid
			new Uint8Array([this.credentialIdBytes.length >> 8, this.credentialIdBytes.length & 0xff]),
			this.credentialIdBytes,
			coseKey,
		);
		const authData = await this.authenticatorData(
			overrides.rpId ?? this.options.rpId,
			overrides.userVerified ?? this.options.userVerified,
			overrides.counter ?? this.counter,
			attested,
		);
		const attestationObject = cborEncode(
			new Map<string, CborValue>([
				["fmt", "none"],
				["attStmt", new Map()],
				["authData", authData],
			]),
		);
		const clientDataJSON = encoder.encode(
			JSON.stringify({
				type: "webauthn.create",
				challenge: options.challenge,
				origin: overrides.origin ?? this.options.origin,
				crossOrigin: false,
			}),
		);
		return {
			id: this.credentialId,
			rawId: this.credentialId,
			type: "public-key" as const,
			response: {
				clientDataJSON: bytesToBase64Url(clientDataJSON),
				attestationObject: bytesToBase64Url(attestationObject),
				transports: ["internal", "hybrid"],
			},
			authenticatorAttachment: "platform" as const,
			clientExtensionResults: { credProps: { rk: true } },
		};
	}

	/** `navigator.credentials.get()` に相当。 */
	async authenticate(options: { challenge: string }, overrides: CeremonyOverrides = {}) {
		this.counter = overrides.counter ?? this.counter + 1;
		const authData = await this.authenticatorData(
			overrides.rpId ?? this.options.rpId,
			overrides.userVerified ?? this.options.userVerified,
			this.counter,
		);
		const clientDataJSON = encoder.encode(
			JSON.stringify({
				type: "webauthn.get",
				challenge: options.challenge,
				origin: overrides.origin ?? this.options.origin,
				crossOrigin: false,
			}),
		);
		const signed = concat(authData, await sha256(clientDataJSON));
		const rawSignature = new Uint8Array(
			await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keyPair.privateKey, signed),
		);
		const userHandle = overrides.userHandle === undefined ? this.userHandle : overrides.userHandle;
		return {
			id: this.credentialId,
			rawId: this.credentialId,
			type: "public-key" as const,
			response: {
				clientDataJSON: bytesToBase64Url(clientDataJSON),
				authenticatorData: bytesToBase64Url(authData),
				signature: bytesToBase64Url(rawSignatureToDer(rawSignature)),
				...(userHandle === null ? {} : { userHandle }),
			},
			authenticatorAttachment: "platform" as const,
			clientExtensionResults: {},
		};
	}
}
