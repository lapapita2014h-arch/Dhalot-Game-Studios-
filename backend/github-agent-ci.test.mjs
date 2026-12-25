import test from "node:test";
import assert from "node:assert/strict";
import { createGithubAgent } from "./github-agent.mjs";

function response(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function githubWithFirstCheckFailure() {
  let branch = "";
  let writes = 0;
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/repos\/owner\/repo/, "");
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ method, path, body });

    if (method === "GET" && path === "/git/ref/heads/development") {
      return response({ object: { sha: "base-sha" } });
    }
    if (method === "GET" && path === "/git/commits/base-sha") {
      return response({ tree: { sha: "base-tree" } });
    }
    if (method === "GET" && path === "/git/trees/base-tree") {
      return response({
        truncated: false,
        tree: [{ type: "blob", path: "src/app.js", size: 100, sha: "base-blob" }]
      });
    }
    if (method === "GET" && path === "/contents/src/app.js" && parsed.searchParams.get("ref") === "development") {
      return response({
        encoding: "base64",
        content: Buffer.from("export const value = 'old';").toString("base64"),
        sha: "base-blob"
      });
    }
    if (method === "POST" && path === "/git/refs") {
      branch = body.ref.replace("refs/heads/", "");
      return response({ ref: body.ref }, 201);
    }
    if (method === "PUT" && path === "/contents/src/app.js") {
      writes += 1;
      return response({ commit: { sha: "commit-" + writes } }, 200);
    }
    if (method === "POST" && path === "/pulls") {
      return response({
        number: 7,
        html_url: "https://github.com/owner/repo/pull/7",
        draft: true,
        head: { sha: "commit-1" }
      }, 201);
    }
    if (method === "GET" && path === "/git/ref/heads/" + branch) {
      return response({ object: { sha: "commit-" + Math.max(writes, 1) } });
    }
    if (method === "GET" && path === "/commits/commit-1/check-runs") {
      return response({
        check_runs: [{
          id: 71,
          name: "backend-tests",
          status: "completed",
          conclusion: "failure",
          output: { summary: "A test expected value to equal 'fixed'." }
        }]
      });
    }
    if (method === "GET" && path === "/check-runs/71/annotations") {
      return response([{
        path: "src/app.js",
        start_line: 1,
        annotation_level: "failure",
        message: "Expected 'fixed' but received 'broken'."
      }]);
    }
    if (method === "GET" && path === "/contents/src/app.js" && parsed.searchParams.get("ref") === branch) {
      return response({ sha: "branch-blob-" + writes });
    }
    if (method === "GET" && path === "/commits/commit-2/check-runs") {
      return response({
        check_runs: [{
          id: 72,
          name: "backend-tests",
          status: "completed",
          conclusion: "success",
          output: {}
        }]
      });
    }
    if (method === "PATCH" && path === "/pulls/7") {
      return response({ number: 7, draft: true });
    }
    return response({ message: "Unexpected " + method + " " + path }, 500);
  };
  return { fetchImpl, calls, get writes() { return writes; } };
}

test("the agent repairs its own change after a real CI failure and rechecks the updated commit", async () => {
  const stub = githubWithFirstCheckFailure();
  const agent = createGithubAgent({
    token: "test-token",
    repository: "owner/repo",
    baseBranch: "development",
    fetchImpl: stub.fetchImpl,
    sleepImpl: async () => {},
    checkPollLimit: 2,
    checkPollIntervalMs: 0,
    maxFixAttempts: 1
  });

  let modelCalls = 0;
  const result = await agent.run({
    task: "Update the app module and satisfy the automated test.",
    provider: "qwen",
    generate: async prompt => {
      modelCalls += 1;
      if (modelCalls === 1) {
        return JSON.stringify({
          summary: "Update app module",
          files: [{ path: "src/app.js", content: "export const value = 'broken';" }],
          tests: ["backend-tests"],
          risks: []
        });
      }
      assert.match(prompt, /Expected 'fixed' but received 'broken'/);
      return JSON.stringify({
        summary: "Fix app module based on CI",
        files: [{ path: "src/app.js", content: "export const value = 'fixed';" }],
        tests: ["backend-tests"],
        risks: []
      });
    }
  });

  assert.equal(modelCalls, 2);
  assert.equal(stub.writes, 2);
  assert.equal(result.fixAttempts, 1);
  assert.equal(result.checks.state, "passed");
  assert.equal(result.checks.passed, true);
  assert.equal(result.testsExecuted, true);
  assert.equal(result.autoMerged, false);
  assert.equal(result.pullRequest.draft, true);
  assert.ok(stub.calls.some(call => call.method === "PATCH" && call.path === "/pulls/7"));
});

test("a failed CI check remains visible and is not auto-merged when no repair is allowed", async () => {
  const stub = githubWithFirstCheckFailure();
  const agent = createGithubAgent({
    token: "test-token",
    repository: "owner/repo",
    baseBranch: "development",
    fetchImpl: stub.fetchImpl,
    sleepImpl: async () => {},
    checkPollLimit: 1,
    checkPollIntervalMs: 0,
    maxFixAttempts: 0
  });

  const result = await agent.run({
    task: "Make a change.",
    provider: "qwen",
    generate: async () => JSON.stringify({
      summary: "Initial change",
      files: [{ path: "src/app.js", content: "export const value = 'broken';" }],
      tests: [],
      risks: []
    })
  });

  assert.equal(result.checks.state, "failed");
  assert.equal(result.checks.passed, false);
  assert.equal(result.testsExecuted, false);
  assert.equal(result.fixAttempts, 0);
  assert.equal(result.autoMerged, false);
  assert.equal(result.pullRequest.draft, true);
});
