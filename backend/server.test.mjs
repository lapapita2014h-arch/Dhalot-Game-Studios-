import test from "node:test";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRateLimiter } from "./rate-limiter.mjs";
import { buildSystemPrompt, SPECIALIST_PROFILES } from "./specialists.mjs";

test("Davo IA 4.6 incluye etiquetas, favoritos, ramas de chat y preferencias por conversación", async () => {
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  for (const feature of ["saveChatTags", "toggleMessageFavorite", "exportFavoriteMessages", "branchWorkChatFromMessage", "editUserChatMessage", "saveChatPreferences", "toggleChatCompactMode", "chatTagFilter", "chatFavoritesOnly", "chatCompactMode"]) assert.ok(html.includes(feature), `falta la función ${feature}`);
});


test("los diez especialistas tienen perfiles distintos y reciben instrucciones según su proveedor", () => {
  const expected = ["openai", "gemini", "anthropic", "xai", "meta", "qwen", "mistral", "phi", "nova", "glm"];
  assert.deepEqual(Object.keys(SPECIALIST_PROFILES), expected);
  const prompts = expected.map(id => buildSystemPrompt("task", id));
  assert.equal(new Set(prompts).size, expected.length, "cada especialista debe recibir un prompt único");
  expected.forEach(id => {
    const profile = SPECIALIST_PROFILES[id];
    const prompt = buildSystemPrompt("coding", id);
    assert.ok(prompt.includes(profile.name), id + " debe recibir su nombre de perfil");
    assert.ok(prompt.includes(profile.instructions), id + " debe recibir instrucciones propias");
    assert.ok(prompt.includes("MODO PROGRAMACIÓN"), id + " debe conservar el modo solicitado");
  });
  assert.ok(buildSystemPrompt("task", "unknown").includes("MODO TRABAJO"), "un ID desconocido debe conservar un prompt seguro genérico");
});

test("POST /api/chat enruta dos especialistas distintos y entrega su perfil al proveedor", async () => {
  const providerRequests = [];
  const providerServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    providerRequests.push(payload);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "mock reply" } }] }));
  });
  await new Promise(resolve => providerServer.listen(0, "127.0.0.1", resolve));
  const providerPort = providerServer.address().port;
  const backendPort = 26000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(backendPort),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      QWEN_BASE_URL: "http://127.0.0.1:" + providerPort + "/v1",
      QWEN_MODEL: "qwen-test-model",
      QWEN_API_KEY: "test-qwen-key",
      GLM_BASE_URL: "http://127.0.0.1:" + providerPort + "/v1",
      GLM_MODEL: "glm-test-model",
      GLM_API_KEY: "test-glm-key"
    },
    stdio: "ignore"
  });
  try {
    const base = "http://127.0.0.1:" + backendPort;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { const response = await fetch(base + "/health"); if (response.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "el backend de prueba debe iniciar");
    for (const provider of ["qwen", "glm"]) {
      const response = await fetch(base + "/api/chat", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-token-only",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ provider, message: "prueba de enrutamiento", mode: "task" })
      });
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.provider, provider);
      assert.equal(data.reply, "mock reply");
    }
    assert.equal(providerRequests.length, 2);
    assert.equal(providerRequests[0].model, "qwen-test-model");
    assert.match(providerRequests[0].messages[0].content, /Ingeniero técnico/);
    assert.equal(providerRequests[1].model, "glm-test-model");
    assert.match(providerRequests[1].messages[0].content, /Especialista de programación y razonamiento/);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    await new Promise(resolve => providerServer.close(resolve));
  }
});

test("la plantilla no contiene credenciales reales", async () => {
  const fs = await import("node:fs/promises");
  const env = await fs.readFile(new URL("./.env.example", import.meta.url), "utf8");
  assert.match(env, /REEMPLAZA_POR_UN_TOKEN_LARGO_Y_ALEATORIO/);
  assert.doesNotMatch(env, /sk-[A-Za-z0-9]{20,}/);
});

test("el backend protege las rutas de modelos y chat", async () => {
  const port = 19000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DAVO_ACCESS_TOKEN: "test-token-only" },
    stdio: "ignore"
  });
  try {
    const base = "http://127.0.0.1:" + port;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(base + "/health"); if (r.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "el servidor debe iniciar");
    const health = await fetch(base + "/health");
    const healthData = await health.json();
    assert.equal(healthData.status, "ok");
    assert.equal(healthData.version, "4.6");
    const preflight = await fetch(base + "/api/chat", {
      method: "OPTIONS",
      headers: {
        Origin: "https://appassets.androidplatform.net",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type"
      }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://appassets.androidplatform.net");
    assert.match(preflight.headers.get("access-control-allow-headers") || "", /Authorization/i);
    const denied = await fetch(base + "/api/models");
    assert.equal(denied.status, 401);
    const allowed = await fetch(base + "/api/models", { headers: { Authorization: "Bearer test-token-only" } });
    assert.equal(allowed.status, 200);
    const data = await allowed.json();
    assert.equal(data.models.length, 10);
    assert.equal(data.models.find(x => x.id === "nova").status, "disconnected");
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
  }
});

