import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { bindings, declarations, parseHeader } from "./bindings.js";

const run = promisify(execFile);
const SECTION = "vite-plugin-blood";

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

function findUp(from, name) {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, name))) return dir;
    if (dir === dirname(dir)) return null;
  }
}

function findPackage(file) {
  const root = findUp(dirname(file), "package.blood");
  if (!root) throw new Error(`No package.blood found in the folders above ${file}`);
  return root;
}

async function sourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = entries.map((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : sourceFiles(path);
    return /\.(blood|c|h)$|^package\.lock$/.test(entry.name) ? [path] : [];
  });
  return (await Promise.all(nested)).flat();
}

async function hashFiles(files, base) {
  const hash = createHash("sha256");
  const names = files.map((path) => relative(base, path).replaceAll(sep, "/")).sort();
  for (const name of names) {
    const text = (await readFile(join(base, name), "utf8")).replaceAll("\r\n", "\n");
    hash.update(JSON.stringify([name, text]));
  }
  return hash.digest("hex");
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

const bloodIsMissing = (error) => error.code === "ENOENT" && error.syscall?.startsWith("spawn");

function leb128(value) {
  const bytes = [];
  for (; value > 127; value >>>= 7) bytes.push((value & 127) | 128);
  return Buffer.from([...bytes, value]);
}

function pack(wasm, functions, sources) {
  const info = JSON.stringify({ sources, size: wasm.length, functions });
  const section = Buffer.concat([leb128(SECTION.length), Buffer.from(SECTION + info)]);
  return Buffer.concat([wasm, Buffer.from([0]), leb128(section.length), section]);
}

async function readSaved(file, sources) {
  const path = `${file}.wasm`;
  const name = basename(path);
  if (!existsSync(path)) {
    throw new Error(`Blood is not installed and there is no ${name}. Install Blood, or build once where it is installed and commit ${name}`);
  }
  const saved = await readFile(path);
  const [section] = WebAssembly.Module.customSections(new WebAssembly.Module(saved), SECTION);
  const info = section && JSON.parse(Buffer.from(section).toString());
  if (info?.sources !== sources) {
    throw new Error(`Blood is not installed and ${name} is out of date: the Blood files changed after it was built. Build again where Blood is installed and commit ${name}`);
  }
  return { wasm: saved.subarray(0, info.size), functions: info.functions };
}

async function writeIfChanged(path, data) {
  const bytes = Buffer.from(data);
  const current = await readFile(path).catch(() => null);
  if (!current?.equals(bytes)) await writeFile(path, bytes);
}

export default function blood() {
  return {
    name: "vite-plugin-blood",
    async load(id) {
      if (!id.endsWith(".blood")) return null;
      let root;
      try {
        root = findPackage(id);
        const base = findUp(root, "workspace.blood") ?? root;
        const files = await sourceFiles(base);
        for (const path of files) if (path !== id) this.addWatchFile(path);
        const sources = await hashFiles(files, base);
        const { wasm, functions } = await compile(id, root).catch((error) => {
          if (bloodIsMissing(error)) return readSaved(id, sources);
          throw error;
        });
        if (!functions.length) throw new Error(`${basename(id)} has no @export functions`);
        await writeIfChanged(`${id}.d.ts`, declarations(functions));
        await writeIfChanged(`${id}.wasm`, pack(wasm, functions, sources));
        return { code: bindings(wasm, functions), map: null, moduleType: "js" };
      } catch (error) {
        this.error(buildError(error, root ?? dirname(id)));
      }
    },
  };
}
