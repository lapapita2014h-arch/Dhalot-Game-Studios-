import http from "node:http";
import { timingSafeEqual, createHash, createHmac } from "node:crypto";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const ACCESS_TOKEN = process.env.DAVO_ACCESS_TOKEN || "";
const MAX_BODY = 32_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const REQUEST_TIMEOUT_MS = Math.min(60_000, Math.max(10_000, Number(process.env.PROVIDER_TIMEOUT_MS || 45_000)));
const buckets = new Map();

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
  glm: { label: "GLM", kind: "openai", base: process.env.GLM_BASE_URL || "https://open.bigmodel.cn/api/paas/v4", model: process.env.GLM_MODEL, key: process.env.GLM_API_KEY }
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
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function hmac(key, value, encoding) {
  const digest = createHmac("sha256", key).update(value, "utf8");
  return encoding ? digest.digest(encoding) : digest.digest();
}
function awsSigningKey(secret, date, region, service) {
  const dateKey = hmac("AWS4" + secret, date);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, service);
  return hmac(serviceKey, "aws4_request");
}
async function bedrockChat(p, message, history, mode) {
  const settings = modeSettings(mode);
  const host = "bedrock-runtime." + p.region + ".amazonaws.com";
  const path = "/model/" + encodeURIComponent(p.model) + "/converse";
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\\.\\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payload = JSON.stringify({
    system: [{ text: systemPrompt(mode) }],
    messages: [...history, { role: "user", content: message }].map(item => ({
      role: item.role === "assistant" ? "assistant" : "user",
      content: [{ text: item.content }]
    })),
    inferenceConfig: { maxTokens: settings.maxTokens, temperature: settings.temperature }
  });
  const payloadHash = sha256(payload);
  const headers = {
    "content-type": "application/json",
    "host": host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate
  };
  if (p.sessionToken) headers["x-amz-security-token"] = p.sessionToken;
  const signedNames = Object.keys(headers).sort();
  const canonicalHeaders = signedNames.map(name => name + ":" + headers[name].trim() + "\\n").join("");
  const signedHeaders = signedNames.join(";");
  const canonicalRequest = ["POST", path, "", canonicalHeaders, signedHeaders, payloadHash].join("\\n");
  const scope = date + "/" + p.region + "/bedrock/aws4_request";
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\\n");
  const signature = hmac(awsSigningKey(p.secretKey, date, p.region, "bedrock"), stringToSign, "hex");
  headers.authorization = "AWS4-HMAC-SHA256 Credential=" + p.accessKey + "/" + scope + ", SignedHeaders=" + signedHeaders + ", Signature=" + signature;
  const response = await fetch("https://" + host + path, {
    method: "POST", headers, body: payload, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.Message || data.__type || "Amazon Bedrock respondió HTTP " + response.status);
  const reply = data.output?.message?.content?.map(item => item.text || "").join("");
  if (typeof reply !== "string" || !reply.trim()) throw new Error("Amazon Bedrock devolvió una respuesta vacía.");
  return reply;
}
function cors(req, res) {
  const origin = req.headers.origin;
  const allowed = (process.env.CORS_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}
function allowedRate(req) {
  const key = req.socket.remoteAddress || "unknown";
  const now = Date.now(); const old = buckets.get(key);
  if (!old || now - old.start >= WINDOW_MS) { buckets.set(key, { start: now, count: 1 }); return true; }
  old.count += 1; return old.count <= MAX_REQUESTS;
}
async function bodyJson(req) {
  let raw = ""; for await (const chunk of req) { raw += chunk; if (raw.length > MAX_BODY) throw new Error("Solicitud demasiado grande."); }
  try { return JSON.parse(raw || "{}"); } catch { throw new Error("JSON inválido."); }
}
function modeSettings(mode) {
  if (mode === "fast") return { maxTokens: 800, temperature: 0.2 };
  if (mode === "quality") return { maxTokens: 2200, temperature: 0.2 };
  return { maxTokens: 1600, temperature: 0.2 };
}
function systemPrompt(mode) {
  const common = "Eres un especialista de Davo IA. Responde en español claro salvo que el usuario pida otro idioma. Prioriza exactitud, utilidad y claridad. Usa el contexto previo sin repetir preguntas ya contestadas. No inventes datos, fuentes, resultados ni acciones realizadas. Si falta un dato esencial, dilo y pregunta solo lo imprescindible. Distingue hechos, estimaciones y recomendaciones.";
  if (mode === "fast") return common + " MODO RÁPIDO: ve directo al resultado, elimina relleno y usa pasos breves cuando ayuden. Mantén precisión aunque la respuesta sea corta.";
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
  if (!response.ok) throw new Error(data.error?.message || "El proveedor respondió HTTP " + response.status);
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
const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url || "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { status: "ok", service: "davo-ia-backend", version: "3.7" });
  if (!ACCESS_TOKEN) return send(res, 503, { error: "Backend sin configurar: falta DAVO_ACCESS_TOKEN." });
  const auth = req.headers.authorization || "";
  if (!safeEqual(auth.startsWith("Bearer ") ? auth.slice(7) : "", ACCESS_TOKEN)) return send(res, 401, { error: "No autorizado." });
  if (!allowedRate(req)) return send(res, 429, { error: "Límite temporal alcanzado. Intenta más tarde." });
  if (req.method === "GET" && url.pathname === "/api/models") {
    return send(res, 200, { models: Object.entries(providers).map(([id, p]) => ({ id, name: p.label, status: configured(p) ? "configured" : "disconnected", reason: p.reason || (configured(p) ? undefined : "Faltan endpoint, modelo o credenciales en el servidor.") })) });
  }
  if (req.method === "POST" && url.pathname === "/api/chat") {
    try {
      const body = await bodyJson(req);
      const provider = String(body.provider || "");
      const message = String(body.message || "").trim();
      const mode = ["fast", "quality", "task"].includes(body.mode) ? body.mode : "task";
      const history = cleanHistory(body.history);
      if (!Object.hasOwn(providers, provider)) return send(res, 400, { error: "Especialista desconocido." });
      if (!message || message.length > 4000) return send(res, 400, { error: "El mensaje debe tener entre 1 y 4000 caracteres." });
      const p = providers[provider]; if (!configured(p)) return send(res, 409, { error: p.reason || "Este proveedor todavía no está configurado en el servidor." });
      const reply = p.kind === "bedrock" ? await bedrockChat(p, message, history, mode) : p.kind === "gemini" ? await geminiChat(p, message, history, mode) : p.kind === "anthropic" ? await anthropicChat(p, message, history, mode) : await openAiChat(p, message, history, mode);
      return send(res, 200, { provider, reply, mode });
    } catch (error) { return send(res, 502, { error: error.message || "No se pudo completar la solicitud." }); }
  }
  return send(res, 404, { error: "Ruta no encontrada." });
});
server.listen(PORT, HOST, () => console.log("Davo IA backend escuchando en " + HOST + ":" + PORT));