test("Android sirve sus recursos con un origen HTTPS estable para CORS", async () => {
  const fs = await import("node:fs/promises");
  const manifest = await fs.readFile(new URL("../davo-ia-android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  const activity = await fs.readFile(new URL("../davo-ia-android/app/src/main/java/com/dhalot/davoia/MainActivity.java", import.meta.url), "utf8");
  const gradle = await fs.readFile(new URL("../davo-ia-android/app/build.gradle", import.meta.url), "utf8");
  assert.match(manifest, /<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/);
  assert.match(gradle, /androidx\.webkit:webkit:/);
  assert.match(activity, /WebViewAssetLoader/);
  assert.match(activity, /https:\/\/appassets\.androidplatform\.net\/assets\/index\.html/);
  assert.doesNotMatch(activity, /file:\/\/\/android_asset/);
});

test("seleccionar un especialista sincroniza los selectores y evita envíos duplicados", async () => {
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  assert.match(html, /onclick="selectProvider\(\x27\+i\+\x27\)"/);
  assert.match(html, /function selectProvider\(i\).*connectionSelect\.value=provider;.*chatSelect\.value=provider/s);
  assert.match(html, /async function sendWorkChatMessage\(\).*if\(button\.disabled\)return;/s);
});

test("el JavaScript integrado de la app compila sintácticamente", async () => {
  const fs = await import("node:fs/promises");
  const vm = await import("node:vm");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  const open = html.toLowerCase().indexOf("<script>");
  const close = html.toLowerCase().indexOf("</script>", open + 8);
  assert.ok(open >= 0 && close > open, "debe existir el script principal de la app");
  const source = html.slice(open + 8, close);
  try { new vm.Script(source, { filename: "davo-app.js" }); } catch (error) { throw new Error("Error de sintaxis en el JavaScript de la app: " + error.stack); }
  assert.ok(source.includes("function aiAuthHeaders"), "debe incluir autenticación del backend");
  assert.ok(source.includes("replace(/\\/+$/,'')"), "debe normalizar las barras finales de la URL del backend");
  for (const feature of ["saveChatDraft","updateChatComposerCount","searchActiveChatMessages","moveActiveChatSearch","saveChatPromptTemplate","insertChatPromptTemplate","deleteChatPromptTemplate","saveMessageAsProjectNote","exportWorkChatMarkdown","chatSort"]) {
    assert.ok(source.includes(feature), "debe incluir la novedad de Davo IA 3.5: " + feature);
  }
  for (const feature of ["renderWorkChatList", "toggleChatPin", "toggleChatArchive", "duplicateWorkChat", "copyChatMessage", "deleteChatMessage", "exportAllWorkChats", "importWorkChats", "chatFilterState"]) {
    assert.ok(source.includes(feature), "debe conservar la novedad de Davo IA 3.4: " + feature);
  }
  for (const feature of ["createMemoryProject", "editProjectNote", "toggleProjectNotePin", "toggleProjectNoteArchive", "assignChatProject", "chatUseProjectMemory", "chatFilterProject"]) {
    assert.ok(source.includes(feature), "debe conservar la función de Davo IA 3.3: " + feature);
  }
});

test("Amazon Nova utiliza el SDK oficial de Bedrock y no firma solicitudes manualmente", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("./server.mjs", import.meta.url), "utf8");
  const pkg = JSON.parse(await fs.readFile(new URL("./package.json", import.meta.url), "utf8"));
  assert.match(source, /BedrockRuntimeClient, ConverseCommand/);
  assert.match(source, /new BedrockRuntimeClient/);
  assert.match(source, /new ConverseCommand/);
  assert.equal(pkg.dependencies["@aws-sdk/client-bedrock-runtime"], "^3.0.0");
  assert.doesNotMatch(source, /function awsSigningKey|function sha256\(/);
});

test("los cinco modelos prioritarios aparecen configurados cuando existen sus variables", async () => {
  const port = 20000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      QWEN_MODEL: "qwen-test",
      QWEN_API_KEY: "test-qwen-key",
      MISTRAL_MODEL: "mistral-test",
      MISTRAL_API_KEY: "test-mistral-key",
      PHI_BASE_URL: "https://phi.example.test/openai/v1",
      PHI_MODEL: "phi-test",
      PHI_API_KEY: "test-phi-key",
      GLM_MODEL: "glm-test",
      GLM_API_KEY: "test-glm-key",
      AWS_REGION: "us-east-1",
      NOVA_MODEL: "amazon.nova-lite-v1:0",
      AWS_ACCESS_KEY_ID: "TESTACCESSKEY",
      AWS_SECRET_ACCESS_KEY: "test-secret-key"
    },
    stdio: "ignore"
  });
  try {
    const base = "http://127.0.0.1:" + port;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(base + "/health"); if (r.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "el servidor debe iniciar con configuración de prueba");
    const response = await fetch(base + "/api/models", {
      headers: { Authorization: "Bearer test-token-only" }
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    const byId = Object.fromEntries(data.models.map(model => [model.id, model]));
    for (const id of ["qwen", "mistral", "phi", "nova", "glm"]) {
      assert.equal(byId[id]?.status, "configured", id + " debe reconocer sus variables de entorno");
    }
    for (const id of ["openai", "gemini", "anthropic", "xai", "meta"]) {
      assert.equal(byId[id]?.status, "disconnected", id + " no debe aparecer configurado con variables vacías");
    }
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
  }
});

