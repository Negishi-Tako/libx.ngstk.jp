/**
 * 型の契約の検査（実行されない。`tsc -b` が通ることだけを確かめる）。
 * サーバーのルートがスタブ（501）の間も、hc<AppType> のクライアントから
 * 「実装後の応答の型」と「リクエストの型」が見えていることを固定する。
 */
import type {
	Book,
	CreateReadingRequest,
	ErrorBody,
	MeResponse,
	PublicUser,
	Reading,
	RegisterVerifyResponse,
} from "@libx/shared";
import type { InferRequestType, InferResponseType } from "hono/client";
import type { ApiClient } from "./client";

type Equal<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;

type V1 = ApiClient["api"]["v1"];

export type ContractChecks = [
	// 成功の応答
	Expect<Equal<InferResponseType<V1["me"]["$get"], 200>, MeResponse>>,
	Expect<
		Equal<
			InferResponseType<V1["auth"]["passkey"]["register"]["verify"]["$post"], 201>,
			RegisterVerifyResponse
		>
	>,
	Expect<Equal<InferResponseType<V1["books"]["lookup"]["$get"], 200>, Book>>,
	Expect<Equal<InferResponseType<V1["me"]["readings"]["$post"], 201>, Reading>>,
	Expect<Equal<InferResponseType<V1["public"]["users"][":username"]["$get"], 200>, PublicUser>>,
	Expect<Equal<InferResponseType<ApiClient["healthz"]["$get"], 200>, { status: "ok" }>>,
	// エラーの応答（どのルートも同じ形）
	Expect<Same<InferResponseType<V1["me"]["$get"], 401>, ErrorBody>>,
	Expect<Same<InferResponseType<V1["me"]["readings"]["$post"], 422>, ErrorBody>>,
	// リクエスト
	Expect<Equal<InferRequestType<V1["me"]["readings"]["$post"]>["json"], CreateReadingRequest>>,
	Expect<Equal<InferRequestType<V1["me"]["readings"][":id"]["$delete"]>["param"], { id: string }>>,
	Expect<Equal<InferRequestType<V1["books"]["search"]["$get"]>["query"]["q"], string | string[]>>,
];
