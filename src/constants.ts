export const HF = 'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/';

export function imgProxy(file: string, w: number): string {
  return `https://images.higgs.ai/?default=1&output=webp&url=${encodeURIComponent(HF + file)}&w=${w}&q=85`;
}

export const ASSETS = {
  heroPoster: imgProxy('hf_20261203_110247_1c233d48-f978-443f-b68a-6f1085fb7098.png', 1920),
  clipA60: HF + 'hf_20261203_120117_9e31ff2f-d21c-4974-966e-41a3a6fb618a.mp4',
  clipB60: HF + 'hf_20261203_120121_343934eb-b6e7-448d-a3a3-c5ed272a4ce8.mp4',
  clipA25: HF + 'hf_20261203_110520_af03bfb7-b779-46ab-bf3a-d5153167e9cb.mp4',
  clipB25: HF + 'hf_20261203_110524_30f8b3f6-b9ee-47e6-8146-a3eef7d87e11.mp4',
  storyVideo: HF + 'hf_20261203_110526_347468cc-5a8d-4f36-b0c7-4fb8c9aaed48.mp4',
  storyPoster: imgProxy('hf_20261203_110405_4bf4c657-74df-4f8c-86a6-9b1183e7d58a.png', 1920),
  chunkSheet: imgProxy('hf_20261203_110558_92470c32-4ba7-4f45-a855-64eddfb0a0b8.png', 2048),
} as const;

export const COLORS = {
  ink: '#51372B',
  hero: '#DED5C4',
  white: '#F6F3EE',
  orbit: '#EEE8DC',
  dark: '#17130A',
  story: '#E7DFD2',
  cream: '#F3EEE6',
  bodyBrown: '#6a4f42',
  pillText: '#1d150c',
} as const;

export interface FlavourSpec {
  key: string;
  name: string;
  description: string;
  descriptionId: string;
  glow: string;
  ink: string;
  still: string;
  glb: string;
  price: number;
}

export const FLAVOURS: FlavourSpec[] = [
  {
    key: 'classic',
    name: 'Classic',
    description: 'Fresh coconut milk and eggs, stirred until silky.',
    descriptionId: 'Santan segar dan telur kampung, diaduk hingga lembut.',
    glow: '#E0A85C',
    ink: '#EBBE7C',
    still: imgProxy('hf_20261203_110237_514d350d-72c2-4c09-b697-63160b8fc6ba.png', 2048),
    glb: 'https://cdn.jsdelivr.net/gh/MahumSamar/kalapa-jars@v1/jar-classic.glb',
    price: 14,
  },
  {
    key: 'pandan',
    name: 'Pandan',
    description: 'Fresh pandan leaves, stirred in for a soft green perfume.',
    descriptionId: 'Daun pandan segar, diaduk perlahan demi aroma hijau lembut.',
    glow: '#86BC52',
    ink: '#AED482',
    still: imgProxy('hf_20261203_110336_e75370a1-6d99-42d2-8c84-5f16706e4fc6.png', 2048),
    glb: 'https://cdn.jsdelivr.net/gh/MahumSamar/kalapa-jars@v1/jar-pandan.glb',
    price: 15,
  },
  {
    key: 'gula',
    name: 'Gula Melaka',
    description: 'Dark palm sugar, cooked low until deep and glossy.',
    descriptionId: 'Gula aren gelap, dimasak api kecil hingga pekat dan berkilau.',
    glow: '#B0612C',
    ink: '#D9965E',
    still: imgProxy('hf_20261203_110339_75748393-5e42-4030-bb7a-e4c741d7bae7.png', 2048),
    glb: 'https://cdn.jsdelivr.net/gh/MahumSamar/kalapa-jars@v1/jar-gula.glb',
    price: 15,
  },
  {
    key: 'coffee',
    name: 'Coffee',
    description: 'Slow-roasted kopi beans folded into silky kaya.',
    descriptionId: 'Biji kopi sangrai lambat berpadu lembut dalam kaya.',
    glow: '#8A5534',
    ink: '#CFA07A',
    still: imgProxy('hf_20261203_110344_3717fca4-7883-4254-a765-f263ae5e1b46.png', 2048),
    glb: 'https://cdn.jsdelivr.net/gh/MahumSamar/kalapa-jars@v1/jar-coffee.glb',
    price: 16,
  },
  {
    key: 'salted',
    name: 'Salted',
    description: 'A pinch of sea salt over fresh coconut cream.',
    descriptionId: 'Sejumput garam laut di atas krim kelapa segar.',
    glow: '#EDE3CC',
    ink: '#F4EDDF',
    still: imgProxy('hf_20261203_110347_e6edf1a7-d811-41e0-9d85-e25bee17ad39.png', 2048),
    glb: 'https://cdn.jsdelivr.net/gh/MahumSamar/kalapa-jars@v1/jar-salted.glb',
    price: 15,
  },
  {
    key: 'ube',
    name: 'Ube',
    description: 'Purple yam, cooked low until smooth and velvety.',
    descriptionId: 'Ubi ungu dimasak perlahan hingga halus dan lembut.',
    glow: '#8C4FD4',
    ink: '#BE92F2',
    still: imgProxy('hf_20261203_110350_c7bdb905-afa4-479f-bd4a-bdfa3784607a.png', 2048),
    glb: 'https://cdn.jsdelivr.net/gh/MahumSamar/kalapa-jars@v1/jar-ube.glb',
    price: 16,
  },
];