test("GET /api/models muestra el modelo configurado sin revelar credenciales ni endpoints", async () => {
  const port = 24000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      QWEN_MODEL: "qwen-plus-test",
      QWEN_API_KEY: "qwen-secret-test",
      QWEN_BASE_URL: "https://qwen.example.test/v1"
    },
    stdio: "ignore"
  });
  try {
    const base = "http://127.0.0.1:" + port;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const response = await fetch(base + "/health");
        if (response.ok) { ready = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "el backend debe iniciar");

    const response = await fetch(base + "/api/models", {
      headers: { Authorization: "Bearer test-token-only" }
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    const qwen = data.models.find(model => model.id === "qwen");
    assert.equal(qwen.status, "configured");
    assert.equal(qwen.model, "qwen-plus-test");
    for (const model of data.models) {
      for (const privateField of ["key", "apiKey", "base", "endpoint", "accessKey", "secretKey", "sessionToken"]) {
        assert.equal(Object.hasOwn(model, privateField), false, "no debe exponer " + privateField);
      }
    }
    const serialized = JSON.stringify(data);
    assert.equal(serialized.includes("qwen-secret-test"), false);
    assert.equal(serialized.includes("qwen.example.test"), false);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
  }
});

test("el limitador limpia IP caducadas y limita el crecimiento de memoria", () => {
  let currentTime = 1_000;
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 2,
    maxEntries: 3,
    cleanupEvery: 1,
    now: () => currentTime
  });

  assert.equal(limiter("ip-1"), true);
  assert.equal(limiter("ip-1"), true);
  assert.equal(limiter("ip-1"), false, "debe bloquear la tercera solicitud");
  assert.equal(limiter.size(), 1);

  assert.equal(limiter("ip-2"), true);
  assert.equal(limiter.size(), 2);
  currentTime += 60_000;
  assert.equal(limiter("ip-3"), true, "debe limpiar entradas caducadas antes de insertar");
  assert.equal(limiter.size(), 1, "no debe conservar buckets caducados");

  assert.equal(limiter("ip-4"), true);
  assert.equal(limiter("ip-5"), true);
  assert.equal(limiter.size(), 3);
  assert.equal(limiter("ip-6"), false, "debe rechazar nuevas IP cuando alcanza el máximo");
  assert.equal(limiter.size(), 3, "el mapa no debe superar el máximo configurado");
});

test("la versión 4.0 prioriza Qwen y muestra el estado real de cada especialista", async () => {
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  assert.match(html, /select\.value='qwen'/);
  assert.match(html, /provider\.value='qwen'/);
  assert.match(html, /function voiceCards\(\).*providerStateLabel\(aiProviderIds\[i\]\)/);
  assert.doesNotMatch(html, /Proveedor disponible para configurar/);
});


test("Davo IA 4.1 ofrece modos especializados para programación e Historia Estratégica", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("./server.mjs", import.meta.url), "utf8");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  for (const mode of ["coding", "code_review", "history", "research"]) {
    assert.match(source, new RegExp('"' + mode + '"'));
    assert.ok(html.includes('value="' + mode + '"'), "la app debe ofrecer el modo " + mode);
  }
  const specialistSource = await fs.readFile(new URL("./specialists.mjs", import.meta.url), "utf8");
  assert.match(specialistSource, /No declares que una prueba pasó si no fue ejecutada/);
  assert.match(specialistSource, /Distingue hechos históricos verificables de hipótesis/);
  assert.match(source, /El proveedor no pudo completar la solicitud/);
});

