/**
 * Draft-release asset smoke. Expects the release assets already downloaded
 * into one directory (the workflow uses `gh release download`), verifies the
 * published names, extracts the host CLI archive, boots it against the mock
 * provider and probes health, SPA serving, llm/stt/tts provider paths.
 *
 *   bun run build/release-smoke.ts --asset-dir dist/release-assets --expect-full
 *   bun run build/release-smoke.ts --asset-dir dist/releases   # local target build
 *
 * This is intentionally black-box: the compiled archive is the artifact under
 * test. Desktop native windowing, signing/notarization and real mic behavior
 * remain manual QA; the macOS smoke job additionally runs the unpacked
 * Electrobun artifact smoke.
 */
import { parseArgs } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { makeWav, startServer } from "../packages/evals/mock-provider/main.ts";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "asset-dir": { type: "string" },
    "expect-full": { type: "boolean", default: false },
  },
});

const assetDir = resolve(values["asset-dir"] ?? "");
if (!values["asset-dir"] || !existsSync(assetDir)) {
  console.error("usage: bun run build/release-smoke.ts --asset-dir <dir> [--expect-full]");
  process.exit(1);
}

const ok = (name: string, cond: boolean): number => {
  console.log(`  ${cond ? "ok" : "FAIL"}  ${name}`);
  return cond ? 0 : 1;
};

const hostTriple = (): string => {
  const arch = process.arch === "x64" ? "x64" : process.arch === "arm64" ? "arm64" : process.arch;
  if (process.platform === "darwin") return `darwin-${arch}`;
  if (process.platform === "linux") return `linux-${arch}`;
  if (process.platform === "win32") return `windows-${arch}`;
  throw new Error(`unsupported smoke host: ${process.platform}-${process.arch}`);
};

const oneMatch = (files: string[], re: RegExp): string | undefined => {
  const matches = files.filter((file) => re.test(file));
  return matches.length === 1 ? matches[0] : undefined;
};

const freePort = async (): Promise<number> => {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("x") });
  const port = probe.port;
  probe.stop(true);
  if (!port) throw new Error("could not reserve a free port");
  return port;
};

const waitForHealth = async (base: string, timeoutMs = 10_000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const healthy = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) })
      .then((res) => res.ok)
      .catch(() => false);
    if (healthy) return true;
    await Bun.sleep(200);
  }
  return false;
};

const files = readdirSync(assetDir).sort();
let failures = 0;
const triple = hostTriple();
const cliArchive = oneMatch(files, new RegExp(`^di-cli-.+-${triple}\\.tar\\.gz$`));
failures += ok(`host CLI archive present for ${triple}`, cliArchive !== undefined);

if (values["expect-full"]) {
  for (const target of ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64", "windows-x64"]) {
    failures += ok(
      `CLI archive present for ${target}`,
      oneMatch(files, new RegExp(`^di-cli-.+-${target}\\.tar\\.gz$`)) !== undefined,
    );
  }
  for (const name of [
    "di-stable-macos-arm64.dmg",
    "di-stable-macos-arm64.app.tar.zst",
    "di-stable-macos-arm64-update.json",
    "di-preview-win-x64-Setup.zip",
    "di-preview-win-x64.tar.zst",
    "di-preview-win-x64-update.json",
    "di-preview-linux-x64-Setup.tar.gz",
    "di-preview-linux-x64.tar.zst",
    "di-preview-linux-x64-update.json",
  ]) {
    failures += ok(`release asset ${name}`, files.includes(name));
  }
}

if (!cliArchive) {
  console.error(`[release-smoke] no host archive in ${assetDir}`);
  process.exit(failures + 1);
}

const tmp = mkdtempSync(join(tmpdir(), "di-release-smoke-"));
const mock = startServer(0);
let serverProc: ReturnType<typeof Bun.spawn> | null = null;

try {
  console.log(`[release-smoke] extracting ${cliArchive}`);
  await $`tar -xzf ${join(assetDir, cliArchive)} -C ${tmp}`;
  const extracted = readdirSync(tmp)
    .map((name) => join(tmp, name))
    .find((path) => existsSync(join(path, process.platform === "win32" ? "di.exe" : "di")));
  failures += ok("CLI archive extracts the di binary at its root", extracted !== undefined);
  if (!extracted) throw new Error("extracted CLI root not found");

  const bin = join(extracted, process.platform === "win32" ? "di.exe" : "di");
  const serverPort = await freePort();
  const mockBase = `http://127.0.0.1:${mock.port}/v1`;
  const configPath = join(tmp, "config.yaml");
  const q = (value: string) => JSON.stringify(value);
  writeFileSync(
    configPath,
    `server:
  port: ${serverPort}
  auth: none
llm:
  provider: mock
  base_url: ${mockBase}
  model: mock-llm
stt:
  provider: remote
  base_url: ${mockBase}
  model: mock-stt
  mode: buffered
tts:
  provider: remote
  base_url: ${mockBase}
  model: mock-tts
  voice: alloy
files:
  db_path: ${q(join(tmp, "di.db"))}
  log_path: ${q(join(tmp, "di.log"))}
  data_dir: ${q(join(tmp, "data"))}
`,
  );

  console.log(`[release-smoke] di --check (${bin})`);
  const check = Bun.spawn([bin, "--config", configPath, "--check"], {
    cwd: extracted,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: tmp, USERPROFILE: tmp, XDG_DATA_HOME: join(tmp, "xdg") },
  });
  const checkOut = `${await new Response(check.stdout).text()}\n${await new Response(check.stderr).text()}`;
  const checkExit = await check.exited;
  console.log(checkOut.trim());
  failures += ok("compiled CLI --check passes against the mock provider", checkExit === 0);

  serverProc = Bun.spawn([bin, "--config", configPath], {
    cwd: extracted,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: tmp, USERPROFILE: tmp, XDG_DATA_HOME: join(tmp, "xdg") },
  });
  const base = `http://127.0.0.1:${serverPort}`;
  failures += ok("compiled CLI server answers health", await waitForHealth(base));

  if (await waitForHealth(base, 500)) {
    const spa = await fetch(`${base}/`);
    const html = await spa.text();
    failures += ok("compiled CLI serves the bundled SPA", spa.ok && html.includes("di"));

    const tts = await fetch(`${base}/v1/voice/tts-test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "release smoke" }),
    });
    const ttsBytes = (await tts.arrayBuffer()).byteLength;
    failures += ok(
      "remote TTS path returns wav audio",
      tts.ok && ttsBytes > 100 && tts.headers.get("content-type")?.includes("audio/wav") === true,
    );

    const wav = makeWav();
    const stt = await fetch(`${base}/v1/voice/stt-test`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: wav,
    });
    const sttJson = (await stt.json().catch(() => ({}))) as { text?: string };
    failures += ok(
      "remote STT path returns mock transcript",
      stt.ok && typeof sttJson.text === "string" && sttJson.text.length > 0,
    );
  } else {
    const out = serverProc.stdout ? await new Response(serverProc.stdout).text() : "";
    const err = serverProc.stderr ? await new Response(serverProc.stderr).text() : "";
    console.error(`[release-smoke] server output:\n${out}\n${err}`);
    failures += 1;
  }
} finally {
  serverProc?.kill();
  mock.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failures === 0 ? "[release-smoke] PASS" : `[release-smoke] ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
