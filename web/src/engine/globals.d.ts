/** Build-time constants from vite.config.ts `define`. */

/** True only in `vite build --mode e2e`: the worker then runs FakeTransport (decision 8). Production drops that code. */
declare const __DOGEAR_E2E__: boolean;
/** `version` from web/package.json: the site version `about()` reports. */
declare const __DOGEAR_VERSION__: string;
