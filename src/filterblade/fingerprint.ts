import fs from "node:fs/promises";
import path from "node:path";
import type {Bridge, Fingerprint} from "./bridge.js";

function verifiedPath(projectRoot: string): string {
  return path.join(projectRoot, "state", "verified-fingerprints.json");
}

export async function loadVerifiedFingerprints(projectRoot: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(verifiedPath(projectRoot), "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function recordVerifiedFingerprint(projectRoot: string, value: string): Promise<void> {
  const file = verifiedPath(projectRoot);
  await fs.mkdir(path.dirname(file), {recursive: true});
  const current = await loadVerifiedFingerprints(projectRoot);
  const next = [...new Set([...current, value])].sort();
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(next, null, 2), "utf8");
  await fs.rename(temp, file);
}

export class FingerprintGate {
  constructor(
    private readonly projectRoot: string,
    private readonly bridge: Bridge,
  ) {}

  async status(): Promise<{fingerprint: Fingerprint; verified: boolean}> {
    const fingerprint = await this.bridge.fingerprint();
    const verified = (await loadVerifiedFingerprints(this.projectRoot)).includes(fingerprint.value);
    return {fingerprint, verified};
  }

  async ensureWritable(): Promise<Fingerprint> {
    const {fingerprint, verified} = await this.status();
    if (!verified) {
      throw new Error(
        `APP_CHANGED_UNVERIFIED: ${fingerprint.value} (app ${fingerprint.appVersion ?? "unknown"}, filter ${fingerprint.filterVersion ?? "unknown"})`,
      );
    }
    return fingerprint;
  }

  async record(): Promise<string> {
    const fingerprint = await this.bridge.fingerprint();
    await recordVerifiedFingerprint(this.projectRoot, fingerprint.value);
    return fingerprint.value;
  }
}