test("Davo IA permite verificar proveedores con respuestas reales sin confundir configuración con verificación", async () => {
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  assert.match(html, /onclick="verifyConfiguredProviders\(\)"/);
  assert.match(html, /async function verifyConfiguredProviders\(\)/);
  assert.match(html, /aiProviderStates\[model\.id\]='verified'/);
  assert.match(html, /aiProviderStates\[model\.id\]='failed'/);
  assert.match(html, /VERIFICADA · respuesta real/);
  assert.match(html, /FALLO · no respondió/);
  assert.match(html, /Responde únicamente con el texto DAVO_OK/);
  assert.ok(html.includes("for(let index=0;index<configured.length;index++)"), "debe verificar proveedores de uno en uno");
  assert.ok(html.includes("result.reply.trim()!=='DAVO_OK'"), "debe exigir confirmación exacta");
  assert.ok(html.includes("aiProviderStates[m.id]!=='verified'"), "no debe borrar una verificación válida al consultar el servidor");
  assert.match(html, /onclick="verifyChatProviders\(\)"/);
  assert.match(html, /async function verifyChatProviders\(\)/);
  assert.match(html, /id="chatProviderVerification"/);
  assert.match(html, /Selecciona una IA verificada para conversar/);
  assert.match(html, /Respuesta real recibida de '\+provider/);
  assert.match(html, /return \{passed:\[\],failed:\[\],notConfigured:models\.filter/);
  assert.match(html, /El historial del chat se guarda en este dispositivo/);
  assert.match(html, /Las respuestas de IA requieren Internet, backend y un proveedor configurado/);
});


test("Davo IA 4.3 valida el equipo multi-especialista y rechaza proveedores sin configurar", async () => {
  const port = 21000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DAVO_ACCESS_TOKEN: "test-token-only" },
    stdio: "ignore"
  });
  try {
    const base = "http://127.0.0.1:" + port;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(base + "/health"); if (r.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "el backend debe iniciar");
    const headers = { Authorization: "Bearer test-token-only", "Content-Type": "application/json" };
    const tooSmall = await fetch(base + "/api/team", { method: "POST", headers, body: JSON.stringify({ providers: ["qwen"], message: "prueba" }) });
    assert.equal(tooSmall.status, 400, "debe exigir al menos dos especialistas");
    const unknown = await fetch(base + "/api/team", { method: "POST", headers, body: JSON.stringify({ providers: ["qwen", "unknown"], message: "prueba" }) });
    assert.equal(unknown.status, 400, "debe rechazar especialistas desconocidos");
    const unavailable = await fetch(base + "/api/team", { method: "POST", headers, body: JSON.stringify({ providers: ["qwen", "mistral"], message: "prueba" }) });
    assert.equal(unavailable.status, 409, "no debe simular modelos no configurados");
    const noAuth = await fetch(base + "/api/team", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ providers: ["qwen", "mistral"], message: "prueba" }) });
    assert.equal(noAuth.status, 401, "el endpoint debe exigir autenticación");
    const limited = await fetch(base + "/api/team", { method: "POST", headers, body: JSON.stringify({ providers: ["qwen", "mistral"], message: "prueba" }) });
    assert.equal(limited.status, 429, "debe limitar el número de colaboraciones para controlar el consumo");
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
  }
});

test("Davo IA 4.3 integra colaboración real de dos o tres especialistas en el chat", async () => {
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  const source = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
  assert.match(html, /id="chatTeamEnabled"/);
  assert.match(html, /id="chatTeamProviders"/);
  assert.match(source, /\/api\/team/);
  assert.match(source, /data\.steps\.length!==teamProviders\.length/);
  assert.match(source, /Colaboración completada/);
  assert.ok(source.includes("185000:String(url).includes('/api/agent/run')?240000:55000"));
  assert.match(html, /id="githubAgentPanel"/);
  assert.ok(source.includes("async function runGithubAgentTask()"));
  assert.ok(source.includes("/api/agent/run"));
  assert.match(source, /refreshGithubAgentStatus/);
  assert.match(source, /result\.provider!==model\.id/);
  assert.match(source, /data\.provider!==provider/);
  assert.match(source, /aiProviderStates\[provider\]=/);
});

