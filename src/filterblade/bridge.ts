import {z} from "zod";
import {revisionOf} from "../core/revision.js";
import type {CdpConnection} from "../browser/cdp.js";
import {BRIDGE_SOURCE, BRIDGE_VERSION} from "./bridgeSource.js";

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
  constructor(private readonly cdp: CdpConnection) {}

  async inject(): Promise<void> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const ready = await this.cdp.evaluate<boolean>("document.readyState === 'complete'").catch(() => false);
      if (!ready) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      const present = await this.cdp.evaluate<boolean>(
        `typeof window.__fbBridge_v1 === "object" && window.__fbBridge_v1.version === ${BRIDGE_VERSION}`,
      ).catch(() => false);
      if (!present) await this.cdp.evaluate(BRIDGE_SOURCE);
      const version = await this.cdp.evaluate<number | undefined>("window.__fbBridge_v1?.version").catch(() => undefined);
      if (version === BRIDGE_VERSION) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("BRIDGE_INJECTION_FAILED");
  }

  async call<T = unknown>(method: string, args: unknown[] = []): Promise<T> {
    const result = await this.cdp.send<{result?: {objectId?: string}}>("Runtime.evaluate", {
      expression: "window.__fbBridge_v1",
    });
    const objectId = result.result?.objectId;
    if (!objectId) throw new Error("BRIDGE_NOT_INJECTED");
    return this.cdp.callFunctionOn<T>(
      objectId,
      "function(method, args) { return this[method](...args); }",
      [method, args],
    );
  }

  async selfCheck(): Promise<SelfCheckResult> {
    return selfCheckSchema.parse(await this.call("selfCheck"));
  }

  async fingerprint(): Promise<Fingerprint> {
    const raw = fingerprintSchema.parse(await this.call("fingerprint"));
    return {...raw, value: revisionOf(raw)};
  }
}
