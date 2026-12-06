import {z} from "zod";
import {revisionOf} from "../core/revision.js";
import {FILTERBLADE_ORIGIN, type CdpConnection} from "../browser/cdp.js";
import {BRIDGE_GLOBAL, BRIDGE_SOURCE, BRIDGE_VERSION} from "./bridgeSource.js";

const selfCheckSchema = z.object({
  ok: z.boolean(),
  missing: z.array(z.string()),
  appVersion: z.string().nullable(),
  filterVersion: z.string().nullable(),
  optionFileVersion: z.string().nullable(),
});

const fingerprintSchema = z.object({
  appVersion: z.string().nullable(),
  filterVersion: z.string().nullable(),
  optionFileVersion: z.string().nullable(),
  indexToFilterIdentifier: z.array(z.string()),
});

export type SelfCheckResult = z.infer<typeof selfCheckSchema>;
export type Fingerprint = z.infer<typeof fingerprintSchema> & {value: string};

export class Bridge {
  private cdp: CdpConnection;
  private reconnectPromise: Promise<CdpConnection> | null = null;

  constructor(
    cdp: CdpConnection,
    private readonly expectedOrigin: string = FILTERBLADE_ORIGIN,
    private readonly reconnect?: () => Promise<CdpConnection>,
  ) {
    this.cdp = cdp;
  }

  private async ensureConnection(): Promise<void> {
    if (!this.cdp.isClosed) return;
    if (!this.reconnect) return;
    if (!this.reconnectPromise) {
      this.reconnectPromise = this.reconnect().finally(() => {
        this.reconnectPromise = null;
      });
    }
    this.cdp = await this.reconnectPromise;
  }

  private async assertOrigin(): Promise<void> {
    const href = await this.cdp.evaluate<string>("location.href").catch(() => "");
    try {
      if (new URL(href).origin !== this.expectedOrigin) {
        throw new Error(`ORIGIN_CHANGED: ${href} is not ${this.expectedOrigin}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("ORIGIN_CHANGED")) throw error;
      throw new Error(`ORIGIN_CHANGED: ${href || "unknown"} is not ${this.expectedOrigin}`);
    }
  }

  async inject(): Promise<void> {
    for (let attempt = 0; attempt < 10; attempt++) {
      await this.assertOrigin();
      const ready = await this.cdp.evaluate<boolean>("document.readyState === 'complete'").catch(() => false);
      if (!ready) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      const present = await this.cdp.evaluate<boolean>(
        `typeof window["${BRIDGE_GLOBAL}"] === "object" && window["${BRIDGE_GLOBAL}"].version === ${BRIDGE_VERSION}`,
      ).catch(() => false);
      if (!present) await this.cdp.evaluate(BRIDGE_SOURCE);
      const version = await this.cdp.evaluate<number | undefined>(
        `window["${BRIDGE_GLOBAL}"]?.version`,
      ).catch(() => undefined);
      if (version === BRIDGE_VERSION) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("BRIDGE_INJECTION_FAILED");
  }

  async focus(): Promise<void> {
    await this.ensureConnection();
    await this.cdp.send("Page.bringToFront");
  }

  async call<T = unknown>(method: string, args: unknown[] = [], timeoutMs?: number): Promise<T> {
    await this.ensureConnection();
    await this.assertOrigin();
    const present = await this.cdp
      .evaluate<boolean>(`typeof window["${BRIDGE_GLOBAL}"] === "object"`)
      .catch(() => false);
    if (!present) await this.inject();
    const result = await this.cdp.send<{result?: {objectId?: string}}>("Runtime.evaluate", {
      expression: `window["${BRIDGE_GLOBAL}"]`,
    });
    const objectId = result.result?.objectId;
    if (!objectId) throw new Error("BRIDGE_NOT_INJECTED");
    try {
      return await this.cdp.callFunctionOn<T>(
        objectId,
        "function(method, args) { return this[method](...args); }",
        [method, args],
        timeoutMs,
      );
    } finally {
      // Runtime.evaluate created a remote object; release it even when the
      // bridge call itself threw or timed out.
      await this.cdp.send("Runtime.releaseObject", {objectId}).catch(() => undefined);
    }
  }

  async selfCheck(): Promise<SelfCheckResult> {
    return selfCheckSchema.parse(await this.call("selfCheck"));
  }

  async fingerprint(): Promise<Fingerprint> {
    const raw = fingerprintSchema.parse(await this.call("fingerprint"));
    // The loaded filter version is user state, not site state. Including it
    // would invalidate verification whenever the user loads another filter.
    return {
      ...raw,
      value: revisionOf({
        appVersion: raw.appVersion,
        optionFileVersion: raw.optionFileVersion,
        indexToFilterIdentifier: raw.indexToFilterIdentifier,
      }),
    };
  }
}
