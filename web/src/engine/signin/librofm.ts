import type { SignInResult } from "../api";
import type { ServiceEnv } from "../env";
import { passwordSignIn, signInFailed } from "./common";

/** Signs in to Libro.fm through the proxy. The password is sent once and never stored or logged. */
export async function signInLibro(env: ServiceEnv, c: { username: string; password: string }): Promise<SignInResult> {
  const { username, password }: Partial<Record<"username" | "password", unknown>> = c ?? {};
  if (typeof username !== "string" || username === "" || typeof password !== "string" || password === "") return signInFailed(env, "librofm", "bad_credentials");
  return passwordSignIn(env, "librofm", "librofm.signIn", () => ({ username, password }), username);
}
