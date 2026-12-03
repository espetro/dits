/**
 * Build the builtin-voice vendor dir (build/vendor/voice/):
 *
 *   stt-worker.js / tts-worker.js     bun bundles (--target bun) of the
 *                                   server voice workers; spawned by
 *                                   absolute path — `bun build --compile`
 *                                   cannot embed workers.
 *   sherpa-onnx-wasm-nodejs.wasm      the emscripten blob the sherpa node
 *                                   glue reads relative to its own file.
 *   node_modules/                    onnxruntime-node native runtime for server TTS
 *   ort/                              ort.wasm.bundle.min.mjs +
 *                                   ort-wasm-simd-threaded.{mjs,wasm},
 *                                   copied from the browser's vendored
 *                                   /vad dir (same files, same versions).
 *
 * Run standalone (mise run voice:vendor) or imported by build/release.ts;
 * the desktop bundle copies the same output into the app.
 */
import { $ } from "bun";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const OUT = join(ROOT, "build", "vendor", "voice");
const BUILTIN = join(ROOT, "apps", "server", "src", "voice", "builtin");
const VAD = join(ROOT, "apps", "web", "public", "vad");
const SHERPA_WASM = join(
  ROOT,
  "apps",
  "server",
  "node_modules",
  "sherpa-onnx",
  "sherpa-onnx-wasm-nodejs.wasm",
);

/**
 * tts-worker keeps onnxruntime-node external so its native binding can load
 * at runtime. Stage the package plus onnxruntime-common beside the worker,
 * pruned to the host platform's napi binaries (the release matrix builds on
 * the same OS/arch it ships).
 */
export function stageOnnxruntimeNode(
  outDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): void {
  const serverRequire = createRequire(join(ROOT, "apps", "server", "package.json"));
  const ortPkg = serverRequire.resolve("onnxruntime-node/package.json");
  const ortRoot = dirname(ortPkg);
  const commonPkg = createRequire(ortPkg).resolve("onnxruntime-common/package.json");
  const commonRoot = dirname(commonPkg);
  const modules = join(outDir, "node_modules");
  mkdirSync(modules, { recursive: true });
  cpSync(commonRoot, join(modules, "onnxruntime-common"), { recursive: true });

  const ortOut = join(modules, "onnxruntime-node");
  const nativeSrc = join(ortRoot, "bin", "napi-v6", platform, arch);
  if (!existsSync(nativeSrc)) return;
  mkdirSync(join(ortOut, "bin", "napi-v6", platform, arch), { recursive: true });
  cpSync(join(ortRoot, "package.json"), join(ortOut, "package.json"));
  cpSync(join(ortRoot, "dist"), join(ortOut, "dist"), { recursive: true });
  cpSync(nativeSrc, join(ortOut, "bin", "napi-v6", platform, arch), { recursive: true });
}

export async function buildVoiceVendor(outDir: string = OUT): Promise<string> {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "ort"), { recursive: true });
  await $`bun build --target=bun ${join(BUILTIN, "stt-worker.ts")} --outfile ${join(outDir, "stt-worker.js")}`;
  await $`bun build --target=bun ${join(BUILTIN, "tts-worker.ts")} --outfile ${join(outDir, "tts-worker.js")} --external onnxruntime-node`;
  stageOnnxruntimeNode(outDir);
  if (!existsSync(SHERPA_WASM)) {
    throw new Error(`sherpa wasm missing at ${SHERPA_WASM} — run bun install first`);
  }
  cpSync(SHERPA_WASM, join(outDir, "sherpa-onnx-wasm-nodejs.wasm"));
  for (const name of [
    "ort.wasm.bundle.min.mjs",
    "ort-wasm-simd-threaded.mjs",
    "ort-wasm-simd-threaded.wasm",
  ]) {
    cpSync(join(VAD, name), join(outDir, "ort", name));
  }
  return outDir;
}

if (import.meta.main) {
  const dir = await buildVoiceVendor();
  console.log(`voice vendor staged at ${dir}`);
}