test("el token de acceso del backend no se persiste en el almacenamiento local de la app", async () => {
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  assert.match(html, /sessionStorage\.getItem\('davo_ai_backend_token'\)/);
  assert.match(html, /sessionStorage\.setItem\('davo_ai_backend_token'/);
  assert.doesNotMatch(html, /localStorage\.(?:getItem|setItem|removeItem)\('davo_ai_backend_token'/);
  assert.match(html, /se pierde al cerrar la sesión de WebView/);
});


test("Davo IA 4.5 protege el estado del agente y no permite ejecutar sin GitHub configurado", async () => {
  const port = 22000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      DAVO_GITHUB_TOKEN: "",
      DAVO_GITHUB_REPOSITORY: "example/repo",
      DAVO_GITHUB_BASE_BRANCH: "historia-estrategica-desde-cero"
    },
    stdio: "ignore"
  });
  try {
    const base = "http://127.0.0.1:" + port;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(base + "/health"); if (r.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true);
    const denied = await fetch(base + "/api/agent/status");
    assert.equal(denied.status, 401);
    const headers = { Authorization: "Bearer test-token-only", "Content-Type": "application/json" };
    const status = await fetch(base + "/api/agent/status", { headers });
    assert.equal(status.status, 200);
    const state = await status.json();
    assert.equal(state.agent.enabled, false);
    assert.ok(state.agent.missing.includes("DAVO_GITHUB_TOKEN"));
    const run = await fetch(base + "/api/agent/run", {
      method: "POST", headers, body: JSON.stringify({ provider: "qwen", task: "Mejora la economía" })
    });
    assert.equal(run.status, 503);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
  }
});


test("las solicitudes JSON inválidas, no-objeto y demasiado grandes devuelven errores HTTP correctos", async () => {
  const port = 23000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DAVO_ACCESS_TOKEN: "test-token-only" },
    stdio: "ignore"
  });

  try {
    const base = "http://127.0.0.1:" + port;
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const response = await fetch(base + "/health");
        if (response.ok) { ready = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "el backend debe iniciar");

    const headers = {
      Authorization: "Bearer test-token-only",
      "Content-Type": "application/json"
    };
    const invalidJson = await fetch(base + "/api/chat", {
      method: "POST", headers, body: "{json roto"
    });
    assert.equal(invalidJson.status, 400);
    assert.match((await invalidJson.json()).error, /JSON inválido/);

    const arrayBody = await fetch(base + "/api/chat", {
      method: "POST", headers, body: "[]"
    });
    assert.equal(arrayBody.status, 400);
    assert.match((await arrayBody.json()).error, /objeto JSON/);

    // 11 000 characters fit the old string-length check but exceed 32 KB in UTF-8.
    const unicodeBody = JSON.stringify({
      provider: "qwen",
      message: "prueba",
      extra: "€".repeat(11_000)
    });
    assert.ok(Buffer.byteLength(unicodeBody, "utf8") > 32_000);
    const oversized = await fetch(base + "/api/chat", {
      method: "POST", headers, body: unicodeBody
    });
    assert.equal(oversized.status, 413);
    assert.match((await oversized.json()).error, /32 000 bytes/);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
  }
});


test("los lectores de almacenamiento local descartan registros dañados sin romper la interfaz", async () => {
  const fs = await import("node:fs/promises");
  const vm = await import("node:vm");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  const names = [
    "getTasks", "escapeHtml", "getProjectNotes", "getMemoryProjects",
    "getCommunityGames", "getCommunityProfile", "getGameFeedback",
    "getWorkChats", "getChatPromptTemplates"
  ];
  const newline = String.fromCharCode(10);
  const functions = names.map(name => {
    let start = html.indexOf("async function " + name + "(");
    if (start < 0) start = html.indexOf("function " + name + "(");
    assert.ok(start >= 0, "debe existir " + name);
    const end = html.indexOf(newline + "function ", start + 1);
    return html.slice(start, end < 0 ? html.indexOf("</script>", start) : end);
  });
  const sandbox = {
    localStorage: {
      getItem: key => values.has(key) ? values.get(key) : null
    }
  };
  const values = new Map([
    ["davo32_tasks", JSON.stringify([{ text: "Tarea válida", done: true }, null, { text: 9 }, []])],
    ["davo_project_notes", JSON.stringify([null, { title: 4, body: "inválida" }, { id: {}, title: "Nota", body: "Contenido", project: 8, tags: ["válida", 4] }])],
    ["davo_memory_projects", JSON.stringify(["Historia", 4, null, "Historia", " General ", ""])],
    ["davo_community_games", JSON.stringify([null, { title: 5, code: "x" }, { id: 7, title: "Juego", code: "<h1>hola</h1>" }])],
    ["davo_community_profile", JSON.stringify(["perfil inválido"])],
    ["davo_community_feedback", JSON.stringify({ game: { ratings: [null, { alias: "A", value: 5 }], comments: [{ alias: "B", message: "ok" }, { alias: 4, message: null }], reports: "mal" }, broken: null })],
    ["davo_work_chats", JSON.stringify([null, { id: 1, title: "Chat", messages: [{ role: "user", content: "hola" }, { role: "system", content: "no" }, { role: "assistant", content: 5 }], tags: ["código", 9] }])],
    ["davo_chat_prompt_templates", JSON.stringify([{ title: "Plantilla", body: "Texto" }, null, { title: 7, body: "inválida" }])]
  ]);
  for (const [index, code] of functions.entries()) {
    try { new vm.Script(code, { filename: names[index] }); }
    catch (error) { throw new Error("Error de sintaxis en " + names[index] + ": " + error.message); }
  }
  vm.runInNewContext(functions.join(newline), sandbox);
  const plain = value => JSON.parse(JSON.stringify(value));

  assert.deepEqual(plain(sandbox.getTasks()), [{ text: "Tarea válida", done: true }]);
  assert.equal(sandbox.escapeHtml("<script>"), "&lt;script&gt;");
  assert.equal(plain(sandbox.getProjectNotes()).length, 1);
  assert.equal(plain(sandbox.getProjectNotes())[0].project, "General");
  assert.deepEqual(plain(sandbox.getProjectNotes())[0].tags, ["válida"]);
  assert.deepEqual(plain(sandbox.getMemoryProjects()), ["Historia", "General"]);
  assert.equal(plain(sandbox.getCommunityGames()).length, 1);
  assert.deepEqual(plain(sandbox.getCommunityProfile()), { alias: "Jugador" });
  assert.equal(plain(sandbox.getGameFeedback()).game.ratings.length, 1);
  assert.equal(plain(sandbox.getGameFeedback()).game.comments.length, 1);
  assert.equal(plain(sandbox.getWorkChats()).length, 1);
  assert.equal(plain(sandbox.getWorkChats())[0].messages.length, 1);
  assert.deepEqual(plain(sandbox.getWorkChats())[0].tags, ["código"]);
  assert.deepEqual(plain(sandbox.getChatPromptTemplates()), [{ title: "Plantilla", body: "Texto" }]);
});


