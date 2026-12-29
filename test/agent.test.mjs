import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const worker = join(root, "scripts/run.mjs");
const version = JSON.parse(readFileSync(join(root, "package.json"))).devDependencies.nanoodle;
const posix = { skip: process.platform === "win32" };

test("the composite action forwards the optional Agent flags", () => {
  const yaml = readFileSync(join(root, "action.yml"), "utf8");
  for (const [name, variable] of [
    ["catalog", "INPUT_CATALOG"], ["video-models", "INPUT_VIDEO_MODELS"], ["save-step", "INPUT_SAVE_STEP"],
  ]) {
    const block = yaml.split("  " + name + ":\n")[1]?.split(/\n  \S/)[0] ?? "";
    assert.match(block, /required: false/);
    assert.match(block, /default: ""/);
    assert.ok(yaml.includes(variable + ": ${{ inputs." + name + " }}"));
  }
});

// A locally packed player URL. Text and Join cost nothing and require no API.
const graph = {
  v: 1,
  nodes: [
    { id: "first", type: "text", fields: { text: "before" } },
    { id: "part 2=β", type: "text", fields: { text: "right" } },
    { id: "last", type: "join", name: "Final", fields: {} },
  ],
  links: ["first", "part 2=β"].map((node, i) => ({
    id: "w" + i, from: { node, port: "text" }, to: { node: "last", port: i ? "b" : "a" },
  })),
};
const link = "https://nanoodle.com/play#a=" + gzipSync(JSON.stringify({ v: 1, graph })).toString("base64url");
const video = "video models & tests.json";
const catalog = "audio models & tests.json";
const text = "private-input=left", separator = "_private-setting_";

function run(t, overrides = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "noodle-agent-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const read = path => readFileSync(resolve(cwd, path), "utf8");
  writeFileSync(join(cwd, video), JSON.stringify({ data: [{ id: "fixture", supported_parameters: { parameters: {} } }] }));
  writeFileSync(join(cwd, catalog), JSON.stringify({ audio: [{ id: "fixture-audio" }] }));
  writeFileSync(join(cwd, "broken.json"), "{private-catalog");

  // Shadow npx and run only the installed CLI. Record the exact arguments,
  // including repeats, so the CLI's own deduplication cannot hide mistakes.
  const cli = new URL("../node_modules/nanoodle/bin/nanoodle.mjs", import.meta.url);
  writeFileSync(join(cwd, "npx"), [
    "#!" + process.execPath,
    "require('node:fs').appendFileSync('calls', JSON.stringify(process.argv.slice(2)) + '\\n');",
    "globalThis.fetch = () => { throw Error('unexpected network request'); };",
    "process.argv.splice(2, 2);",
    "import(" + JSON.stringify(cli.href) + ");",
  ].join("\n"), { mode: 0o755 });
  const proc = spawnSync(process.execPath, [worker], {
    cwd, encoding: "utf8", timeout: 15000,
    env: {
      PATH: cwd, GITHUB_OUTPUT: join(cwd, "outputs"), INPUT_GRAPH: link, INPUT_API_KEY: "",
      INPUT_INPUTS: "first.text=" + text, INPUT_SET: "last.sep=" + separator,
      INPUT_SAVE_STEP: " part 2=β\r\n # skip\r\n\r\nfirst\npart 2=β ",
      INPUT_OUT_DIR: "out", ...overrides,
    },
  });
  assert.ifError(proc.error);
  const calls = existsSync(join(cwd, "calls")) ? read("calls").trim().split("\n").map(line => JSON.parse(line)) : [];
  return { calls, status: proc.status, logs: proc.stdout + proc.stderr, read };
}

for (const [key, flag, file] of [
  ["INPUT_VIDEO_MODELS", "--video-models", video],
  ["INPUT_CATALOG", "--catalog", catalog],
]) {
  test("player links and saved steps work with " + flag + " in the installed CLI", posix, t => {
    const { calls, status, read } = run(t, {
      INPUT_CATALOG: " ", INPUT_VIDEO_MODELS: " ", [key]: "  " + file + "  ",
    });
    assert.equal(status, 0);
    assert.deepEqual(calls, [[
      "--yes", "nanoodle@" + version, "run", link, "--input", "first.text=" + text, "--set", "last.sep=" + separator,
      flag, file, "--save-step", "part 2=β", "--save-step", "first", "--out", "out", "--json",
    ]]);
    const outputs = read("outputs");
    assert.match(outputs, /^cost-usd=0$/m);
    const result = JSON.parse(read(outputs.match(/^result-json=(.+)$/m)[1]));
    assert.deepEqual(result.outputs, { Final: text + separator + "right" });
    assert.equal(read(result.stepFiles.first.text), text);
    assert.equal(read(result.stepFiles["part 2=β"].text), "right");
  });

  test("invalid JSON for " + flag + " fails without copying its contents to logs", posix, t => {
    const { calls, status, logs, read } = run(t, { [key]: "broken.json" });
    assert.equal(status, 1);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(read("out/nanoodle-result.json")).runError.code, "invalid-json");
    for (const value of ["private-catalog", link, text, separator]) assert(!logs.includes(value));
  });
}

test("conflicting catalog inputs fail before npx without printing either path", posix, t => {
  const { calls, status, logs } = run(t, { INPUT_CATALOG: catalog, INPUT_VIDEO_MODELS: video });
  assert.equal(status, 1);
  assert.equal(calls.length, 0);
  assert.match(logs, /catalog/i);
  assert.match(logs, /video-models/i);
  for (const value of [catalog, video, link, text, separator]) assert(!logs.includes(value));
});

test("the action keeps graph links, input values and settings out of logs", posix, t => {
  const { status, logs, calls } = run(t, { INPUT_CATALOG: " ", INPUT_VIDEO_MODELS: " ", INPUT_SAVE_STEP: "# none\n" });
  assert.equal(status, 0);
  assert.equal(calls.length, 1);
  for (const flag of ["--catalog", "--video-models", "--save-step"]) assert(!calls[0].includes(flag));
  for (const privateValue of [link.split("#a=")[1], text, separator]) assert(!logs.includes(privateValue));
});

test("an unknown step fails in the CLI once and preserves the failure report", posix, t => {
  const { calls, status, read } = run(t, { INPUT_SAVE_STEP: "absent" });
  assert.equal(status, 1);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(read("out/nanoodle-result.json")).runError.code, "invalid-input");
});

for (const [key, reason, value] of [
  ["INPUT_INPUTS", "a missing equals sign", "first.text=ok\nprivate-malformed"],
  ["INPUT_SET", "an empty setting name", "=private-malformed"],
  ["INPUT_SAVE_STEP", "a leading dash", "first\n--private-malformed"],
  ["INPUT_SAVE_STEP", "an embedded tab", "step\tprivate-malformed"],
  ["INPUT_VIDEO_MODELS", "a multiline path", "list.json\nprivate-malformed"],
  ["INPUT_VIDEO_MODELS", "a leading dash", "--private-malformed"],
  ["INPUT_CATALOG", "a multiline path", "list.json\nprivate-malformed"],
  ["INPUT_CATALOG", "a leading dash", "--private-malformed"],
]) {
  test("rejects " + reason + " in " + key + " before npx without echoing the value", posix, t => {
    const { status, logs, calls } = run(t, { [key]: value });
    assert.equal(status, 1);
    assert.equal(calls.length, 0);
    assert(!logs.includes("private-malformed"));
  });
}
