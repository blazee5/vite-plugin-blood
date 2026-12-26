import { mix as mixBlood } from "./mix.blood";
import bloodSource from "./mix.blood?raw";
import { mix as mixScript } from "./mix.ts";
import scriptSource from "./mix.ts?raw";
import { drawDay, drawNight } from "./scene.ts";
import "./style.css";

const WIDTH = 1200;
const HEIGHT = 800;
const SAMPLES = 40;

type Mix = (a: Uint8Array, b: Uint8Array, out: Uint8Array, amount: number) => void;

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const day = drawDay(WIDTH, HEIGHT);
const night = drawNight(WIDTH, HEIGHT);

function side(id: string, mix: Mix) {
  const image = new ImageData(WIDTH, HEIGHT);
  const canvas = find<HTMLCanvasElement>(`#${id} canvas`);
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  return {
    mix,
    image,
    out: new Uint8Array(image.data.buffer),
    context: canvas.getContext("2d")!,
    label: find<HTMLElement>(`#${id} .time`),
    times: [] as number[],
  };
}

const script = side("script", mixScript);
const blood = side("blood", mixBlood);
const slider = find<HTMLInputElement>("#amount");
const verdict = find<HTMLElement>("#verdict");
let turn = 0;

function measure(amount: number) {
  const order = turn++ % 2 ? [script, blood] : [blood, script];
  for (const s of order) {
    const start = performance.now();
    s.mix(day, night, s.out, amount);
    s.times.push(performance.now() - start);
    if (s.times.length > SAMPLES) s.times.shift();
  }
}

const mean = (times: number[]) => times.reduce((sum, x) => sum + x, 0) / times.length;

function show() {
  for (const s of [script, blood]) {
    s.context.putImageData(s.image, 0, 0);
    s.label.textContent = `${mean(s.times).toFixed(2)} ms`;
  }
  const ratio = mean(script.times) / mean(blood.times);
  verdict.textContent = ratio >= 1 ? `Blood is ${ratio.toFixed(1)}× faster here` : `TypeScript is ${(1 / ratio).toFixed(1)}× faster here`;
}

let queued = false;
slider.addEventListener("input", () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    measure(slider.valueAsNumber);
    show();
  });
});

find("#script code").textContent = scriptSource.trim();
find("#blood code").textContent = bloodSource.trim();
for (let i = 0; i < SAMPLES * 2; i++) measure(slider.valueAsNumber);
show();
