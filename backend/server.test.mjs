import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRateLimiter } from "./rate-limiter.mjs";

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
    assert.equal(healthData.version, "4.5");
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
    assert.equal(data.models.length, 11);
    assert.equal(data.models.find(x => x.id === "cloudflare").status, "disconnected");
    assert.deepEqual(data.models.find(x => x.id === "cloudflare").missing, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_AI_TOKEN"]);
    assert.equal(data.models.find(x => x.id === "nova").status, "disconnected");
    assert.ok(data.models.find(x => x.id === "qwen").missing.includes("QWEN_MODEL"));
    assert.ok(data.models.find(x => x.id === "qwen").missing.includes("QWEN_API_KEY"));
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
      CLOUDFLARE_ACCOUNT_ID: "",
      CLOUDFLARE_AI_TOKEN: "",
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
  assert.match(source, /No declares que una prueba pasó si no fue ejecutada/);
  assert.match(source, /Distingue hechos históricos verificables de hipótesis/);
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
});


test("Davo IA 4.3 valida el equipo multi-especialista y registra los no configurados", async () => {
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
    assert.equal(unavailable.status, 502, "si ninguno está configurado debe informar que no hay especialistas disponibles");
    const unavailableData = await unavailable.json();
    assert.equal(unavailableData.steps.length, 2);
    assert.ok(unavailableData.steps.every(step => step.status === "failed"));
    assert.ok(unavailableData.steps.every(step => /no configurado/i.test(step.error)));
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
  assert.match(source, /185000:55000/);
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


test("los agentes muestran el error real del proveedor sin filtrar credenciales", async () => {
  const upstream = createServer((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Invalid API key: sk-test-secret-1234567890" } }));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const port = 22000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      QWEN_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/v1",
      QWEN_MODEL: "qwen-test",
      QWEN_API_KEY: "test-qwen-secret",
      MISTRAL_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/v1",
      MISTRAL_MODEL: "mistral-test",
      MISTRAL_API_KEY: "test-mistral-secret"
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
    assert.equal(ready, true, "el backend debe iniciar para la prueba de agentes");
    const response = await fetch(base + "/api/team", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token-only",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        providers: ["qwen", "mistral"],
        message: "Prueba de diagnóstico",
        mode: "coding"
      })
    });
    assert.equal(response.status, 502);
    const data = await response.json();
    assert.equal(data.failures.length, 2);
    assert.equal(data.failures[0].provider, "qwen");
    assert.match(data.failures[0].error, /Invalid API key/);
    assert.match(data.failures[0].error, /credencial oculta/);
    assert.doesNotMatch(JSON.stringify(data), /sk-test-secret-1234567890|test-qwen-secret/);
    assert.deepEqual(data.steps.map(step => step.status), ["failed", "failed"]);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    await new Promise(resolve => upstream.close(resolve));
  }
});


test("Cloudflare Workers AI se configura con cuenta y token y usa Gemma 4 por defecto", async () => {
  const port = 23000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      CLOUDFLARE_ACCOUNT_ID: "test-account-id",
      CLOUDFLARE_AI_TOKEN: "test-cloudflare-token",
      CLOUDFLARE_AI_MODEL: ""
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
    assert.equal(ready, true, "el backend debe iniciar para probar Cloudflare");
    const response = await fetch(base + "/api/models", {
      headers: { Authorization: "Bearer test-token-only" }
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    const cloudflare = data.models.find(model => model.id === "cloudflare");
    assert.equal(cloudflare.status, "configured");
    assert.equal(cloudflare.name, "Cloudflare Workers AI · Gemma 4");
    assert.equal(cloudflare.missing, undefined);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
  }
});


test("Cloudflare Gemma 4 realiza una llamada HTTP real compatible y devuelve la respuesta", async () => {
  let received = null;
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    received = { method: req.method, url: req.url, authorization: req.headers.authorization, body: JSON.parse(raw) };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "DAVO_CLOUDFLARE_OK" }, finish_reason: "stop" }]
    }));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const port = 24000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      CLOUDFLARE_ACCOUNT_ID: "test-account-id",
      CLOUDFLARE_AI_TOKEN: "test-cloudflare-secret",
      CLOUDFLARE_AI_MODEL: "",
      CLOUDFLARE_AI_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/ai/v1"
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
    assert.equal(ready, true, "el backend debe iniciar");
    const response = await fetch(base + "/api/chat", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token-only",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        provider: "cloudflare",
        message: "Responde exactamente DAVO_CLOUDFLARE_OK",
        mode: "coding"
      })
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.provider, "cloudflare");
    assert.equal(data.reply, "DAVO_CLOUDFLARE_OK");
    assert.equal(received.method, "POST");
    assert.equal(received.url, "/ai/v1/chat/completions");
    assert.equal(received.authorization, "Bearer test-cloudflare-secret");
    assert.equal(received.body.model, "@cf/google/gemma-4-26b-a4b-it");
    assert.ok(received.body.messages.some(m => m.role === "user" && m.content.includes("DAVO_CLOUDFLARE_OK")));
    assert.ok(received.body.messages.some(m => m.role === "system" && m.content.includes("MODO PROGRAMACIÓN")));
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    await new Promise(resolve => upstream.close(resolve));
  }
});

