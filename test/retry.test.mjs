import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const extension = fileURLToPath(new URL("../extension.ts", import.meta.url));
const ipError = "Your IP is not authorized to make this request.";
const token = `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "local-test" } })).toString("base64url")}.fixture`;

function sendEvents(res, ...events) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
}

const item = { id: "msg_fixture", type: "message", role: "assistant", content: [] };
const text = "Recovered.";
const replies = {
  ip(req, res) { httpError(res, ipError); },
  other(req, res) { httpError(res, "Access denied for a different reason."); },
  unavailable(req, res) { httpError(res, "The service is temporarily unavailable.", 503); },
  sse(req, res) { sendEvents(res, { type: "error", code: "ip_not_authorized", message: ipError }); },
  success(req, res) {
    const done = { ...item, content: [{ type: "output_text", text }] };
    sendEvents(res,
      { type: "response.output_item.added", item },
      { type: "response.output_text.delta", delta: text },
      { type: "response.output_item.done", item: done },
      { type: "response.completed", response: { id: "resp_fixture", status: "completed", output: [done], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    );
  },
};

function httpError(res, message, status = 403) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message } }));
}

async function scenario(t, sequence, { enabled = true, maxRetries = 2, loadExtension = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pi-codex-ip-retry-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests = [];
  const server = createServer((req, res) => {
    const reply = sequence[requests.length] ?? sequence.at(-1);
    requests.push([req.method, req.url]);
    req.resume();
    replies[reply](req, res);
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await writeFile(join(dir, "settings.json"), JSON.stringify({ transport: "sse", retry: { enabled, maxRetries, baseDelayMs: 10 } }));
  await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
    type: "oauth", access: token, refresh: "local-test", expires: Date.now() + 3600000,
  } }));
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    api: "openai-codex-responses",
    models: [{ id: "codex-fixture", name: "Local Codex fixture" }],
  } } }));
  const child = run(process.env.PI_BIN || "pi", [
    "--agent-dir", dir, "--offline", "--no-session", "--no-extensions", "--no-context-files",
    "--mode", "json", "--model", "openai-codex/codex-fixture",
    ...(loadExtension ? ["-e", extension] : []), "Test native retry.",
  ], { cwd: dir, timeout: 15000, env: { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } });
  child.child.stdin.end();
  const { stdout, stderr } = await child.catch(error => {
    if (error.code === 1 && !error.signal && error.stdout) return error;
    throw new Error(`${error.message}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`);
  });
  const events = stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const delays = events.filter(event => event.type === "auto_retry_start").map(event => event.delayMs);
  const retryEnd = events.find(event => event.type === "auto_retry_end");
  const final = events.filter(event => event.type === "message_end" && event.message?.role === "assistant").at(-1)?.message;
  assert.ok(final, `${stderr}\n${stdout}`);
  assert.deepEqual(requests, Array.from({ length: delays.length + 1 }, () => ["POST", "/codex/responses"]));
  return { delays, retryEnd, final };
}

test("without the extension Pi does not retry the IP error", async t => {
  const { delays, final } = await scenario(t, ["ip"], { loadExtension: false });
  assert.deepEqual(delays, []);
  assert.equal(final.errorMessage, ipError);
});

test("HTTP IP errors use Pi's exponential backoff and then recover", async t => {
  const { delays, final, retryEnd } = await scenario(t, ["ip", "ip", "success"]);
  assert.deepEqual(delays, [10, 20]);
  assert.equal(retryEnd.success, true);
  assert.equal(final.content[0].text, text);
});

test("IP errors within SSE also retry", async t => {
  const { delays, retryEnd } = await scenario(t, ["sse", "success"]);
  assert.deepEqual(delays, [10]);
  assert.equal(retryEnd.success, true);
});

test("persistent IP errors stop at Pi's configured retry limit", async t => {
  const { delays, final, retryEnd } = await scenario(t, ["ip"], { maxRetries: 1 });
  assert.deepEqual(delays, [10]);
  assert.equal(retryEnd.success, false);
  assert.equal(final.errorMessage.split("\n")[0], ipError);
});

test("retry.enabled=false disables automatic retries", async t => {
  const { delays, final } = await scenario(t, ["ip"], { enabled: false });
  assert.deepEqual(delays, []);
  assert.equal(final.stopReason, "error");
});

test("unrelated HTTP 403 errors are neither changed nor retried", async t => {
  const { delays, final } = await scenario(t, ["other"]);
  assert.deepEqual(delays, []);
  assert.equal(final.errorMessage, "Access denied for a different reason.");
});

test("a native-retryable 503 is not relabeled", async t => {
  const { delays, retryEnd, final } = await scenario(t, ["unavailable"], { maxRetries: 1 });
  assert.deepEqual(delays, [10]);
  assert.equal(retryEnd.success, false);
  assert.equal(final.errorMessage, "The service is temporarily unavailable.");
});
