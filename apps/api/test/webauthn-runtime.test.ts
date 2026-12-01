import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { describe, expect, it } from "vitest";
import { SoftAuthenticator } from "./helpers/authenticator";
import { ORIGIN } from "./helpers/worker";

// implementation-plan.md M2「最初に確かめること」:
// @simplewebauthn/server の登録・認証の検証が workerd 内で動くこと。
describe("@simplewebauthn/server を workerd 内で動かす", () => {
	it("登録オプションの生成 → 登録の検証 → 認証オプションの生成 → 認証の検証が通る", async () => {
		const authenticator = await SoftAuthenticator.create();
		const registrationOptions = await generateRegistrationOptions({
			rpName: "libx (test)",
			rpID: "localhost",
			userName: "test_alice",
			userID: crypto.getRandomValues(new Uint8Array(32)),
			attestationType: "none",
			authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
		});
		expect(registrationOptions.challenge).toMatch(/^[A-Za-z0-9_-]{20,}$/);

		const registration = await verifyRegistrationResponse({
			response: await authenticator.register(registrationOptions),
			expectedChallenge: registrationOptions.challenge,
			expectedOrigin: ORIGIN,
			expectedRPID: "localhost",
			requireUserVerification: false,
		});
		expect(registration.verified).toBe(true);
		const credential = registration.registrationInfo?.credential;
		expect(credential?.id).toBe(authenticator.credentialId);
		expect(registration.registrationInfo?.credentialDeviceType).toBe("multiDevice");
		expect(registration.registrationInfo?.credentialBackedUp).toBe(true);
		if (!credential) throw new Error("no credential");

		const authenticationOptions = await generateAuthenticationOptions({
			rpID: "localhost",
			allowCredentials: [],
			userVerification: "required",
		});
		const authentication = await verifyAuthenticationResponse({
			response: await authenticator.authenticate(authenticationOptions),
			expectedChallenge: authenticationOptions.challenge,
			expectedOrigin: ORIGIN,
			expectedRPID: "localhost",
			credential,
			requireUserVerification: true,
		});
		expect(authentication.verified).toBe(true);
		expect(authentication.authenticationInfo.newCounter).toBe(1);
		expect(authentication.authenticationInfo.userVerified).toBe(true);

		// 別の鍵の署名、別のチャレンジ、別のオリジン、UV なしは通らない
		const other = await SoftAuthenticator.create();
		const forged = await other.authenticate(authenticationOptions);
		const failures = [
			verifyAuthenticationResponse({
				response: { ...forged, id: credential.id, rawId: credential.id },
				expectedChallenge: authenticationOptions.challenge,
				expectedOrigin: ORIGIN,
				expectedRPID: "localhost",
				credential,
				requireUserVerification: true,
			}),
			verifyAuthenticationResponse({
				response: await authenticator.authenticate({ challenge: "b3RoZXItY2hhbGxlbmdl" }),
				expectedChallenge: authenticationOptions.challenge,
				expectedOrigin: ORIGIN,
				expectedRPID: "localhost",
				credential,
				requireUserVerification: true,
			}),
			verifyAuthenticationResponse({
				response: await authenticator.authenticate(authenticationOptions, {
					origin: "https://evil.example",
				}),
				expectedChallenge: authenticationOptions.challenge,
				expectedOrigin: ORIGIN,
				expectedRPID: "localhost",
				credential,
				requireUserVerification: true,
			}),
			verifyAuthenticationResponse({
				response: await authenticator.authenticate(authenticationOptions, { userVerified: false }),
				expectedChallenge: authenticationOptions.challenge,
				expectedOrigin: ORIGIN,
				expectedRPID: "localhost",
				credential,
				requireUserVerification: true,
			}),
		];
		for (const failure of failures) {
			const outcome = await failure.then(
				(result) => result.verified,
				() => false,
			);
			expect(outcome).toBe(false);
		}
	});
});
