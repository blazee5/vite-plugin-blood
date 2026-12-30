import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { build, createServer } from "vite";
import { parseHeader } from "../bindings.js";
import blood from "../index.js";

const run = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
let dir;
let server;
let kinds;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "blood-test-"));
  await cp(join(here, "fixture"), dir, { recursive: true });
  server = await createServer({ root: dir, configFile: false, logLevel: "silent", plugins: [blood()], server: { middlewareMode: true, ws: false } });
  kinds = await server.ssrLoadModule("/kinds.blood");
});

after(async () => {
  await server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("numbers keep their value in both directions", () => {
  assert.equal(kinds.max_u32(), 4294967295);
  assert.equal(kinds.max_u64(), 18446744073709551615n);
  assert.equal(kinds.same_u8(255), 255);
  assert.equal(kinds.same_i16(-32768), -32768);
  assert.equal(kinds.same_i64(-9223372036854775808n), -9223372036854775808n);
  assert.equal(kinds.half(3), 1.5);
  assert.equal(kinds.flip(true), false);
  assert.equal(kinds.flip(false), true);
});

test("a number that does not fit is refused instead of wrapping", () => {
  assert.throws(() => kinds.same_u8(256), /x must be an integer from 0 to 255, got 256/);
  assert.throws(() => kinds.add_one(-1), RangeError);
  assert.throws(() => kinds.add_one(1.5), RangeError);
  assert.throws(() => kinds.same_i64(1), RangeError);
});

test("an array of another type is refused instead of converted", () => {
  assert.throws(() => kinds.byte_at(new Float64Array([1.7, 300]), 1), { name: "TypeError", message: "data must be Uint8Array or Uint8ClampedArray" });
  assert.throws(() => kinds.largest(new BigInt64Array([-1n])), { name: "TypeError", message: "data must be BigUint64Array" });
  for (const value of [[1, 2, 3], "abc", undefined, null]) assert.throws(() => kinds.byte_at(value, 0), TypeError);
  assert.throws(() => kinds.scale(new Float64Array(1), new Float32Array(1), 2), /dst must be Float64Array/);
});

test("byte arrays from Node, a canvas or another realm are accepted", () => {
  assert.equal(kinds.byte_at(Buffer.from([1, 2, 3]), 1), 2);
  assert.equal(kinds.byte_at(new Uint8ClampedArray([1, 2, 3]), 1), 2);
  assert.equal(kinds.byte_at(runInNewContext("new Uint8Array([1, 2, 3])"), 1), 2);
});

test("writes reach only the view that was passed", () => {
  const data = new Uint8Array([99, 2, 3, 99]);
  kinds.set_first(data.subarray(1, 3), 7);
  assert.deepEqual([...data], [99, 7, 3, 99]);
});

test("arrays of other types and empty arrays work", () => {
  const out = new Float64Array(3);
  assert.equal(kinds.scale(new Float64Array([1, 2, 3]), out, 1.5), 3);
  assert.deepEqual([...out], [1.5, 3, 4.5]);
  assert.equal(kinds.largest(new BigUint64Array([5n, 18446744073709551615n])), 18446744073709551615n);
  assert.equal(kinds.largest(new BigUint64Array()), 0n);
  kinds.set_first(new Uint8Array(), 1);
});

test("memory growth does not lose data", () => {
  const src = new Float64Array(2_000_000).fill(2);
  const dst = new Float64Array(2_000_000);
  kinds.scale(src, dst, 4);
  assert.ok(dst.every((x) => x === 8));
});

test("repeated calls release their memory", () => {
  const data = new Uint8Array(8_000_000);
  for (let i = 0; i < 1000; i++) kinds.byte_at(data, 0);
});

test("a Blood trap names its cause and the module keeps working", () => {
  for (let i = 0; i < 200; i++) assert.throws(() => kinds.byte_at(new Uint8Array(4), 9), /byte_at stopped: index out of bounds/);
  assert.throws(() => kinds.add_one(4294967295), /add_one stopped: arithmetic overflow/);
  assert.equal(kinds.add_one(1), 2);
});

test("an export may share a name with a helper and use another file", () => {
  assert.equal(kinds.call(21), 42);
});

test("types match the functions", async () => {
  const types = await readFile(join(dir, "kinds.blood.d.ts"), "utf8");
  assert.match(types, /export declare function set_first\(data: Uint8Array \| Uint8ClampedArray, value: number\): void;/);
  assert.match(types, /export declare function largest\(data: BigUint64Array\): bigint;/);
  assert.match(types, /export declare function flip\(on: boolean\): boolean;/);
  const check = async (code) => {
    await writeFile(join(dir, "use.ts"), code);
    const tsc = join(here, "../node_modules/.bin/tsc");
    return run(tsc, ["--noEmit", "--strict", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", join(dir, "use.ts")]).then(() => "", (e) => e.stdout);
  };
  assert.equal(await check('import { add_one } from "./kinds.blood";\nconst x: number = add_one(1);\nexport { x };\n'), "");
  assert.match(await check('import { add_one } from "./kinds.blood";\nadd_one("1");\n'), /TS2345/);
});

test("a type the plugin cannot pass is refused", () => {
  assert.throws(() => parseHeader("extern void f(struct Point p);"), /parameter struct Point p is not supported/);
  assert.throws(() => parseHeader("extern const char *f(void);"), /not supported/);
});

test("a compile error points at the Blood line", async () => {
  const file = join(dir, "bad.blood");
  await writeFile(file, 'namespace fixture.bad\n\n@export("bad")\npub fn bad(x: u32) -> u32 { x + "a" }\n');
  await assert.rejects(server.ssrLoadModule("/bad.blood"), (error) => {
    assert.match(error.message, /expected `u32`, found `str`/);
    assert.equal(error.loc.line, 4);
    assert.match(error.loc.file, /bad\.blood$/);
    return true;
  });
  await rm(file);
});

test("saving another file of the package rebuilds the module", async () => {
  await writeFile(join(dir, "helper.blood"), "namespace fixture.helper\n\npub fn twice(x: u32) -> u32 { x * 3 }\n");
  const deadline = Date.now() + 5000;
  let result;
  while (result !== 6 && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
    result = (await server.ssrLoadModule("/kinds.blood")).call(2);
  }
  assert.equal(result, 6);
});

test("a production build runs", async () => {
  await writeFile(join(dir, "main.js"), 'export { add_one } from "./kinds.blood";\n');
  await build({ root: dir, configFile: false, logLevel: "silent", plugins: [blood()], build: { lib: { entry: join(dir, "main.js"), formats: ["es"], fileName: () => "main.mjs" } } });
  const built = await import(pathToFileURL(join(dir, "dist/main.mjs")));
  assert.equal(built.add_one(41), 42);
});
