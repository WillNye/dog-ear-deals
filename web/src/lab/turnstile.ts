/**
 * Explicit-render Turnstile widget that hands out single-use tokens to SessionManager. index.html loads
 * `api.js?render=explicit`; tokens are never logged or stored.
 */

interface TurnstileApi {
  render(
    el: HTMLElement,
    opts: {
      sitekey: string;
      callback: (token: string) => void;
      "error-callback": () => void;
      "expired-callback": () => void;
    },
  ): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_WAIT_MS = 15_000;
const TOKEN_WAIT_MS = 60_000;

type Waiter = { resolve: (t: string) => void; reject: (e: Error) => void };

export class TurnstileTokens {
  private widgetId: string | null = null;
  private latest: string | null = null;
  private consumed = false;
  private waiters: Waiter[] = [];
  private mounted: Promise<void> | null = null;
  private generation = 0;
  private onStatus: (s: string) => void;

  constructor(
    private readonly sitekey: string,
    onStatus: (status: string) => void = () => undefined,
  ) {
    this.onStatus = onStatus;
  }

  setStatusListener(onStatus: (status: string) => void): void {
    this.onStatus = onStatus;
  }

  /** Renders the widget into `el` once the Turnstile script has loaded. */
  mount(el: HTMLElement): Promise<void> {
    this.mounted ??= this.waitForScript().then((api) => {
      this.widgetId = api.render(el, {
        sitekey: this.sitekey,
        callback: (token) => this.deliver(token),
        "error-callback": () => {
          this.onStatus("Turnstile error");
          this.failWaiters(new Error("turnstile_error"));
        },
        "expired-callback": () => {
          this.latest = null;
          this.onStatus("Turnstile token expired");
        },
      });
      this.onStatus("Turnstile ready");
    });
    return this.mounted;
  }

  unmount(): void {
    this.generation += 1; // stops a pending wait for the script
    if (this.widgetId !== null) window.turnstile?.remove(this.widgetId);
    this.widgetId = null;
    this.mounted = null;
    this.failWaiters(new Error("turnstile_unmounted"));
  }

  /** A fresh single-use token: the one already solved, or a new solve after resetting the widget. */
  async getToken(): Promise<string> {
    if (!this.mounted) throw new Error("turnstile_not_mounted");
    await this.mounted;
    if (this.latest) {
      const token = this.latest;
      this.latest = null;
      this.consumed = true;
      return token;
    }
    if (this.consumed && this.widgetId !== null) {
      this.consumed = false;
      window.turnstile?.reset(this.widgetId);
    }
    return new Promise<string>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: (t) => {
          clearTimeout(timer);
          resolve(t);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error("turnstile_timeout"));
      }, TOKEN_WAIT_MS);
      this.waiters.push(waiter);
    });
  }

  private deliver(token: string): void {
    this.onStatus("Turnstile solved");
    const waiter = this.waiters.shift();
    if (waiter) {
      this.consumed = true;
      waiter.resolve(token);
    } else {
      this.latest = token;
    }
  }

  private failWaiters(e: Error): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w.reject(e);
  }

  private waitForScript(): Promise<TurnstileApi> {
    const generation = this.generation;
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const check = () => {
        if (generation !== this.generation) return reject(new Error("turnstile_unmounted"));
        if (window.turnstile) return resolve(window.turnstile);
        if (Date.now() - started > SCRIPT_WAIT_MS) {
          this.onStatus("Turnstile script did not load");
          return reject(new Error("turnstile_unavailable"));
        }
        setTimeout(check, 200);
      };
      check();
    });
  }
}
