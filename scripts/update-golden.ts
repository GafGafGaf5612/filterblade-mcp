import {copyFile, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import path from "node:path";
import {CdpConnection, isFilterBladeUrl, listPageTargets, selectFilterBladeTarget} from "../src/browser/cdp.js";
import {Bridge} from "../src/filterblade/bridge.js";
import {FilterBladeSession} from "../src/filterblade/session.js";
import {GOLDEN_BASE_NAME, GOLDEN_FILE_NAMES} from "../src/filterblade/selftest.js";
import {StateStore} from "../src/state/store.js";

if (process.env.FILTERBLADE_LIVE !== "1") {
  throw new Error("Set FILTERBLADE_LIVE=1 and FILTERBLADE_CDP_PORT to the live browser before updating goldens");
}

const projectRoot = process.cwd();
const port = process.env.FILTERBLADE_CDP_PORT ?? "9222";
const endpoint = `http://127.0.0.1:${port}`;
const appTabs = (await listPageTargets(endpoint)).filter((candidate) => isFilterBladeUrl(candidate.url));
if (appTabs.length !== 1) throw new Error(`expected exactly one FilterBlade tab, found ${appTabs.length}`);
const target = await selectFilterBladeTarget(endpoint);
const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);
try {
  const bridge = new Bridge(cdp);
  await bridge.inject();
  const session = new FilterBladeSession(bridge, new StateStore(projectRoot));
  await session.open();
  const status = await session.status();
  if (!status.filterVersion || status.filterVersion === "unknown") {
    throw new Error("FilterBlade did not report a filter version; refusing to update goldens");
  }
  const fixturePath = path.join(projectRoot, "tests", "fixtures", "start.filterBladeSaveFile");
  const outer = JSON.parse(await readFile(fixturePath, "utf8")) as Record<string, unknown>;
  const content = JSON.parse(String(outer.saveStateContent)) as Record<string, unknown>;
  const meta = content.metaData as Record<string, unknown>;
  meta.filterVersion = status.filterVersion;
  outer.saveStateContent = JSON.stringify(content);

  await mkdir(path.join(projectRoot, ".data"), {recursive: true});
  const updatedFixture = path.join(projectRoot, ".data", "start-updated.filterBladeSaveFile");
  await writeFile(updatedFixture, JSON.stringify(outer), "utf8");

  const current = await session.status();
  await session.loadState(path.relative(projectRoot, updatedFixture), current.revision, {
    allowBaseMismatch: true,
  });
  const out = path.join(projectRoot, ".data", "golden-update");
  await rm(out, {recursive: true, force: true});
  const result = await session.exportAll({outDir: path.relative(projectRoot, out), name: GOLDEN_BASE_NAME});
  const generated = result.files.map((file) => path.basename(file.path)).sort();
  const expected = [...GOLDEN_FILE_NAMES].sort();
  if (JSON.stringify(generated) !== JSON.stringify(expected)) {
    throw new Error(`unexpected export names:\n${generated.join("\n")}\nvs\n${expected.join("\n")}`);
  }
  for (const file of result.files) {
    await copyFile(file.path, path.join(projectRoot, "tests", "fixtures", "expected", path.basename(file.path)));
  }
  await copyFile(updatedFixture, fixturePath);
  console.log(`updated golden fixture and ${result.files.length} expected files for filter ${status.filterVersion}`);
  console.log(`fingerprint before self-test: ${status.fingerprint}`);
} finally {
  cdp.close();
}
