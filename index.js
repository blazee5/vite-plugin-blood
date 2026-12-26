import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { bindings, declarations, parseHeader } from "./bindings.js";

const run = promisify(execFile);

function bloodPath() {
  const installed = join(homedir(), ".blood/bin/blood");
  return process.env.BLOOD ?? (existsSync(installed) ? installed : "blood");
}

async function buildEnv() {
  const env = { ...process.env, NO_COLOR: "1" };
  const onPath = (env.PATH ?? "").split(delimiter).some((dir) => existsSync(join(dir, "wasm-ld")));
  if (env.BLOOD_WASM_LD || onPath) return env;
  const rust = await run("rustc", ["--print", "target-libdir"]).catch(() => null);
  const linker = rust && resolve(rust.stdout.trim(), "../bin/gcc-ld/wasm-ld");
  return linker && existsSync(linker) ? { ...env, BLOOD_WASM_LD: linker } : env;
}

function findPackage(file) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.blood"))) return dir;
    if (dir === dirname(dir)) throw new Error(`No package.blood found in the folders above ${file}`);
  }
}

async function packageFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = entries.map((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : packageFiles(path);
    return entry.name.endsWith(".blood") ? [path] : [];
  });
  return (await Promise.all(nested)).flat();
}

function buildError(error, root) {
  const output = `${error.stderr ?? ""}${error.stdout ?? ""}`.trim() || error.message;
  const at = output.match(/--> (.+?\.blood):(\d+):(\d+)/) ?? output.match(/\(in (.+?\.blood):(\d+):(\d+)\)/);
  return {
    message: output,
    ...(at && { loc: { file: resolve(root, at[1]), line: Number(at[2]), column: Number(at[3]) } }),
  };
}

async function compile(file, root) {
  const namespace = (await readFile(file, "utf8")).match(/^\s*namespace\s+([\w.]+)/m)?.[1];
  if (!namespace) throw new Error(`${file} has no namespace line`);
  const out = await mkdtemp(join(tmpdir(), "vite-plugin-blood-"));
  try {
    const wasm = join(out, "out.wasm");
    const header = join(out, "out.h");
    const args = ["build", namespace, "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "-o", wasm, "--emit-header", header];
    await run(bloodPath(), args, { cwd: root, env: await buildEnv() });
    return { wasm: await readFile(wasm), functions: parseHeader(await readFile(header, "utf8")) };
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

async function writeTypes(file, functions) {
  const path = `${file}.d.ts`;
  const text = declarations(functions);
  const current = await readFile(path, "utf8").catch(() => null);
  if (current !== text) await writeFile(path, text);
}

export default function blood() {
  return {
    name: "vite-plugin-blood",
    async load(id) {
      if (!id.endsWith(".blood")) return null;
      let root;
      try {
        root = findPackage(id);
        for (const path of await packageFiles(root)) if (path !== id) this.addWatchFile(path);
        const { wasm, functions } = await compile(id, root);
        if (!functions.length) throw new Error(`${basename(id)} has no @export functions`);
        await writeTypes(id, functions);
        return { code: bindings(wasm, functions), map: null, moduleType: "js" };
      } catch (error) {
        this.error(buildError(error, root ?? dirname(id)));
      }
    },
  };
}
