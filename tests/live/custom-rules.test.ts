import test from "node:test";
import assert from "node:assert/strict";
import {connectLive, ensureCustomRule, removeCustomRule} from "./support.js";

const live = process.env.FILTERBLADE_LIVE === "1";

test("live custom rule and section reads", {skip: !live}, async (t) => {
  const {cdp, session} = await connectLive();
  const ensured = await ensureCustomRule(session, cdp);
  if (!ensured) {
    t.skip("no loaded custom rule or frozen template is available");
    cdp.close();
    return;
  }
  try {
    const rules = await session.listCustomRules();
    assert.match(rules.revision, /^sha256:/);
    assert.ok(rules.rules.length > 0);
    const first = rules.rules[0]!;
    const detail = await session.getCustomRule(first.entryId);
    assert.equal(detail.entryId, first.entryId);
    assert.match(detail.raw, /FilterBlade|Show|Hide/);
    const sections = await session.listSections();
    assert.ok(sections.sections.length > 0);
    assert.match(sections.revision, /^sha256:/);
  } finally {
    if (ensured.created) await removeCustomRule(session, ensured.rule.entryId);
    cdp.close();
  }
});
