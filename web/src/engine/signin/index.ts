import type { ProviderCode } from "../../core";
import type { AmazonTokens } from "../../schema/generated";
import type { EngineApi } from "../api";
import type { ServiceEnv } from "../env";
import { amazonBegin, amazonComplete, deregisterAmazon, disconnectAmazon } from "./amazon";
import { signInChirp } from "./chirp";
import { SIGN_IN_MESSAGE } from "./common";
import { listConnections, removeConnection } from "./connections";
import { createKoboFlow } from "./kobo";
import { signInLibro } from "./librofm";

export type SignInApi = Pick<EngineApi, "listConnections" | "amazonBegin" | "amazonComplete" | "signInChirp" | "signInLibro"
  | "koboBegin" | "cancelSignIn" | "disconnect"> & {
  resumePending(): Promise<void>; cancelAll(): Promise<void>; deregisterAmazon(tokens: AmazonTokens): void;
};

/** Every sign-in flow over one ServiceEnv. Holds the one Kobo pairing flow for the engine's lifetime. */
export function createSignInService(env: ServiceEnv): SignInApi {
  const kobo = createKoboFlow(env);

  async function clearAmazonPending(): Promise<void> {
    await env.db().connections.setPending("amazon", null);
    env.events.data("connections");
  }

  return {
    listConnections: () => listConnections(env),
    amazonBegin: () => amazonBegin(env),
    amazonComplete: (sharedOrPasted) => amazonComplete(env, sharedOrPasted),
    signInChirp: (c) => signInChirp(env, c),
    signInLibro: (c) => signInLibro(env, c),
    koboBegin: () => kobo.begin(),
    async cancelSignIn(provider) {
      if (provider === "kobo") return kobo.cancel();
      await clearAmazonPending();
      env.events.emit({ type: "signin", provider: "amazon", state: "cancelled", message: SIGN_IN_MESSAGE.cancelled });
    },
    async disconnect(provider: ProviderCode) {
      if (provider === "amazon") return disconnectAmazon(env);
      if (provider === "kobo") await kobo.stop();
      removeConnection(env, provider);
    },
    resumePending: () => kobo.resume(),
    async cancelAll() {
      await kobo.stop();
      await clearAmazonPending();
    },
    deregisterAmazon: (tokens) => deregisterAmazon(env, tokens),
  };
}
