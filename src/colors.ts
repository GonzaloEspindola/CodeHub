import { useEffect, useRef, useState } from "react";

type Rgb = [number, number, number];

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, s, l];
}

function toRgb(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

function paint(rgb: Rgb): string {
  // Ni tan oscuro que parezca negro ni tan claro que encandile.
  const [h, s, l] = toHsl(rgb);
  return `rgb(${toRgb(h, Math.min(s, 0.85), Math.min(0.62, Math.max(0.42, l))).join(" ")})`;
}

export function fromHex(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return paint([n >> 16, (n >> 8) & 255, n & 255]);
}

/** El color que más se nota en un ícono, o null si es todo gris, blanco o negro. */
async function dominant(src: string): Promise<string | null> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  // Doce familias de tono; gana la que suma más saturación, y su color es el promedio.
  const hues = Array.from({ length: 12 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }));
  for (let i = 0; i < data.length; i += 4) {
    const rgb: Rgb = [data[i], data[i + 1], data[i + 2]];
    const [h, s, l] = toHsl(rgb);
    if (data[i + 3] < 128 || s < 0.25 || l < 0.12 || l > 0.92) continue;
    const slot = hues[Math.round(h / 30) % 12];
    slot.weight += s;
    slot.r += rgb[0] * s;
    slot.g += rgb[1] * s;
    slot.b += rgb[2] * s;
  }
  const top = hues.reduce((a, b) => (b.weight > a.weight ? b : a));
  return top.weight < 8 ? null : paint([top.r / top.weight, top.g / top.weight, top.b / top.weight]);
}

/** El color de cada ícono (por carpeta), calculado una sola vez. */
export function useIconColors(icons: Record<string, string | null>): Record<string, string | null> {
  const [colors, setColors] = useState<Record<string, string | null>>({});
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const [path, src] of Object.entries(icons)) {
      if (!src || seen.current.has(path)) continue;
      seen.current.add(path);
      dominant(src).then((c) => setColors((prev) => ({ ...prev, [path]: c })), () => {});
    }
  }, [icons]);
  return colors;
}
