const INTEGERS = {
  uint8_t: ["Uint8Array", 0, 255],
  int8_t: ["Int8Array", -128, 127],
  uint16_t: ["Uint16Array", 0, 65535],
  int16_t: ["Int16Array", -32768, 32767],
  uint32_t: ["Uint32Array", 0, 4294967295],
  int32_t: ["Int32Array", -2147483648, 2147483647],
  uint64_t: ["BigUint64Array", 0n, 18446744073709551615n],
  int64_t: ["BigInt64Array", -9223372036854775808n, 9223372036854775807n],
};
const FLOATS = { float: "Float32Array", double: "Float64Array" };
const RETURNS = {
  uint8_t: "result & 255",
  uint16_t: "result & 65535",
  uint32_t: "result >>> 0",
  uint64_t: "BigInt.asUintN(64, result)",
  bool: "result !== 0",
};

const arrayOf = (type) => INTEGERS[type]?.[0] ?? FLOATS[type];
const accepted = (type) => (type === "uint8_t" ? ["Uint8Array", "Uint8ClampedArray"] : [arrayOf(type)]);
const isScalar = (type) => type === "bool" || arrayOf(type) !== undefined;
const literal = (value) => (typeof value === "bigint" ? `${value}n` : `${value}`);

export function parseHeader(header) {
  return [...header.matchAll(/^extern ([^"(]+?)(\w+)\((.*)\);$/gm)].map(([, returned, name, list]) => {
    const returns = returned.trim();
    if (returns !== "void" && !isScalar(returns)) {
      throw new Error(`@export("${name}"): return type ${returns} is not supported`);
    }
    const raw = list === "void" || list === "" ? [] : list.split(", ");
    const params = [];
    for (let i = 0; i < raw.length; i++) {
      const slice = raw[i].match(/^(const )?(\w+) \*(\w+)_ptr$/);
      const scalar = raw[i].match(/^(\w+) (\w+)$/);
      if (slice && arrayOf(slice[2]) && raw[i + 1] === `size_t ${slice[3]}_len`) {
        params.push({ name: slice[3], type: slice[2], slice: true, mutable: !slice[1] });
        i++;
      } else if (scalar && isScalar(scalar[1])) {
        params.push({ name: scalar[2], type: scalar[1], slice: false });
      } else {
        throw new Error(`@export("${name}"): parameter ${raw[i]} is not supported`);
      }
    }
    return { name, returns, params };
  });
}

function typeOf({ type, slice }) {
  if (slice) return accepted(type).join(" | ");
  if (type === "bool") return "boolean";
  return type === "uint64_t" || type === "int64_t" ? "bigint" : "number";
}

export function declarations(functions) {
  const lines = functions.map(({ name, returns, params }) => {
    const list = params.map((param) => `${param.name}: ${typeOf(param)}`);
    return `export declare function ${name}(${list.join(", ")}): ${returns === "void" ? "void" : typeOf({ type: returns })};`;
  });
  return `${lines.join("\n")}\n`;
}

function scalar({ name, type }, i) {
  if (type === "bool") return `a${i} ? 1 : 0`;
  if (FLOATS[type]) return `a${i}`;
  const [, min, max] = INTEGERS[type];
  return `integer(a${i}, ${literal(min)}, ${literal(max)}, ${JSON.stringify(name)})`;
}

function binding({ name, returns, params }, index) {
  const all = params.map((param, i) => ({ ...param, i }));
  const slices = all.filter((param) => param.slice);
  const view = ({ type, i }) => `new ${arrayOf(type)}(wasm.memory.buffer, p${i}, a${i}.length)`;
  const size = ({ type, i }) => `a${i}.length * ${arrayOf(type)}.BYTES_PER_ELEMENT`;
  const args = all.map(({ slice, i }) => (slice ? `p${i}, a${i}.length` : `p${i}`));
  return [
    `function f${index}(${all.map(({ i }) => `a${i}`).join(", ")}) {`,
    ...all.filter((param) => !param.slice).map((param) => `  const p${param.i} = ${scalar(param, param.i)};`),
    ...slices.map(({ name, type, i }) => `  array(a${i}, ${JSON.stringify(accepted(type))}, ${JSON.stringify(name)});`),
    ...slices.map((param) => `  const p${param.i} = allocate(${size(param)});`),
    ...slices.map((param) => `  ${view(param)}.set(a${param.i});`),
    `  const result = call(${JSON.stringify(name)}, [${args.join(", ")}]);`,
    ...slices.filter((param) => param.mutable).map((param) => `  a${param.i}.set(${view(param)});`),
    ...slices.map((param) => `  release(p${param.i}, ${size(param)});`),
    ...(returns === "void" ? [] : [`  return ${RETURNS[returns] ?? "result"};`]),
    "}",
    `export { f${index} as ${name} };`,
  ].join("\n");
}

export function bindings(wasm, functions) {
  return `const module = await WebAssembly.compile(Uint8Array.from(atob("${wasm.toString("base64")}"), (c) => c.charCodeAt(0)));
const TRAPS = { 1: "arithmetic overflow", 4: "index out of bounds" };
let wasm;
function start() {
  wasm = new WebAssembly.Instance(module, {}).exports;
  wasm.__wasm_call_ctors?.();
}
start();
function allocate(size) {
  if (size === 0) return 0;
  const pointer = wasm.blood_alloc(size, 16) >>> 0;
  if (pointer === 0) {
    start();
    throw new RangeError(\`Blood could not allocate \${size} bytes\`);
  }
  return pointer;
}
function release(pointer, size) {
  if (pointer !== 0) wasm.blood_free(pointer, size);
}
function array(value, types, name) {
  if (!types.includes(value?.[Symbol.toStringTag])) throw new TypeError(\`\${name} must be \${types.join(" or ")}\`);
}
function integer(value, min, max, name) {
  if (typeof value !== typeof min || value < min || value > max || (typeof value === "number" && !Number.isInteger(value))) {
    throw new RangeError(\`\${name} must be an integer from \${min} to \${max}, got \${value}\`);
  }
  return value;
}
function call(name, args) {
  try {
    return wasm[name](...args);
  } catch (cause) {
    const kind = new DataView(wasm.memory.buffer).getUint32(wasm.__blood_last_trap_ptr() >>> 0, true);
    start();
    throw new Error(\`Blood function \${name} stopped: \${TRAPS[kind] ?? \`trap \${kind}\`}\`, { cause });
  }
}
${functions.map(binding).join("\n")}
`;
}