export interface ChunkSpec {
  crop: [number, number, number, number];
  pos: [number, number];
  rot: number;
}

export const CHUNKS: ChunkSpec[] = [
  { crop: [117, 395, 533, 556], pos: [-0.62, -0.6], rot: 14 },
  { crop: [775, 322, 513, 650], pos: [0.6, -0.62], rot: -22 },
  { crop: [1425, 439, 521, 518], pos: [0.98, 0.1], rot: 8 },
  { crop: [345, 1126, 556, 585], pos: [0.66, 0.66], rot: -12 },
  { crop: [1124, 1141, 565, 585], pos: [-0.7, 0.62], rot: 18 },
];

export interface CalloutSpec {
  text: string;
  textId: string;
  dotAfter: boolean;
  desktopPos: [number, number];
  mobilePos: [number, number];
}

export const CALLOUTS: CalloutSpec[] = [
  {
    text: 'Pandan-scented',
    textId: 'Harum daun pandan',
    dotAfter: true,
    desktopPos: [-1.14, -0.5],
    mobilePos: [-0.48, -1.32],
  },
  {
    text: 'No preservatives',
    textId: 'Tanpa pengawet',
    dotAfter: false,
    desktopPos: [1.05, -0.78],
    mobilePos: [0.52, -1.16],
  },
  {
    text: 'Fresh coconut milk',
    textId: 'Santan kelapa segar',
    dotAfter: true,
    desktopPos: [-1.12, 0.5],
    mobilePos: [-0.5, 1.2],
  },
  {
    text: 'Free-range eggs',
    textId: 'Telur ayam kampung',
    dotAfter: false,
    desktopPos: [1.13, 0.42],
    mobilePos: [0.5, 1.36],
  },
  {
    text: 'Four ingredients',
    textId: 'Empat bahan alami',
    dotAfter: false,
    desktopPos: [0.5, 1.02],
    mobilePos: [0, 1.56],
  },
];

export const SEG_DURATIONS = [1.2, 1.8, 1.6, 0.75, 0.75, 0.75, 0.75, 0.75, 2.0];
export const HERO_SPLIT = 0.66;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function seg(t: number, a: number, b: number): number {
  return clamp((t - a) / (b - a), 0, 1);
}

export function easeOutCubic(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

export function easeOutQuart(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u * u;
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function easeOutBack(t: number, s = 1.70158): number {
  const u = t - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixHex(hexA: string, hexB: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const r = Math.round(lerp(r1, r2, t));
  const g = Math.round(lerp(g1, g2, t));
  const b = Math.round(lerp(b1, b2, t));
  return `rgb(${r}, ${g}, ${b})`;
}

export function sampleTable(table: readonly number[], x: number): number {
  if (x <= 0) return table[0];
  const last = table.length - 1;
  if (x >= last) return table[last];
  const i = Math.floor(x);
  return lerp(table[i], table[i + 1], x - i);
}

export interface ViewportMetrics {
  VW: number;
  VH: number;
  U: number;
  uM: number;
  isMobile: boolean;
}

export function getViewportMetrics(): ViewportMetrics {
  const VW = window.innerWidth;
  const VH = window.innerHeight;
  const U = Math.min(VW / 1440, VH / 900);
  const uM = Math.min(VW / 390, VH / 844);
  const isMobile = VW < 820 && VH > VW;
  return { VW, VH, U, uM, isMobile };
}

export interface HeroFrameRect {
  s: number;
  dw: number;
  dh: number;
  dx: number;
  dy: number;
}

export function getHeroFrameRect(vp: ViewportMetrics): HeroFrameRect {
  const { VW, VH, isMobile } = vp;
  if (isMobile) {
    const s = Math.min(1.9 * VW, 1.15 * VH) / 1920;
    const dw = 1920 * s;
    const dh = 1080 * s;
    const dx = (VW - dw) / 2;
    const dy = 0.46 * VH - dh / 2;
    return { s, dw, dh, dx, dy };
  }
  const s = Math.max(VW / 1920, VH / 1080);
  const dw = 1920 * s;
  const dh = 1080 * s;
  const dx = (VW - dw) / 2;
  const dy = (VH - dh) / 2;
  return { s, dw, dh, dx, dy };
}