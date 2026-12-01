import type { ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";
import type { ApiClient } from "../api/client";
import { api } from "../api/client";
import type { PasskeyClient } from "../auth/passkeys";
import { browserPasskeys } from "../auth/passkeys";
import type { TurnstileLoader } from "../auth/turnstile";
import { loadTurnstile } from "../auth/turnstile";

/** 画面が使う外部との境界（API、認証器、Turnstile）。テストではここを差し替える。 */
export interface Services {
	api: ApiClient;
	passkeys: PasskeyClient;
	loadTurnstile: TurnstileLoader;
}

export const defaultServices: Services = {
	api,
	passkeys: browserPasskeys,
	loadTurnstile,
};

const ServicesContext = createContext<Services>(defaultServices);

export function ServicesProvider({
	services,
	children,
}: {
	services: Services;
	children: ReactNode;
}) {
	return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): Services {
	return useContext(ServicesContext);
}

/**
 * `api.api.v1` を毎回書かないための近道。
 * hc のクライアントはプロパティを読むたびに新しいオブジェクトを返すので、ここで固定する
 * （フックの依存配列に入れても、描画のたびに変わらないようにする）。
 */
export function useApi(): ApiClient["api"]["v1"] {
	const { api } = useContext(ServicesContext);
	return useMemo(() => api.api.v1, [api]);
}
