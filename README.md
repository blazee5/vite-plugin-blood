# vite-plugin-blood

Import a `.blood` file from TypeScript. Vite compiles it to WebAssembly, and the import has real types.

```ts
import { mix } from "./mix.blood";

mix(day, night, out, 128);
```

## Use it

You need [Blood](https://github.com/anomalyco/blood) 0.0.28, Vite 7 or 8, and `wasm-ld`. Get the linker with `brew install lld`. If you have Rust, the plugin uses the linker that comes with it. Only people who change Blood code need Blood and the linker: see [Build without Blood](#build-without-blood).

Install the plugin:

```sh
npm install -D vite-plugin-blood
```

Then add it to `vite.config.ts`:

```ts
import blood from "vite-plugin-blood";

export default { plugins: [blood()] };
```

Put a `package.blood` in the same folder as your Blood files, or in a folder above them:

```blood
Package {
    name: "demo",
    ffi: Ffi { symbols: ["*"] },
}
```

Then export functions from a file such as `mix.blood`:

```blood
namespace demo.mix

@export("add_one")
pub fn add_one(x: u32) -> u32 { x + 1 }
```

The plugin writes `mix.blood.d.ts` and `mix.blood.wasm` next to the source each time Vite loads the file. Commit both. The first lets `tsc` work before the first build, and the second lets others build without Blood.

## Build without Blood

If Blood is not installed, for example on Vercel, Netlify or a teammate's computer, the plugin uses the committed `mix.blood.wasm`. There is nothing to configure.

If the Blood code changed after that file was built, the build stops and says so, so old code never ships unnoticed. Build once where Blood is installed and commit the new file. The check covers `.blood`, `.c` and `.h` files and `package.lock` in the package, or in the whole workspace if there is a `workspace.blood`.

## Use it in a web worker

Vite builds workers with their own plugin list, so add the plugin there too:

```ts
export default {
  plugins: [blood()],
  worker: { plugins: () => [blood()] },
};
```

## Types

| Blood | TypeScript |
|---|---|
| `u8` to `u32`, `i8` to `i32`, `f32`, `f64` | `number` |
| `u64`, `i64` | `bigint` |
| `bool` | `boolean` |
| `[u8]`, `[f32]`, `[u64]` and other number slices | the matching typed array |
| `mut [T]` | the same array, and writes come back to it |

- An integer that does not fit throws a `RangeError`.
- An array of another type throws a `TypeError`.
- If Blood stops on an error such as a bad index, the call throws. The module then restarts with fresh memory, so Blood globals are reset.
- Strings and structs are not supported. Encode text with `TextEncoder` and pass the bytes.
- Slices are copied into WebAssembly on each call, and `mut` slices are copied back. Do not pass overlapping arrays as two `mut` slices: the last copy wins.
- The WebAssembly is stored inside the JavaScript as base64, which makes it about a third larger before gzip.
- The module is compiled as soon as it is imported. Chrome refuses modules over 8 MB on the main thread, so import those in a worker.

## Try the demo

```sh
npm install
npm run demo
```

Run the tests with `npm test`.

## License

[MIT](LICENSE)
