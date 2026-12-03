/**
 * Server-side KittenTTS worker entry: identical surface to the browser
 * kitten worker, but backed by onnxruntime-node so inference can use host
 * cpu threads instead of the single-threaded browser wasm runtime. Release
 * vendor builds keep the native package external under vendor/voice/node_modules.
 */
import { expose } from "kkrpc/streaming";
import { workerSelfTransport } from "kkrpc/worker";
import { createKittenApi } from "@di/voice-engines/kitten";

async function loadNodeOrt(wasmBase: string) {
  try {
    return (await import("onnxruntime-node")) as never;
  } catch {
    // darwin-x64 and any future target without a shipped napi binary keep the
    // previous single-threaded wasm path rather than losing builtin TTS.
    const mod = await import(/* @vite-ignore */ `${wasmBase}ort.wasm.bundle.min.mjs`);
    mod.env.wasm.wasmPaths = wasmBase;
    mod.env.wasm.numThreads = 1;
    mod.env.wasm.proxy = false;
    return mod as never;
  }
}

expose(createKittenApi(loadNodeOrt), workerSelfTransport());
