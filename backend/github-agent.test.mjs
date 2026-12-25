import test from "node:test";
import assert from "node:assert/strict";
import { AgentError, createGithubAgent, isSafeAgentPath, validateAgentChanges } from "./github-agent.mjs";

test("el agente solo permite rutas de código y documentación, y bloquea secretos o rutas peligrosas", () => {
  assert.equal(isSafeAgentPath("historia-estrategica/src/engine.js"), true);
  assert.equal(isSafeAgentPath("historia-estrategica/docs/arquitectura.md"), true);
  for (const path of [
    "../outside.js",
    "/tmp/file.js",
    "historia-estrategica/../../outside.js",
    ".github/workflows/test.yml",
    "backend/.env",
    "historia-estrategica/package.json",
    "historia-estrategica/credentials.json",
    "historia-estrategica/keys/private.pem",
    "historia-estrategica/node_modules/x.js"
  ]) assert.equal(isSafeAgentPath(path), false, path);
});

test("el plan del modelo se valida y limita el número, tamaño y rutas de archivos", () => {
  const valid = validateAgentChanges({
    summary: "Mejora el módulo económico",
    files: [{ path: "historia-estrategica/src/economy.js", content: "export const value = 1;" }],
    tests: ["npm test --prefix historia-estrategica"],
    risks: []
  });
  assert.equal(valid.files.length, 1);
  assert.throws(() => validateAgentChanges({ summary: "x", files: [{ path: "../oops.js", content: "x" }] }), AgentError);
  assert.throws(() => validateAgentChanges({ summary: "x", files: [{ path: "src/a.js", content: "a" }, { path: "src/a.js", content: "b" }] }), /repite/);
  assert.throws(() => validateAgentChanges({ summary: "x", files: [] }), /entre 1 y 6/);
});

test("el agente crea una rama aislada y una Pull Request en borrador sin tocar main", async () => {
  const calls = [];
  const baseFile = "export function calculateBalance() { return 10; }";
  const baseSha = "1111111111111111111111111111111111111111";
  const treeSha = "2222222222222222222222222222222222222222";
  let createdBranch = "";
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || "GET";
    calls.push({ path: parsed.pathname, method, body: options.body ? JSON.parse(options.body) : null });
    let data;
    if (method === "GET" && parsed.pathname.endsWith("/git/ref/heads/historia-estrategica-desde-cero")) {
      data = { object: { sha: baseSha } };
    } else if (method === "GET" && parsed.pathname.endsWith("/git/commits/" + baseSha)) {
      data = { tree: { sha: treeSha } };
    } else if (method === "GET" && parsed.pathname.endsWith("/git/trees/" + treeSha)) {
      data = { truncated: false, tree: [{ type: "blob", path: "historia-estrategica/src/economy.js", sha: "blob-1", size: baseFile.length }] };
    } else if (method === "GET" && parsed.pathname.endsWith("/contents/historia-estrategica/src/economy.js")) {
      data = { encoding: "base64", content: Buffer.from(baseFile).toString("base64") };
    } else if (method === "POST" && parsed.pathname.endsWith("/git/refs")) {
      createdBranch = JSON.parse(options.body).ref.replace("refs/heads/", "");
      data = { ref: "refs/heads/" + createdBranch };
    } else if (method === "GET" && createdBranch && parsed.pathname.endsWith("/git/ref/heads/" + createdBranch)) {
      data = { object: { sha: "branch-commit" } };
    } else if (method === "GET" && parsed.pathname.endsWith("/commits/branch-commit/check-runs")) {
      data = { check_runs: [] };
    } else if (method === "PUT" && parsed.pathname.endsWith("/contents/historia-estrategica/src/economy.js")) {
      data = { content: { path: "historia-estrategica/src/economy.js" } };
    } else if (method === "POST" && parsed.pathname.endsWith("/pulls")) {
      const body = JSON.parse(options.body);
      assert.equal(body.base, "historia-estrategica-desde-cero");
      assert.equal(body.draft, true);
      data = { number: 88, html_url: "https://github.com/example/repo/pull/88", draft: true };
    } else if (method === "PATCH" && parsed.pathname.endsWith("/pulls/88")) {
      data = { number: 88, draft: true };
    } else {
      throw new Error("Solicitud GitHub inesperada: " + method + " " + parsed.pathname);
    }
    return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const agent = createGithubAgent({
    token: "test-token-not-real",
    repository: "example/repo",
    baseBranch: "historia-estrategica-desde-cero",
    fetchImpl,
    now: () => new Date("2026-12-25T12:00:00.000Z").getTime(),
    checkPollLimit: 1,
    checkPollIntervalMs: 0
  });
  assert.equal(agent.status().enabled, true);
  const result = await agent.run({
    task: "Mejora el balance económico y agrega una prueba.",
    provider: "qwen",
    generate: async prompt => {
      assert.match(prompt, /CONTEXTO DE ARCHIVOS/);
      return JSON.stringify({
        summary: "Mejorar el balance económico",
        files: [{ path: "historia-estrategica/src/economy.js", content: "export function calculateBalance() { return 12; }" }],
        tests: ["Añadir una prueba para calculateBalance"],
        risks: ["Revisar compatibilidad con partidas guardadas"]
      });
    }
  });
  assert.equal(result.pullRequest.number, 88);
  assert.equal(result.testsExecuted, false);
  assert.match(result.branch, /^davo-agent\//);
  assert.equal(calls.some(call => call.method === "POST" && call.path.endsWith("/git/refs")), true);
  assert.equal(calls.some(call => call.method === "PUT" && call.path.endsWith("/contents/historia-estrategica/src/economy.js")), true);
  const pullCall = calls.find(call => call.method === "POST" && call.path.endsWith("/pulls"));
  assert.equal(pullCall.body.head, result.branch);
  assert.notEqual(pullCall.body.base, "main");
});

test("el agente permanece desactivado sin token GitHub y rechaza la rama principal", async () => {
  const missingToken = createGithubAgent({
    token: "",
    repository: "example/repo",
    baseBranch: "historia-estrategica-desde-cero"
  });
  assert.equal(missingToken.status().enabled, false);
  assert.ok(missingToken.status().missing.includes("DAVO_GITHUB_TOKEN"));
  await assert.rejects(
    missingToken.run({ task: "Haz un cambio", provider: "qwen", generate: async () => "{}" }),
    error => error instanceof AgentError && error.status === 503
  );
  const mainBranch = createGithubAgent({
    token: "test-token-not-real",
    repository: "example/repo",
    baseBranch: "main"
  });
  assert.equal(mainBranch.status().enabled, false);
  assert.ok(mainBranch.status().missing.some(item => item.includes("DAVO_GITHUB_BASE_BRANCH")));
});
