export function mix(a: Uint8Array, b: Uint8Array, out: Uint8Array, amount: number): void {
  const n = Math.min(a.length, b.length, out.length);
  const keep = 256 - amount;
  for (let i = 0; i < n; i++) {
    out[i] = (a[i]! * keep + b[i]! * amount) >> 8;
  }
}
