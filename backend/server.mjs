import http from "node:http";
import { timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const ACCESS_TOKEN = process.env.DAVO_ACCESS_TOKEN || "";
const MAX_BODY = 16_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const buckets = new Map();

const providers = {
  openai: { label: "ChatGPT · OpenAI", kind: "openai", base: process.env.OPENAI_BASE_URL, model: process.env.OPENAI_MODEL, key: process.env.OPENAI_API_KEY },
  gemini: { label: "Gemini", kind: "gemini", model: process.env.GEMINI_MODEL, key: process.env.GEMINI_API_KEY },
  anthropic: { label: "Claude · Anthropic", kind: "anthropic", model: process.env.ANTHROPIC_MODEL, key: process.env.ANTHROPIC_API_KEY },
  xai: { label: "Grok · xAI", kind: "openai", base: process.env.XAI_BASE_URL, model: process.env.XAI_MODEL, key: process.env.XAI_API_KEY },
  meta: { label: "Meta · Llama", kind: "openai", base: process.env.META_BASE_URL, model: process.env.META_MODEL, key: process.env.META_API_KEY },
  qwen: { label: "Qwen", kind: "openai", base: process.env.QWEN_BASE_URL, model: process.env.QWEN_MODEL, key: process.env.QWEN_API_KEY },
  mistral: { label: "Mistral", kind: "openai", base: process.env.MISTRAL_BASE_URL, model: process.env.MISTRAL_MODEL, key: process.env.MISTRAL_API_KEY },
  phi: { label: "Microsoft Phi", kind: "openai", base: process.env.PHI_BASE_URL, model: process.env.PHI_MODEL, key: process.env.PHI_API_KEY },
  nova: { label: "Amazon Nova", kind: "disabled", reason: "Requiere AWS Bedrock y firma SigV4; integración pendiente." },
  glm: { label: "GLM", kind: "openai", base: process.env.GLM_BASE_URL, model: process.env.GLM_MODEL, key: process.env.GLM_API_KEY }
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
  return p.kind !== "disabled" && Boolean(p.key && p.model && (p.kind !== "openai" || p.base));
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
async function openAiChat(p, message) {
  const response = await fetch(p.base.replace(/\/$/, "") + "/chat/completions", {
    method: "POST", headers: { "Authorization": "Bearer " + p.key, "Content-Type": "application/json" },
    body: JSON.stringify({ model: p.model, messages: [{ role: "user", content: message }], temperature: 0.4, max_tokens: 1200 }),
    signal: AbortSignal.timeout(45_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || "El proveedor respondió HTTP " + response.status);
  const reply = data.choices?.[0]?.message?.content;
  if (typeof reply !== "string" || !reply.trim()) throw new Error("El proveedor devolvió una respuesta vacía.");
  return reply;
}
async function geminiChat(p, message) {
  const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(p.model) + ":generateContent?key=" + encodeURIComponent(p.key);
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ parts: [{ text: message }] }] }), signal: AbortSignal.timeout(45_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || "Gemini respondió HTTP " + response.status);
  const reply = data.candidates?.[0]?.content?.parts?.map(x => x.text || "").join("");
  if (!reply?.trim()) throw new Error("Gemini devolvió una respuesta vacía.");
  return reply;
}
async function anthropicChat(p, message) {
  const response = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": p.key, "anthropic-version": "2023-06-01", "Content-Type": "application/json" }, body: JSON.stringify({ model: p.model, max_tokens: 1200, messages: [{ role: "user", content: message }] }), signal: AbortSignal.timeout(45_000) });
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
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { status: "ok", service: "davo-ia-backend" });
  if (!ACCESS_TOKEN) return send(res, 503, { error: "Backend sin configurar: falta DAVO_ACCESS_TOKEN." });
  const auth = req.headers.authorization || "";
  if (!safeEqual(auth.startsWith("Bearer ") ? auth.slice(7) : "", ACCESS_TOKEN)) return send(res, 401, { error: "No autorizado." });
  if (!allowedRate(req)) return send(res, 429, { error: "Límite temporal alcanzado. Intenta más tarde." });
  if (req.method === "GET" && url.pathname === "/api/models") {
    return send(res, 200, { models: Object.entries(providers).map(([id, p]) => ({ id, name: p.label, status: configured(p) ? "configured" : "disconnected", reason: p.reason || (configured(p) ? undefined : "Faltan endpoint, modelo o credenciales en el servidor.") })) });
  }
  if (req.method === "POST" && url.pathname === "/api/chat") {
    try {
      const body = await bodyJson(req); const provider = String(body.provider || ""); const message = String(body.message || "").trim();
      if (!Object.hasOwn(providers, provider)) return send(res, 400, { error: "Especialista desconocido." });
      if (!message || message.length > 4000) return send(res, 400, { error: "El mensaje debe tener entre 1 y 4000 caracteres." });
      const p = providers[provider]; if (!configured(p)) return send(res, 409, { error: p.reason || "Este proveedor todavía no está configurado en el servidor." });
      const reply = p.kind === "gemini" ? await geminiChat(p, message) : p.kind === "anthropic" ? await anthropicChat(p, message) : await openAiChat(p, message);
      return send(res, 200, { provider, reply });
    } catch (error) { return send(res, 502, { error: error.message || "No se pudo completar la solicitud." }); }
  }
  return send(res, 404, { error: "Ruta no encontrada." });
});
server.listen(PORT, HOST, () => console.log("Davo IA backend escuchando en " + HOST + ":" + PORT));
