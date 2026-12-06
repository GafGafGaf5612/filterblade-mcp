import test from "node:test";
import assert from "node:assert/strict";
import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const enabled = process.env.FILTERBLADE_CONTRACT === "1";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<number | null | "timeout"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

test("stdio server keeps stdout pure JSON-RPC", {skip: !enabled}, async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "fb-mcp-stdio-"));
  const child = spawn(process.execPath, ["dist/mcp/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      FILTERBLADE_FAKE: "1",
      FILTERBLADE_PROJECT_ROOT: projectRoot,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stdoutLines: string[] = [];
  const badLines: string[] = [];
  const stderrLines: string[] = [];
  const waiters = new Map<number, (value: unknown) => void>();

  child.stderr.on("data", (chunk: Buffer) => {
    stderrLines.push(chunk.toString());
  });
  const reader = readline.createInterface({input: child.stdout});
  reader.on("line", (line) => {
    stdoutLines.push(line);
    try {
      const message = JSON.parse(line) as {id?: number; result?: unknown; error?: unknown};
      if (message.id != null) {
        const resolve = waiters.get(message.id);
        if (resolve) {
          waiters.delete(message.id);
          resolve(message);
        }
      }
    } catch {
      badLines.push(line);
    }
  });

  function send(message: unknown): void {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function request(id: number, method: string, params: unknown): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, 10_000);
      waiters.set(id, (value) => {
        clearTimeout(timer);
        resolve(value as Record<string, unknown>);
      });
      send({jsonrpc: "2.0", id, method, params});
    });
  }

  try {
    const initialized = await request(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: {name: "purity-test", version: "0.0.0"},
    });
    const initResult = initialized.result as {serverInfo?: {name?: string}};
    assert.equal(initResult.serverInfo?.name, "filterblade-mcp");

    send({jsonrpc: "2.0", method: "notifications/initialized"});
    const listed = await request(2, "tools/list", {});
    const listResult = listed.result as {tools?: Array<{name: string}>};
    assert.equal(listResult.tools?.length, 120);
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_status"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_entries"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_get_operation"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_tier_lists"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_get_btm"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_edit_btm"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_edit_tier_list"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_edit_tier_structure"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_custom_rules"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_get_custom_rule"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_sections"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_edit_custom_rule"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_wait_operation"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_bulk_edit_rules"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_bulk_edit_custom_rules"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_lint_filter"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_themes"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_set_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_filter_bases"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_create_filter"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_my_filters_rename"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_my_filters_duplicate"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_edit_btm_layer"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_simulate"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_export_strictness"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_diff_files"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_diff_live_file"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_navigate"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_my_filters_sharing"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_my_filters_set_public"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_import_filter"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_get_filter_stats"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_diff_cloud"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_my_filters_export"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_prune_snapshots"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_tag_snapshot"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_restore_latest"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_export_snapshot"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_undo"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_redo"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_export_tier_list_csv"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_import_tier_list_csv"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_export_btm_csv"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_import_btm_csv"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_explain_item"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_create_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_edit_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_delete_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_rename_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_custom_themes"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_get_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_presets"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_apply_preset"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_remove_preset"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_custom_sounds"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_upload_custom_sound"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_remove_custom_sound"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_export_custom_sounds"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_export_option_file"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_import_option_file"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_public_filters"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_load_public_filter"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_preview_filter"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_search_rules"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_find_base_type"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_doctor"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_my_filters_set_metadata"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_export_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_import_theme"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_my_filters_prune"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_get_rule_history"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_save_preset"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_delete_preset"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_fix_lint"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_list_active_presets"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_verify_exports"));
    assert.ok(listResult.tools?.some((tool) => tool.name === "fb_set_game"));

    const status = await request(3, "tools/call", {name: "fb_status", arguments: {}});
    const statusResult = status.result as {content?: Array<{type: string; text: string}>};
    const parsed = JSON.parse(statusResult.content?.[0]?.text ?? "{}") as {
      filterName?: string;
      saveLoaded?: boolean;
      customizerLoaded?: boolean;
      customRuleCount?: number;
      sectionCount?: number;
    };
    assert.equal(parsed.filterName, "Fake Filter");
    assert.equal(parsed.saveLoaded, false);
    assert.equal(parsed.customizerLoaded, false);
    assert.equal(parsed.customRuleCount, 0);
    assert.equal(parsed.sectionCount, 0);

    assert.deepEqual(badLines, []);
    assert.equal(stdoutLines.some((line) => line.includes("[filterblade-mcp")), false);
    assert.ok(stderrLines.join("").includes("ready"), "diagnostics should go to stderr");

    child.stdin.end();
    const exit = await waitForExit(child, 5_000);
    if (exit === "timeout") {
      child.kill();
      assert.fail(`server did not exit after stdin closed; stderr: ${stderrLines.join("")}`);
    }
    assert.equal(exit, 0);
  } finally {
    reader.close();
    if (child.exitCode == null) child.kill();
    await delay(200);
    await rm(projectRoot, {recursive: true, force: true});
  }
});
