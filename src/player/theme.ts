import { useEffect } from "react";
import { useStore, current } from "./store";

export const THEMES = [
  { id: "midnight", name: "Midnight", bg: "#0c0c12", a: "#ff4f6d", b: "#ff8a5c" },
  { id: "aurora", name: "Aurora", bg: "#070b16", a: "#36e2c4", b: "#8b6cff" },
  { id: "sunset", name: "Sunset", bg: "#140c12", a: "#ff9248", b: "#ff4f8b" },
  { id: "oled", name: "OLED Black", bg: "#000000", a: "#ffffff", b: "#8a8a8a" },
  { id: "paper", name: "Paper (light)", bg: "#f6f5f2", a: "#e5304f", b: "#ff7a45" },
  { id: "dynamic", name: "Dynamic (album art)", bg: "linear-gradient(135deg,#3a1c71,#d76d77,#ffaf7b)", a: "#ffffff", b: "#ffd3a8" },
] as const;

type RGB = [number, number, number];

function rgbToHsl([r, g, b]: RGB): RGB {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function hslToRgb([h, s, l]: RGB): RGB {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const colorCache = new Map<string, { accent: RGB; accent2: RGB; bg: RGB }>();

/** Pick a vivid accent + a deep background from the cover (needs CORS-enabled image host). */
async function extract(url: string) {
  if (colorCache.has(url)) return colorCache.get(url)!;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = c.height = 24;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, 24, 24);
  const data = ctx.getImageData(0, 0, 24, 24).data;
  const buckets = new Map<number, { n: number; r: number; g: number; b: number; score: number }>();
  let ar = 0, ag = 0, ab = 0;
  for (let i = 0; i < data.length; i += 4) {
    const rgb: RGB = [data[i], data[i + 1], data[i + 2]];
    ar += rgb[0]; ag += rgb[1]; ab += rgb[2];
    const [h, s, l] = rgbToHsl(rgb);
    const key = Math.round(h * 18);
    const score = s * (1 - Math.abs(l - 0.55) * 1.6);
    const bkt = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0, score: 0 };
    bkt.n++; bkt.r += rgb[0]; bkt.g += rgb[1]; bkt.b += rgb[2]; bkt.score += Math.max(0, score);
    buckets.set(key, bkt);
  }
  const best = [...buckets.values()].sort((a, b) => b.score - a.score)[0];
  const px = data.length / 4;
  let accentHsl = best ? rgbToHsl([best.r / best.n, best.g / best.n, best.b / best.n]) : rgbToHsl([255, 79, 109]);
  accentHsl = [accentHsl[0], Math.max(0.55, accentHsl[1]), Math.min(0.68, Math.max(0.55, accentHsl[2]))];
  const accent = hslToRgb(accentHsl);
  const accent2 = hslToRgb([(accentHsl[0] + 0.08) % 1, accentHsl[1], Math.min(0.72, accentHsl[2] + 0.06)]);
  const avgHsl = rgbToHsl([ar / px, ag / px, ab / px]);
  const bg = hslToRgb([avgHsl[0], Math.min(0.45, avgHsl[1]), 0.085]);
  const out = { accent, accent2, bg };
  colorCache.set(url, out);
  return out;
}

export function useThemeEffect() {
  const theme = useStore((s) => s.settings.theme);
  const reduce = useStore((s) => s.settings.reduceMotion);
  const thumb = useStore((s) => s.queue[s.index]?.thumbnail);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("reduce-motion", reduce);
  }, [theme, reduce]);
  useEffect(() => {
    if (theme !== "dynamic" || !thumb) return;
    const small = thumb.replace(/=w\d+-h\d+[^&?#]*/, "=w60-h60");
    let cancelled = false;
    extract(small).then(({ accent, accent2, bg }) => {
      if (cancelled) return;
      const st = document.documentElement.style;
      st.setProperty("--dyn-accent", accent.join(" "));
      st.setProperty("--dyn-accent-2", accent2.join(" "));
      st.setProperty("--dyn-bg", bg.join(" "));
      const lum = (0.299 * accent[0] + 0.587 * accent[1] + 0.114 * accent[2]) / 255;
      st.setProperty("--dyn-on", lum > 0.6 ? "10 10 14" : "255 255 255");
    }).catch(() => { /* image host without CORS: keep previous colors */ });
    return () => { cancelled = true; };
  }, [theme, thumb]);
}

export const currentThumb = () => current()?.thumbnail;
