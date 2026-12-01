import { z } from "zod";

/**
 * 認証器の応答（ブラウザの `@simplewebauthn/browser` が返す JSON）。
 * 形は `@simplewebauthn/server` の RegistrationResponseJSON / AuthenticationResponseJSON に合わせる。
 * 未知のキーは取り除く。未知の transports は捨てる（将来の値で登録が失敗しないように）。
 */
const base64Url = (max: number) =>
	z
		.string()
		.min(1)
		.max(max)
		.regex(/^[A-Za-z0-9_-]+$/);

export const AUTHENTICATOR_TRANSPORTS = [
	"ble",
	"cable",
	"hybrid",
	"internal",
	"nfc",
	"smart-card",
	"usb",
] as const;
export type AuthenticatorTransport = (typeof AUTHENTICATOR_TRANSPORTS)[number];

const transportsSchema = z
	.array(z.string().max(32))
	.max(16)
	.transform((values) =>
		values.filter((value): value is AuthenticatorTransport =>
			(AUTHENTICATOR_TRANSPORTS as readonly string[]).includes(value),
		),
	);

const attachmentSchema = z.enum(["platform", "cross-platform"]);

const clientExtensionResultsSchema = z
	.object({
		credProps: z.object({ rk: z.boolean().exactOptional() }).exactOptional(),
	})
	.default({});

export const registrationResponseSchema = z.object({
	id: base64Url(1400),
	rawId: base64Url(1400),
	type: z.literal("public-key"),
	response: z.object({
		clientDataJSON: base64Url(4096),
		attestationObject: base64Url(8192),
		authenticatorData: base64Url(4096).exactOptional(),
		transports: transportsSchema.exactOptional(),
		publicKeyAlgorithm: z.number().int().exactOptional(),
		publicKey: base64Url(2048).exactOptional(),
	}),
	authenticatorAttachment: attachmentSchema.exactOptional(),
	clientExtensionResults: clientExtensionResultsSchema,
});
export type RegistrationResponseInput = z.input<typeof registrationResponseSchema>;
export type RegistrationResponseParsed = z.output<typeof registrationResponseSchema>;

export const authenticationResponseSchema = z.object({
	id: base64Url(1400),
	rawId: base64Url(1400),
	type: z.literal("public-key"),
	response: z.object({
		clientDataJSON: base64Url(4096),
		authenticatorData: base64Url(4096),
		signature: base64Url(2048),
		userHandle: base64Url(128).exactOptional(),
	}),
	authenticatorAttachment: attachmentSchema.exactOptional(),
	clientExtensionResults: clientExtensionResultsSchema,
});
export type AuthenticationResponseInput = z.input<typeof authenticationResponseSchema>;
export type AuthenticationResponseParsed = z.output<typeof authenticationResponseSchema>;