test("Cloudflare no expone el token cuando el proveedor rechaza la autenticación", async () => {
  const upstream = createServer((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Unauthorized: Bearer test-cloudflare-secret" } }));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const port = 25000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DAVO_ACCESS_TOKEN: "test-token-only",
      CLOUDFLARE_ACCOUNT_ID: "test-account-id",
      CLOUDFLARE_AI_TOKEN: "test-cloudflare-secret",
      CLOUDFLARE_AI_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/ai/v1"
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
    const response = await fetch(base + "/api/chat", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token-only",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ provider: "cloudflare", message: "Prueba", mode: "coding" })
    });
    assert.equal(response.status, 502);
    const data = await response.json();
    assert.match(data.error, /Unauthorized/);
    assert.match(data.error, /credencial oculta/);
    assert.doesNotMatch(JSON.stringify(data), /test-cloudflare-secret/);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    await new Promise(resolve => upstream.close(resolve));
  }
});


test("Davo IA 4.5 conserva los fallos individuales y marca los resultados parciales", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(source, /function teamRoleName\(index, total\)/);
  assert.match(source, /role: teamRoleName\(index, requested\.length\)/);
  assert.match(source, /durationMs/);
  assert.match(source, /Tu rol en el equipo/);
  assert.ok(source.includes("runProvider(p, prompt, history, mode)"));
  assert.match(source, /failures\.push\(failure\)/);
  assert.match(source, /partial: failures\.length > 0/);
  assert.match(source, /Ningún especialista pudo completar la tarea/);
});


test("Davo IA mantiene la colaboración cuando un especialista falla y otro puede resolver", async () => {
  const upstream = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => raw += chunk);
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      if (body.model === "qwen-test") {
        res.writeHead(503, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Proveedor temporalmente no disponible" } }));
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "MISTRAL_RESULTADO_VALIDO" } }] }));
    });
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const port = 23000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DAVO_ACCESS_TOKEN: "test-token-only",
      QWEN_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/v1", QWEN_MODEL: "qwen-test", QWEN_API_KEY: "test-qwen-key",
      MISTRAL_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/v1", MISTRAL_MODEL: "mistral-test", MISTRAL_API_KEY: "test-mistral-key" },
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
    const response = await fetch(base + "/api/team", { method: "POST",
      headers: { Authorization: "Bearer test-token-only", "Content-Type": "application/json" },
      body: JSON.stringify({ providers: ["qwen", "mistral"], message: "Prueba de continuidad", mode: "task" }) });
    assert.equal(response.status, 502, "un solo especialista no debe presentarse como equipo");
    const data = await response.json();
    assert.equal(data.partial, true);
    assert.equal(data.requiredSpecialists, 2);
    assert.equal(data.completedSpecialists, 1);
    assert.equal(data.steps.length, 2);
    assert.equal(data.steps[0].status, "failed");
    assert.equal(data.steps[1].status, "completed");
    assert.match(data.error, /al menos dos especialistas/i);
    assert.equal(data.failures[0].provider, "qwen");
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    upstream.close();
  }
});


test("el chat no transmite mensajes marcados como solo locales a proveedores remotos", async () => {
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(new URL("../davo-ia-android/app/src/main/assets/index.html", import.meta.url), "utf8");
  const source = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
  assert.ok(source.includes("&&!m.localOnly"), "el historial remoto debe excluir mensajes locales");
  assert.match(html, /onclick="saveLocalWorkChatMessage\(\)"/);
  assert.match(html, /Guardar sin enviar/);
  assert.ok(source.includes("...(m.localOnly===true?{localOnly:true}:{})"), "la importación debe conservar la marca localOnly");
});


test("el equipo omite especialistas no configurados y continúa con los disponibles", async () => {
  const upstream = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => raw += chunk);
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "MISTRAL_DISPONIBLE_OK" } }] }));
    });
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const port = 26000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DAVO_ACCESS_TOKEN: "test-token-only",
      MISTRAL_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/v1", MISTRAL_MODEL: "mistral-test", MISTRAL_API_KEY: "test-mistral-key",
      QWEN_BASE_URL: "", QWEN_MODEL: "", QWEN_API_KEY: "" },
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
    const response = await fetch(base + "/api/team", {
      method: "POST",
      headers: { Authorization: "Bearer test-token-only", "Content-Type": "application/json" },
      body: JSON.stringify({ providers: ["qwen", "mistral"], message: "Continúa con el especialista disponible", mode: "task" })
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.partial, true);
    assert.equal(data.steps[0].provider, "qwen");
    assert.equal(data.steps[0].status, "failed");
    assert.match(data.steps[0].error, /no configurado/i);
    assert.equal(data.steps[1].provider, "mistral");
    assert.equal(data.steps[1].status, "completed");
    assert.equal(data.reply, "MISTRAL_DISPONIBLE_OK");
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    await new Promise(resolve => upstream.close(resolve));
  }
});


test("Davo IA solo marca el equipo como completado cuando responden dos especialistas reales", async () => {
  const upstream = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => raw += chunk);
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "RESPUESTA_" + body.model.toUpperCase() } }] }));
    });
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const port = 27000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DAVO_ACCESS_TOKEN: "test-token-only",
      QWEN_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/v1", QWEN_MODEL: "qwen-test", QWEN_API_KEY: "test-qwen-key",
      MISTRAL_BASE_URL: "http://127.0.0.1:" + upstreamPort + "/v1", MISTRAL_MODEL: "mistral-test", MISTRAL_API_KEY: "test-mistral-key" },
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
    const response = await fetch(base + "/api/team", { method: "POST",
      headers: { Authorization: "Bearer test-token-only", "Content-Type": "application/json" },
      body: JSON.stringify({ providers: ["qwen", "mistral"], message: "Prueba equipo", mode: "task" }) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.teamStatus, "completed");
    assert.equal(data.completedSpecialists, 2);
    assert.equal(data.steps.filter(step => step.status === "completed").length, 2);
    assert.equal(data.partial, false);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => {});
    await new Promise(resolve => upstream.close(resolve));
  }
});