test("la app espera la persistencia real de IndexedDB y maneja errores de cuota", async () => {
  const fs = await import("node:fs/promises");
  const vm = await import("node:vm");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  const names = ["trySaveJson", "saveMemoryProjects", "updateProjectNote", "saveChatPromptTemplate", "deleteChatPromptTemplate"];
  const newline = String.fromCharCode(10);
  const functions = names.map(name => {
    let start = html.indexOf("async function " + name + "(");
    if (start < 0) start = html.indexOf("function " + name + "(");
    assert.ok(start >= 0, "debe existir " + name);
    const end = html.indexOf(newline + "function ", start + 1);
    return html.slice(start, end < 0 ? html.indexOf("</script>", start) : end);
  });
  const alerts = [];
  const promptValues = ["Nueva", "Plantilla"];
  const templateStore = [{ title: "Existente", body: "Contenido" }];
  const notes = [{ id: 1, title: "Nota", body: "Original" }];
  let renderCalls = 0;
  const sandbox = {
    davoVaultDb: {},
    davoVaultInitPromise: null,
    davoVaultPut: async () => { throw new Error("QuotaExceededError"); },
    davoVaultCache: new Map(),
    davoNativeStorage: { set: { call: () => { throw new Error("QuotaExceededError"); } } },
    window: { localStorage: {} },
    updateVaultStatus: async () => {},
    alert: message => alerts.push(message),
    prompt: () => promptValues.shift(),
    confirm: () => true,
    document: { getElementById: () => ({ value: "0" }) },
    getProjectNotes: () => notes.map(note => ({ ...note })),
    getChatPromptTemplates: () => templateStore.map(item => ({ ...item })),
    renderProjectNotes: () => { renderCalls++; },
    renderChatPromptTemplates: () => { renderCalls++; }
  };

  for (const [index, code] of functions.entries()) {
    try { new vm.Script(code, { filename: names[index] }); }
    catch (error) { throw new Error("Error de sintaxis en " + names[index] + ": " + error.message); }
  }
  vm.runInNewContext(functions.join(newline), sandbox);

  assert.equal(await sandbox.trySaveJson("davo_test", { value: 1 }), false);
  sandbox.davoVaultDb = null;
  assert.equal(await sandbox.trySaveJson("davo_test", { value: 1 }), false, "el respaldo nativo también debe informar falta de espacio");
  sandbox.davoVaultDb = {};
  assert.equal(await sandbox.saveMemoryProjects(["General", "Historia"]), false);
  assert.equal(await sandbox.updateProjectNote(1, note => { note.body = "Modificado"; }), false);
  await sandbox.saveChatPromptTemplate();
  await sandbox.deleteChatPromptTemplate();

  assert.equal(alerts.length, 4, "cada fallo de persistencia debe mostrarse al usuario");
  assert.equal(renderCalls, 0, "no se debe actualizar la interfaz como si los datos se hubieran guardado");
  assert.equal(sandbox.davoVaultCache.size, 0, "un guardado fallido no debe anunciarse como dato persistido en memoria");
});


