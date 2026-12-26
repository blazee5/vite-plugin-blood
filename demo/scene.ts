type Look = {
  sky: [string, string, string];
  light: { x: number; y: number; r: number; color: string; glow: string };
  hills: string[];
  water: [string, string];
  stars: boolean;
  window: string;
};

const day: Look = {
  sky: ["#3f8fd2", "#a9d6ee", "#fbe9c6"],
  light: { x: 0.72, y: 0.2, r: 0.05, color: "#fffbe6", glow: "rgba(255,240,180,0.75)" },
  hills: ["#9dbfcf", "#6f9f9c", "#4a7f5c", "#2f5f3c"],
  water: ["#cfe6ea", "#3d86a8"],
  stars: false,
  window: "#5b3a2a",
};

const night: Look = {
  sky: ["#070b1f", "#1a2452", "#573f72"],
  light: { x: 0.28, y: 0.18, r: 0.035, color: "#f5f3e4", glow: "rgba(170,190,255,0.35)" },
  hills: ["#2c3160", "#1f2549", "#141a35", "#0a0f20"],
  water: ["#4a3f70", "#0a1030"],
  stars: true,
  window: "#ffc861",
};

function random(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

function draw(look: Look, w: number, h: number): Uint8Array {
  const canvas = new OffscreenCanvas(w, h);
  const c = canvas.getContext("2d")!;
  const next = random(7);
  const shore = h * 0.7;

  const sky = c.createLinearGradient(0, 0, 0, shore);
  look.sky.forEach((color, i) => sky.addColorStop(i / 2, color));
  c.fillStyle = sky;
  c.fillRect(0, 0, w, h);

  if (look.stars) {
    for (let i = 0; i < 260; i++) {
      c.fillStyle = `rgba(255,255,255,${0.25 + next() * 0.75})`;
      const size = 1 + next() * 1.8;
      c.fillRect(next() * w, next() * shore * 0.75, size, size);
    }
  }

  const { x, y, r, color, glow } = look.light;
  const halo = c.createRadialGradient(x * w, y * h, 0, x * w, y * h, r * w * 5);
  halo.addColorStop(0, glow);
  halo.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = halo;
  c.fillRect(0, 0, w, h);
  c.fillStyle = color;
  c.beginPath();
  c.arc(x * w, y * h, r * w, 0, Math.PI * 2);
  c.fill();

  look.hills.forEach((hill, i) => {
    const base = h * (0.42 + i * 0.075);
    const height = h * (0.17 - i * 0.03);
    c.fillStyle = hill;
    c.beginPath();
    c.moveTo(0, shore);
    for (let px = 0; px <= w; px += 3) {
      const t = px / w;
      const wave = Math.sin(t * (5 + i * 3) + i * 2.1) * 0.6 + Math.sin(t * (13 + i * 7) + i) * 0.28 + Math.sin(t * 41 + i * 5) * 0.06;
      c.lineTo(px, base - wave * height);
    }
    c.lineTo(w, shore);
    c.fill();
  });

  const water = c.createLinearGradient(0, shore, 0, h);
  water.addColorStop(0, look.water[0]);
  water.addColorStop(1, look.water[1]);
  c.fillStyle = water;
  c.fillRect(0, shore, w, h - shore);
  c.fillStyle = color;
  for (let i = 0; i < 70; i++) {
    const depth = i / 70;
    const width = w * (0.012 + depth * 0.05) * (0.4 + next());
    c.globalAlpha = 0.5 * (1 - depth);
    c.fillRect(x * w - width / 2 + (next() - 0.5) * w * 0.05 * depth, shore + 4 + depth * (h - shore), width, 2.5);
  }
  c.globalAlpha = 1;

  const hx = w * 0.52;
  const hy = shore + 2;
  const s = w * 0.05;
  c.fillStyle = look.hills[3]!;
  c.fillRect(hx, hy - s * 0.7, s * 1.3, s * 0.7);
  c.beginPath();
  c.moveTo(hx - s * 0.15, hy - s * 0.68);
  c.lineTo(hx + s * 0.65, hy - s * 1.25);
  c.lineTo(hx + s * 1.45, hy - s * 0.68);
  c.fill();
  c.fillStyle = look.window;
  c.fillRect(hx + s * 0.22, hy - s * 0.48, s * 0.26, s * 0.26);
  c.fillRect(hx + s * 0.8, hy - s * 0.48, s * 0.26, s * 0.26);

  return new Uint8Array(c.getImageData(0, 0, w, h).data.buffer);
}

export const drawDay = (w: number, h: number) => draw(day, w, h);
export const drawNight = (w: number, h: number) => draw(night, w, h);
