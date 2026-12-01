/**
 * 型の契約の検査（実行されない。`tsc -b` が通ることだけを確かめる）。
 * 共有スキーマで検証した認証器の応答を、`@simplewebauthn/server` の検証関数にそのまま渡せること。
 */
import type { AuthenticationResponseParsed, RegistrationResponseParsed } from "@libx/shared";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

type Expect<T extends true> = T;
type Assignable<From, To> = From extends To ? true : false;

export type WebAuthnTypeChecks = [
	Expect<Assignable<RegistrationResponseParsed, RegistrationResponseJSON>>,
	Expect<Assignable<AuthenticationResponseParsed, AuthenticationResponseJSON>>,
];