test("la restauración de copias espera el guardado completo y revierte fallos del almacenamiento local", async () => {
  const fs = await import("node:fs/promises");
  const vm = await import("node:vm");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  const newline = String.fromCharCode(10);
  const putStart = html.indexOf("function davoVaultPutBatch(");
  const putEnd = html.indexOf(newline + "function ", putStart + 1);
  const importStart = html.indexOf("async function importDavoBackup(");
  const importEnd = html.indexOf(newline + newline + "const specialists", importStart);
  assert.ok(putStart >= 0 && putEnd > putStart && importStart >= 0 && importEnd > importStart);
  const sources = [
    html.slice(putStart, putEnd),
    html.slice(importStart, importEnd)
  ];
  for (const source of sources) new vm.Script(source);

  const backup = entries => ({
    size: 100,
    text: async () => JSON.stringify({ format: "davo-vault-v1", entries })
  });
  const makeEvent = entries => ({ target: { files: [backup(entries)], value: "selected.json" } });

  // Successful IndexedDB transaction: import is only reflected in cache after commit.
  const records = [];
  let transaction;
  const successfulStore = {
    put: record => records.push(record)
  };
  const cache = new Map();
  const nativeStore = new Map();
  const successAlerts = [];
  const successSandbox = {
    DAVO_VAULT_STORE: "vault",
    davoVaultDb: { transaction: () => {
      transaction = {
        objectStore: () => successfulStore,
        oncomplete: null,
        onerror: null,
        onabort: null
      };
      setTimeout(() => transaction.oncomplete?.(), 0);
      return transaction;
    } },
    davoVaultInitPromise: null,
    davoVaultCache: cache,
    davoNativeStorage: {
      set: { call: (_storage, key, value) => nativeStore.set(key, value) }
    },
    window: { localStorage: {} },
    alert: message => successAlerts.push(message),
    updateVaultStatus: async () => {},
    setTimeout
  };
  vm.runInNewContext(sources.join(newline), successSandbox);
  const successEvent = makeEvent([
    { key: "davo_notes", value: "[]" },
    { key: "davo_ai_backend_token", value: "excluded" },
    { key: "other_key", value: "excluded" }
  ]);
  await successSandbox.importDavoBackup(successEvent);
  assert.equal(records.length, 1);
  assert.equal(cache.get("davo_notes"), "[]");
  assert.equal(nativeStore.get("davo_notes"), "[]");
  assert.equal(successEvent.target.value, "");
  assert.match(successAlerts[0], /Se restauraron 1 elementos/);

  // Failed IndexedDB batch: no cache or native-storage writes may leak through.
  const failedCache = new Map();
  let nativeWrites = 0;
  const failSandbox = {
    DAVO_VAULT_STORE: "vault",
    davoVaultDb: { transaction: () => ({
      objectStore: () => ({ put: () => { throw new Error("QuotaExceededError"); } })
    }) },
    davoVaultInitPromise: null,
    davoVaultCache: failedCache,
    davoNativeStorage: {
      set: { call: () => { nativeWrites++; } }
    },
    window: { localStorage: {} },
    alert: message => successAlerts.push(message),
    updateVaultStatus: async () => {},
    setTimeout
  };
  vm.runInNewContext(sources.join(newline), failSandbox);
  await failSandbox.importDavoBackup(makeEvent([
    { key: "davo_one", value: "1" },
    { key: "davo_two", value: "2" }
  ]));
  assert.equal(failedCache.size, 0);
  assert.equal(nativeWrites, 0, "no se debe reflejar una copia cuyo lote no se guardó");
  assert.match(successAlerts.at(-1), /No se pudo restaurar/);

  // Without IndexedDB, a failed native write rolls earlier writes back.
  const localValues = new Map([["davo_one", "anterior"]]);
  const fallbackCache = new Map([["davo_one", "anterior"]]);
  let nativeSetCount = 0;
  const fallbackSandbox = {
    DAVO_VAULT_STORE: "vault",
    davoVaultDb: null,
    davoVaultInitPromise: null,
    davoVaultCache: fallbackCache,
    davoNativeStorage: {
      get: { call: (_storage, key) => localValues.has(key) ? localValues.get(key) : null },
      set: { call: (_storage, key, value) => {
        nativeSetCount++;
        if (key === "davo_two") throw new Error("QuotaExceededError");
        localValues.set(key, value);
      } },
      remove: { call: (_storage, key) => localValues.delete(key) }
    },
    window: { localStorage: {} },
    alert: message => successAlerts.push(message),
    updateVaultStatus: async () => {},
    setTimeout
  };
  vm.runInNewContext(sources.join(newline), fallbackSandbox);
  await fallbackSandbox.importDavoBackup(makeEvent([
    { key: "davo_one", value: "nuevo" },
    { key: "davo_two", value: "nuevo" }
  ]));
  assert.equal(localValues.get("davo_one"), "anterior");
  assert.equal(fallbackCache.get("davo_one"), "anterior");
  assert.equal(localValues.has("davo_two"), false);
  assert.match(successAlerts.at(-1), /Se intentó revertir/);
});


