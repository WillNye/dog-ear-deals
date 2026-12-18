import type { SignInResult } from "../api";
import type { ServiceEnv } from "../env";
import { passwordSignIn, signInFailed } from "./common";

/** Signs in to Chirp through the proxy. The password is sent once and never stored or logged. */
export async function signInChirp(env: ServiceEnv, c: { email: string; password: string }): Promise<SignInResult> {
  const { email, password }: Partial<Record<"email" | "password", unknown>> = c ?? {};
  if (typeof email !== "string" || email === "" || typeof password !== "string" || password === "") return signInFailed(env, "chirp", "bad_credentials");
  return passwordSignIn(env, "chirp", "chirp.signIn", () => ({ email, password }), email);
}
