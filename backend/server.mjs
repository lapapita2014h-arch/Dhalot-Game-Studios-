import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { createRateLimiter } from "./rate-limiter.mjs";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const ACCESS_TOKEN = process.env.DAVO_ACCESS_TOKEN || "";
const MAX_BODY = 64_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const REQUEST_TIMEOUT_MS = Math.min(60_000, Math.max(10_000, Number(process.env.PROVIDER_TIMEOUT_MS || 45_000)));
const allowedRate = createRateLimiter({ windowMs: WINDOW_MS, maxRequests: MAX_REQUESTS });
const teamRate = createRateLimiter({ windowMs: WINDOW_MS, maxRequests: 3, maxEntries: 5000 });

const providers = {
  openai: { label: "ChatGPT · OpenAI", kind: "openai", base: process.env.OPENAI_BASE_URL, model: process.env.OPENAI_MODEL, key: process.env.OPENAI_API_KEY },
  gemini: { label: "Gemini", kind: "gemini", model: process.env.GEMINI_MODEL, key: process.env.GEMINI_API_KEY },
  anthropic: { label: "Claude · Anthropic", kind: "anthropic", model: process.env.ANTHROPIC_MODEL, key: process.env.ANTHROPIC_API_KEY },
  xai: { label: "Grok · xAI", kind: "openai", base: process.env.XAI_BASE_URL, model: process.env.XAI_MODEL, key: process.env.XAI_API_KEY },
  meta: { label: "Meta · Llama", kind: "openai", base: process.env.META_BASE_URL, model: process.env.META_MODEL, key: process.env.META_API_KEY },
  qwen: { label: "Qwen", kind: "openai", base: process.env.QWEN_BASE_URL || "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", model: process.env.QWEN_MODEL, key: process.env.QWEN_API_KEY },
  mistral: { label: "Mistral", kind: "openai", base: process.env.MISTRAL_BASE_URL || "https://api.mistral.ai/openai/v1", model: process.env.MISTRAL_MODEL, key: process.env.MISTRAL_API_KEY },
  phi: { label: "Microsoft Phi", kind: "openai", base: process.env.PHI_BASE_URL, model: process.env.PHI_MODEL, key: process.env.PHI_API_KEY, authHeader: process.env.PHI_AUTH_HEADER || "api-key" },
  nova: { label: "Amazon Nova", kind: "bedrock", region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "", model: process.env.NOVA_MODEL, accessKey: process.env.AWS_ACCESS_KEY_ID, secretKey: process.env.AWS_SECRET_ACCESS_KEY, sessionToken: process.env.AWS_SESSION_TOKEN },
  glm: { label: "GLM", kind: "openai", base: process.env.GLM_BASE_URL || "https://open.bigmodel.cn/api/paas/v4", model: process.env.GLM_MODEL, key: process.env.GLM_API_KEY },
  cloudflare: {
    label: "Cloudflare Workers AI · Gemma 4",
    kind: "openai",
    base: process.env.CLOUDFLARE_AI_BASE_URL || (process.env.CLOUDFLARE_ACCOUNT_ID
      ? "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(process.env.CLOUDFLARE_ACCOUNT_ID) + "/ai/v1"
      : ""),
    model: process.env.CLOUDFLARE_AI_MODEL || "@cf/google/gemma-4-26b-a4b-it",
    key: process.env.CLOUDFLARE_AI_TOKEN
  }
};