test("el arranque de IndexedDB no pisa escrituras, borrados ni vaciados ocurridos durante la carga inicial", async () => {
  const fs = await import("node:fs/promises");
  const vm = await import("node:vm");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  const start = html.indexOf("const DAVO_VAULT_DB=");
  const end = html.indexOf("function formatVaultBytes(", start);
  assert.ok(start >= 0 && end > start);
  const source = html.slice(start, end);
  new vm.Script(source);

  class FakeStorage {
    constructor(initial = {}) { this.data = new Map(Object.entries(initial)); }
    getItem(key) { return this.data.has(String(key)) ? this.data.get(String(key)) : null; }
    setItem(key, value) { this.data.set(String(key), String(value)); }
    removeItem(key) { this.data.delete(String(key)); }
    clear() { this.data.clear(); }
    key(index) { return [...this.data.keys()][index] ?? null; }
    get length() { return this.data.size; }
  }

  function createEnvironment(initialRecords, initialLocal = {}) {
    const records = new Map(initialRecords.map(item => [item.key, { ...item }]));
    const localStorage = new FakeStorage(initialLocal);
    const database = {
      objectStoreNames: { contains: () => true },
      close() {},
      transaction() {
        const operations = [];
        let scheduled = false;
        const tx = {
          oncomplete: null, onerror: null, onabort: null, error: null,
          objectStore() {
            return {
              put(record) {
                operations.push(() => records.set(record.key, { ...record }));
                if (!scheduled) {
                  scheduled = true;
                  setTimeout(() => { operations.forEach(apply => apply()); tx.oncomplete?.(); }, 0);
                }
              },
              delete(key) {
                operations.push(() => records.delete(key));
                if (!scheduled) {
                  scheduled = true;
                  setTimeout(() => { operations.forEach(apply => apply()); tx.oncomplete?.(); }, 0);
                }
              },
              clear() {
                operations.push(() => records.clear());
                if (!scheduled) {
                  scheduled = true;
                  setTimeout(() => { operations.forEach(apply => apply()); tx.oncomplete?.(); }, 0);
                }
              },
              getAll() {
                const request = {};
                setTimeout(() => {
                  request.result = [...records.values()].map(item => ({ ...item }));
                  request.onsuccess?.();
                }, 20);
                return request;
              }
            };
          }
        };
        return tx;
      }
    };
    const indexedDB = {
      open() {
        const request = {};
        setTimeout(() => { request.result = database; request.onsuccess?.(); }, 10);
        return request;
      }
    };
    const sandbox = {
      Storage: FakeStorage,
      window: { localStorage, indexedDB },
      indexedDB,
      document: { getElementById: () => null },
      navigator: {},
      updateVaultStatus: async () => {},
      setTimeout
    };
    vm.runInNewContext(source, sandbox);
    return { sandbox, localStorage, records };
  }

  const first = createEnvironment(
    [
      { key: "davo_settings", value: "antiguo", updatedAt: 1 },
      { key: "davo_to_delete", value: "borrar", updatedAt: 1 },
      { key: "davo_keep", value: "conservar", updatedAt: 1 }
    ],
    { davo_legacy: "migrar" }
  );
  const firstInit = first.sandbox.initDavoVault();
  first.localStorage.setItem("davo_settings", "nuevo");
  first.localStorage.removeItem("davo_to_delete");
  await firstInit;

  assert.equal(first.localStorage.getItem("davo_settings"), "nuevo");
  assert.equal(first.records.get("davo_settings").value, "nuevo");
  assert.equal(first.records.has("davo_to_delete"), false);
  assert.equal(first.records.get("davo_keep").value, "conservar");
  assert.equal(first.records.get("davo_legacy").value, "migrar");

  const second = createEnvironment(
    [
      { key: "davo_old_one", value: "uno", updatedAt: 1 },
      { key: "davo_old_two", value: "dos", updatedAt: 1 }
    ],
    { davo_old_one: "uno-local", davo_old_two: "dos-local" }
  );
  const secondInit = second.sandbox.initDavoVault();
  second.localStorage.clear();
  second.localStorage.setItem("davo_after_clear", "conservar");
  await secondInit;

  assert.equal(second.records.size, 1);
  assert.equal(second.records.get("davo_after_clear").value, "conservar");
  assert.equal(second.localStorage.getItem("davo_after_clear"), "conservar");
});
