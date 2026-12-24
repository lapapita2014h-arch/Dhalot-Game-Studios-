import test from "node:test";
import assert from "node:assert/strict";

test("la configuración de ejemplo no contiene credenciales reales", async () => {
  const fs = await import("node:fs/promises");
  const env = await fs.readFile(new URL("./.env.example", import.meta.url), "utf8");
  assert.match(env, /REEMPLAZA_POR_UN_TOKEN_LARGO_Y_ALEATORIO/);
  assert.doesNotMatch(env, /sk-[A-Za-z0-9]{20,}/);
});
