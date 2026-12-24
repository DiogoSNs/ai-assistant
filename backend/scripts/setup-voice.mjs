/**
 * Baixa o motor que roda o reconhecimento de voz no aparelho (onnxruntime-web, licença MIT).
 * São 15 MB, por isso não vão para o Git; o modelo em si (model.onnx) já está no repositório.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const VERSION = "1.31.1";
const FILES = {
  "ort.wasm.min.js": "b8a78c408c40da65fdc8ba0846f7b2948e92a4c6d6b23cc8e4165e428ad95443",
  "ort-wasm-simd-threaded.mjs": "30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3",
  "ort-wasm-simd-threaded.wasm": "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
};
const folder = new URL("../public/voice-id/", import.meta.url);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

await mkdir(folder, { recursive: true });
for (const [name, expected] of Object.entries(FILES)) {
  const file = new URL(name, folder);
  const current = await readFile(file).catch(() => null);
  if (current && sha256(current) === expected) {
    console.log(`${name}: já está pronto`);
    continue;
  }
  const res = await fetch(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${VERSION}/dist/${name}`);
  if (!res.ok) throw new Error(`${name}: o download falhou (${res.status})`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error(`${name}: o arquivo baixado não é o esperado`);
  await writeFile(file, bytes);
  console.log(`${name}: baixado`);
}