function send(res, status, data, extra = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra });
  res.end(JSON.stringify(data));
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
function configured(p) {
  if (p.kind === "bedrock") return Boolean(p.region && p.model && p.accessKey && p.secretKey);
  return p.kind !== "disabled" && Boolean(p.key && p.model && (p.kind !== "openai" || p.base));
}
function missingConfiguration(id, p) {
  if (id === "cloudflare") {
    return [
      !process.env.CLOUDFLARE_ACCOUNT_ID ? "CLOUDFLARE_ACCOUNT_ID" : null,
      !process.env.CLOUDFLARE_AI_TOKEN ? "CLOUDFLARE_AI_TOKEN" : null
    ].filter(Boolean);
  }
  if (p.kind === "bedrock") {
    return [
      !p.region ? "AWS_REGION o AWS_DEFAULT_REGION" : null,
      !p.model ? "NOVA_MODEL" : null,
      !p.accessKey ? "AWS_ACCESS_KEY_ID" : null,
      !p.secretKey ? "AWS_SECRET_ACCESS_KEY" : null
    ].filter(Boolean);
  }
  return [
    ...(p.kind === "openai" && !p.base ? [id.toUpperCase() + "_BASE_URL"] : []),
    ...(!p.model ? [id.toUpperCase() + "_MODEL"] : []),
    ...(!p.key ? [id.toUpperCase() + "_API_KEY"] : [])
  ];
}
function safeProviderError(error) {
  const message = error && error.message ? String(error.message) : "Error desconocido del proveedor.";
  return message
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [credencial oculta]")
    .replace(/\b(?:sk|key|token)-[A-Za-z0-9_-]{12,}\b/gi, "[credencial oculta]")
    .replace(/\s+/g, " ")
    .slice(0, 240);
}
async function bedrockChat(p, message, history, mode) {
  const settings = modeSettings(mode);
  const client = new BedrockRuntimeClient({
    region: p.region,
    credentials: {
      accessKeyId: p.accessKey,
      secretAccessKey: p.secretKey,
      ...(p.sessionToken ? { sessionToken: p.sessionToken } : {})
    },
    maxAttempts: 2
  });
  try {
    const command = new ConverseCommand({
      modelId: p.model,
      system: [{ text: systemPrompt(mode) }],
      messages: [...history, { role: "user", content: message }].map(item => ({
        role: item.role === "assistant" ? "assistant" : "user",
        content: [{ text: item.content }]
      })),
      inferenceConfig: { maxTokens: settings.maxTokens, temperature: settings.temperature }
    });
    const response = await client.send(command, {
      abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const reply = response.output?.message?.content?.map(item => item.text || "").join("");
    if (typeof reply !== "string" || !reply.trim()) throw new Error("Amazon Bedrock devolvió una respuesta vacía.");
    return reply;
  } finally {
    client.destroy();
  }
}
function cors(req, res) {
  const origin = req.headers.origin;
  const allowed = new Set(["https://appassets.androidplatform.net", ...(process.env.CORS_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean)]);
  if (origin && allowed.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}
function requestAllowed(req) {
  return allowedRate(req.socket.remoteAddress || "unknown");
}
class RequestTooLargeError extends Error {}
async function bodyJson(req) {
  let raw = ""; for await (const chunk of req) { raw += chunk; if (raw.length > MAX_BODY) throw new RequestTooLargeError("Solicitud demasiado grande."); }
  try { return JSON.parse(raw || "{}"); } catch { throw new Error("JSON inválido."); }
}
function modeSettings(mode) {
  if (mode === "fast") return { maxTokens: 900, temperature: 0.2 };
  if (mode === "coding" || mode === "code_review") return { maxTokens: 3000, temperature: 0.1 };
  if (mode === "history" || mode === "research") return { maxTokens: 2600, temperature: 0.2 };
  if (mode === "quality") return { maxTokens: 2600, temperature: 0.2 };
  return { maxTokens: 1800, temperature: 0.2 };
}
function systemPrompt(mode) {
  const common = "Eres un especialista de Davo IA. Responde en español claro salvo que el usuario pida otro idioma. Prioriza exactitud, utilidad y claridad. Usa el contexto previo sin repetir preguntas ya contestadas. No inventes datos, fuentes, resultados ni acciones realizadas. Si falta un dato esencial, dilo y pregunta solo lo imprescindible. Distingue hechos, estimaciones y recomendaciones.";
  if (mode === "fast") return common + " MODO RÁPIDO: ve directo al resultado, elimina relleno y usa pasos breves cuando ayuden. Mantén precisión aunque la respuesta sea corta.";
  if (mode === "coding") return common + " MODO PROGRAMACIÓN: actúa como ingeniero de software. Antes de proponer código identifica lenguaje, entorno, entradas, salidas y restricciones. Entrega código completo y ejecutable cuando sea posible, explica dónde colocarlo, dependencias y cómo ejecutarlo. Considera errores, seguridad, rendimiento y compatibilidad. No inventes que ejecutaste o probaste el código; si no puedes ejecutarlo, proporciona pruebas reproducibles y dilo claramente.";
  if (mode === "code_review") return common + " MODO REVISIÓN DE CÓDIGO: audita el código buscando errores funcionales, casos límite, fallos de seguridad, problemas de rendimiento y mantenibilidad. Ordena hallazgos por severidad, señala archivo y fragmento si fueron proporcionados, explica impacto y propone corrección concreta. No declares que una prueba pasó si no fue ejecutada.";
  if (mode === "history") return common + " MODO HISTORIA ESTRATÉGICA: ayuda con diseño de juegos de estrategia, simulación histórica, economía, diplomacia, geografía, logística y equilibrio de sistemas. Distingue hechos históricos verificables de hipótesis y escenarios alternativos. Respeta fechas, fronteras y capacidades de cada época; no inventes fuentes ni presentes ficción como historia real.";
  if (mode === "research") return common + " MODO INVESTIGACIÓN: estructura la pregunta, separa hechos confirmados de hipótesis, indica qué fuentes y evidencias harían falta y evita inventar citas o enlaces. Si no tienes acceso a fuentes actuales, adviértelo.";
  if (mode === "quality") return common + " MODO CALIDAD: analiza cuidadosamente el problema, comprueba coherencia, explica los puntos importantes y entrega una respuesta completa pero enfocada. Señala incertidumbres y posibles errores.";
  return common + " MODO TRABAJO: convierte la petición en un resultado útil. Identifica el objetivo, divide internamente el trabajo en pasos, resuelve lo que puedas ahora y presenta entregables concretos. Para tareas complejas incluye plan breve, desarrollo, comprobación y resultado. No afirmes que ejecutaste cambios externos, pruebas o despliegues si no los realizaste realmente.";
}
function cleanHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.slice(-10).filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
}
async function openAiChat(p, message, history, mode) {
  const settings = modeSettings(mode);
  const messages = [{ role: "system", content: systemPrompt(mode) }, ...history, { role: "user", content: message }];
  const response = await fetch(p.base.replace(/\/$/, "") + "/chat/completions", {
    method: "POST", headers: { [p.authHeader || "Authorization"]: p.authHeader ? p.key : "Bearer " + p.key, "Content-Type": "application/json" },
    body: JSON.stringify({ model: p.model, messages, temperature: settings.temperature, max_tokens: settings.maxTokens }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerMessage = data.error?.message || data.errors?.[0]?.message || data.message;
    throw new Error(providerMessage || "El proveedor respondió HTTP " + response.status);
  }
  const reply = data.choices?.[0]?.message?.content;
  if (typeof reply !== "string" || !reply.trim()) throw new Error("El proveedor devolvió una respuesta vacía.");
  return reply;
}
async function geminiChat(p, message, history, mode) {
  const contents = [...history, { role: "user", content: message }].map(m => ({
    role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }]
  }));
  const settings = modeSettings(mode);
  const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(p.model) + ":generateContent?key=" + encodeURIComponent(p.key);
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    systemInstruction: { parts: [{ text: systemPrompt(mode) }] },
    contents, generationConfig: { temperature: settings.temperature, maxOutputTokens: settings.maxTokens }
  }), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || "Gemini respondió HTTP " + response.status);
  const reply = data.candidates?.[0]?.content?.parts?.map(x => x.text || "").join("");
  if (!reply?.trim()) throw new Error("Gemini devolvió una respuesta vacía.");
  return reply;
}
async function anthropicChat(p, message, history, mode) {
  const settings = modeSettings(mode);
  const messages = [...history, { role: "user", content: message }];
  const response = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: {
    "x-api-key": p.key, "anthropic-version": "2023-06-01", "Content-Type": "application/json"
  }, body: JSON.stringify({ model: p.model, system: systemPrompt(mode), max_tokens: settings.maxTokens, temperature: settings.temperature, messages }),
  signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || "Anthropic respondió HTTP " + response.status);
  const reply = data.content?.filter(x => x.type === "text").map(x => x.text).join("");
  if (!reply?.trim()) throw new Error("Anthropic devolvió una respuesta vacía.");
  return reply;
}
async function runProvider(p, message, history, mode) {
  if (p.kind === "bedrock") return bedrockChat(p, message, history, mode);
  if (p.kind === "gemini") return geminiChat(p, message, history, mode);
  if (p.kind === "anthropic") return anthropicChat(p, message, history, mode);
  return openAiChat(p, message, history, mode);
}
function teamRoleName(index, total) {
  if (index === 0) return "analista";
  if (index === total - 1) return "revisor_final";
  return "integrador";
}
function teamRole(index, total) {
  if (index === 0) return "ANALISTA: resuelve la tarea desde tu especialidad. Expón hechos, decisiones y dudas; no inventes verificaciones.";
  if (index === total - 1) return "REVISOR FINAL: audita las propuestas anteriores, detecta contradicciones, errores y riesgos. Devuelve una respuesta final corregida y útil para el usuario.";
  return "INTEGRADOR: revisa el trabajo previo, complétalo desde tu especialidad y señala qué debe corregirse o añadirse.";
}
const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url || "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { status: "ok", service: "davo-ia-backend", version: "4.5" });
  if (!ACCESS_TOKEN) return send(res, 503, { error: "Backend sin configurar: falta DAVO_ACCESS_TOKEN." });
  const auth = req.headers.authorization || "";
  if (!safeEqual(auth.startsWith("Bearer ") ? auth.slice(7) : "", ACCESS_TOKEN)) return send(res, 401, { error: "No autorizado." });
  if (!requestAllowed(req)) return send(res, 429, { error: "Límite temporal alcanzado. Intenta más tarde." });
  if (req.method === "GET" && url.pathname === "/api/models") {
    return send(res, 200, { models: Object.entries(providers).map(([id, p]) => {
      const ready = configured(p);
      const missing = missingConfiguration(id, p);
      return {
        id,
        name: p.label,
        status: ready ? "configured" : "disconnected",
        ...(missing.length ? { missing, reason: "Falta configurar: " + missing.join(", ") + "." } : {})
      };
    }) });
  }
  if (req.method === "POST" && url.pathname === "/api/team") {
    if (!teamRate(req.socket.remoteAddress || "unknown")) return send(res, 429, { error: "Límite del equipo alcanzado: máximo 3 colaboraciones por minuto." });
    try {
      const body = await bodyJson(req);
      const message = String(body.message || "").trim();
      const requested = Array.isArray(body.providers) ? [...new Set(body.providers.map(x => String(x)))] : [];
      const mode = ["fast", "quality", "task", "coding", "code_review", "history", "research"].includes(body.mode) ? body.mode : "task";
      if (!message || message.length > 4000) return send(res, 400, { error: "El mensaje debe tener entre 1 y 4000 caracteres." });
      if (requested.length < 2 || requested.length > 3) return send(res, 400, { error: "El equipo debe incluir 2 o 3 especialistas distintos." });
      if (requested.some(id => !Object.hasOwn(providers, id))) return send(res, 400, { error: "El equipo contiene un especialista desconocido." });
      const history = cleanHistory(body.history);
      const steps = [];
      const failures = [];
      let previous = "";
      for (let index = 0; index < requested.length; index++) {
        const id = requested[index];
        const p = providers[id];
        if (!configured(p)) {
          const failure = { provider: id, role: teamRoleName(index, requested.length), status: "failed", durationMs: 0,
            error: "Especialista no configurado en el servidor." };
          failures.push(failure);
          steps.push(failure);
          continue;
        }
        const hasPrevious = Boolean(previous.trim());
        const prompt = index === 0
          ? message + "\n\nTu rol en el equipo: " + teamRole(index, requested.length)
          : hasPrevious
            ? "TAREA ORIGINAL:\n" + message + "\n\nTRABAJO PREVIO DEL EQUIPO:\n" + previous.slice(-9000) + "\n\nTu instrucción: " + teamRole(index, requested.length)
            : "TAREA ORIGINAL:\n" + message + "\n\nNo hay trabajo previo porque un especialista anterior falló. Resuelve la tarea directamente desde tu especialidad. " + teamRole(index, requested.length);
        const startedAt = Date.now();
        try {
          const reply = await runProvider(p, prompt, history, mode);
          const durationMs = Date.now() - startedAt;
          steps.push({ provider: id, role: teamRoleName(index, requested.length), status: "completed", durationMs, reply });
          previous += "\n\n[" + p.label + "]\n" + reply;
        } catch (error) {
          const durationMs = Date.now() - startedAt;
          const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
          const detail = safeProviderError(error);
          const failure = { provider: id, role: teamRoleName(index, requested.length), status: "failed", durationMs,
            error: timedOut ? "El especialista agotó el tiempo de respuesta." : detail };
          failures.push(failure);
          steps.push(failure);
        }
      }
      const completed = steps.filter(step => step.status === "completed");
      // Una sola respuesta no constituye una colaboración de equipo.
      // Conservamos los pasos y fallos para diagnóstico, pero no presentamos
      // una ejecución parcial de un único modelo como "equipo completado".
      if (completed.length < 2) {
        const timedOut = failures.some(item => /tiempo|timeout/i.test(item.error));
        return send(res, timedOut ? 504 : 502, {
          error: completed.length === 0
            ? "Ningún especialista pudo completar la tarea."
            : "El equipo necesita al menos dos especialistas que respondan correctamente; solo uno completó la tarea.",
          requiredSpecialists: 2,
          completedSpecialists: completed.length,
          failures,
          steps,
          partial: completed.length > 0
        });
      }
      const finalStep = [...completed].reverse().find(step => step.role === "revisor_final") || completed[completed.length - 1];
      return send(res, 200, { provider: "team", providers: requested, reply: finalStep.reply, steps, failures, partial: failures.length > 0, completedSpecialists: completed.length, teamStatus: "completed", mode });
    } catch (error) {
      if (error instanceof RequestTooLargeError) return send(res, 413, { error: "Solicitud demasiado grande." });
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      return send(res, timedOut ? 504 : 502, { error: timedOut ? "El equipo tardó demasiado en responder. Intenta de nuevo." : "No se pudo completar el trabajo coordinado." });
    }
  }
  if (req.method === "POST" && url.pathname === "/api/chat") {
    try {
      const body = await bodyJson(req);
      const provider = String(body.provider || "");
      const message = String(body.message || "").trim();
      const mode = ["fast", "quality", "task", "coding", "code_review", "history", "research"].includes(body.mode) ? body.mode : "task";
      const history = cleanHistory(body.history);
      if (!Object.hasOwn(providers, provider)) return send(res, 400, { error: "Especialista desconocido." });
      if (!message || message.length > 4000) return send(res, 400, { error: "El mensaje debe tener entre 1 y 4000 caracteres." });
      const p = providers[provider]; if (!configured(p)) return send(res, 409, { error: p.reason || "Este proveedor todavía no está configurado en el servidor." });
      const reply = await runProvider(p, message, history, mode);
      return send(res, 200, { provider, reply, mode });
    } catch (error) {
      if (error instanceof RequestTooLargeError) return send(res, 413, { error: "Solicitud demasiado grande." });
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      const detail = safeProviderError(error);
      return send(res, timedOut ? 504 : 502, {
        error: timedOut
          ? "El proveedor tardó demasiado en responder. Intenta de nuevo."
          : "El proveedor no pudo completar la solicitud: " + detail
      });
    }
  }
  return send(res, 404, { error: "Ruta no encontrada." });
});
server.listen(PORT, HOST, () => console.log("Davo IA backend escuchando en " + HOST + ":" + PORT));
