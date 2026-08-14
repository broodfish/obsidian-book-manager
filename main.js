const {
  Plugin,
  Modal,
  Notice,
  Setting,
  PluginSettingTab,
  FuzzySuggestModal,
  ItemView,
  TFile,
  requestUrl,
  setIcon,
  normalizePath,
  Platform,
} = require("obsidian");

const DEFAULT_SETTINGS = {
  // Left blank on purpose — this points at the author's own private
  // novel-parsing backend for the "貼網址建書" (clip from URL) feature.
  // Fill in your own compatible deployment's URL/password in the plugin
  // settings if you have one; without it, that one feature just won't do
  // anything (everything else works fine). See README.
  apiBaseUrl: "",
  appPassword: "",
  booksFolder: "Bookshelf/Books",
  readingLogsFolder: "Bookshelf/Reading Logs",
  timeSlicesFolder: "Bookshelf/Time Slices",
  // Empty string = "use the plugin's original built-in accent colors",
  // i.e. no override — see applyAccentColor(). Book spine colors are a
  // completely separate pipeline (CoverCacheService/bookshelf-appearance.json)
  // and are never touched by this.
  accentColor: "",
};

const ACCENT_PRESETS = Object.freeze([
  { id: "warm", name: "暖色紙感", accent: "#c96a4a" },
  { id: "morandi", name: "莫蘭迪", accent: "#8a7c93" },
  { id: "contrast", name: "高對比", accent: "#1f6fd6" },
  { id: "original", name: "原始設計色", accent: "#e34b4f" },
]);

const BOOKSHELF_APPEARANCE = Object.freeze({
  path: "Bookshelf/bookshelf-appearance.json",
  version: 1,
  transformVersion: "oklab-display-v1",
  eventName: "book-manager:bookshelf-appearance-changed",
});
const DEFAULT_BOOKSHELF_APPEARANCE_PARAMS = Object.freeze({
  lightnessOffset: 0,
  chromaScale: 1,
  inkLightMaxLuminance: 0.28,
  spineBevel: 1,
  bookShadow: 1,
  textShadowOpacity: 0.32,
});
const BOOKSHELF_APPEARANCE_LIMITS = Object.freeze({
  lightnessOffset: [-0.1, 0.1, 0.01],
  chromaScale: [0.6, 1.4, 0.05],
  inkLightMaxLuminance: [0.16, 0.36, 0.01],
  spineBevel: [0, 1.5, 0.05],
  bookShadow: [0, 1.5, 0.05],
  textShadowOpacity: [0, 0.6, 0.02],
});

const VIEW_TYPE = "book-manager-panel";
const VIEW_TYPE_BOOKSHELF = "book-manager-bookshelf";
const VIEW_TYPE_STATS = "book-manager-stats";
const TIMER_CHANGED_EVENT = "book-manager:timer-changed";
const STATUSES = ["未開始", "進行中", "擱置", "放棄", "完成"];
const CLOSING_STATUSES = ["完成", "放棄"];
const COVER_CACHE = Object.freeze({
  schemaVersion: 2,
  pipelineVersion: "webp76-oklab-grid-v2",
  presentationVersion: "ink-visual-v5",
  root: "Bookshelf/Cover Cache/V2",
  assets: "Bookshelf/Cover Cache/V2/Assets",
  metadata: "Bookshelf/Cover Cache/V2/Metadata",
  index: "Bookshelf/Cover Cache/V2/index.json",
  legacyManifest: "Bookshelf/bookshelf-cache.json",
  maxWidth: 384,
  maxHeight: 576,
  analysisWidth: 48,
  analysisHeight: 72,
  quality: 0.76,
  retryQuality: 0.66,
  retryAboveBytes: 96 * 1024,
  maxInputBytes: 12 * 1024 * 1024,
  maxPixels: 16_000_000,
  missingMetadataGraceMs: 20 * 1000,
  missingAssetGraceMs: 10 * 60 * 1000,
  retryDelaysMs: [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000],
});

// ---------- generic helpers ----------

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    if (t) window.clearTimeout(t);
    t = window.setTimeout(() => fn(...args), ms);
  };
}

function normalizedAppearanceNumber(value, fallback, [minimum, maximum, step]) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(maximum, Math.max(minimum, value));
  return Number((Math.round(clamped / step) * step).toFixed(4));
}

function normalizeBookshelfAppearance(raw) {
  const compatible = raw?.version === BOOKSHELF_APPEARANCE.version &&
    raw?.transformVersion === BOOKSHELF_APPEARANCE.transformVersion;
  const source = compatible && raw?.params && typeof raw.params === "object" ? raw.params : {};
  const params = {};
  for (const [key, fallback] of Object.entries(DEFAULT_BOOKSHELF_APPEARANCE_PARAMS)) {
    params[key] = normalizedAppearanceNumber(
      source[key],
      fallback,
      BOOKSHELF_APPEARANCE_LIMITS[key],
    );
  }
  return {
    version: BOOKSHELF_APPEARANCE.version,
    transformVersion: BOOKSHELF_APPEARANCE.transformVersion,
    params,
    updatedAt: compatible && typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

function bookshelfAppearanceParamsEqual(left, right) {
  return Object.keys(DEFAULT_BOOKSHELF_APPEARANCE_PARAMS)
    .every((key) => left?.[key] === right?.[key]);
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function nowStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function nowStampForFilename() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatElapsed(startDate) {
  const totalSeconds = Math.max(0, Math.floor((Date.now() - startDate.getTime()) / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

// Seconds are optional so older notes written before this change (minute
// precision only, no `:ss`) keep parsing exactly as before — a missing
// seconds group is just treated as :00.
function parseDateTime(s) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s));
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
}

function sanitizeFilename(name) {
  const cleaned = String(name || "")
    .replace(/[\\/:*?"<>|[\]]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 150) || "untitled";
}

function yamlStr(s) {
  if (s === null || s === undefined || s === "") return '""';
  const escaped = String(s)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\s+/g, " ")
    .trim();
  return `"${escaped}"`;
}

function isInsideFolder(path, folder) {
  const normalizedPath = normalizePath(String(path || ""));
  const normalizedFolder = normalizePath(String(folder || ""));
  return !!normalizedFolder &&
    (normalizedPath === normalizedFolder || normalizedPath.startsWith(normalizedFolder + "/"));
}

function unwrapWikilink(value) {
  if (value && typeof value === "object" && value.path) return String(value.path);
  const raw = String(value || "").trim();
  const match = /^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/.exec(raw);
  return match ? match[1].trim() : raw;
}

function normalizedRemoteCover(source) {
  try {
    const url = new URL(source);
    const transient = new Set([
      "x-expires", "x-signature", "expires", "signature",
      "x-amz-signature", "x-amz-date", "x-amz-expires",
      "x-amz-credential", "x-amz-security-token",
    ]);
    for (const key of [...url.searchParams.keys()]) {
      if (transient.has(key.toLowerCase())) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.hash = "";
    return url.toString();
  } catch (_) {
    return String(source || "");
  }
}

function remoteCoverIdentity(source) {
  return `remote:${normalizedRemoteCover(source)}`;
}

function bytesView(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new TextEncoder().encode(String(value));
}

async function sha256Hex(value) {
  const bytes = bytesView(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function asciiAt(bytes, offset, length) {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function isValidWebP(value) {
  const bytes = bytesView(value);
  if (bytes.length < 20) return false;
  if (asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WEBP") return false;
  if (!["VP8 ", "VP8L", "VP8X"].includes(asciiAt(bytes, 12, 4))) return false;
  const riffSize = (
    bytes[4] |
    (bytes[5] << 8) |
    (bytes[6] << 16) |
    (bytes[7] << 24)
  ) >>> 0;
  return riffSize + 8 === bytes.length;
}

function detectImageMime(value, declared = "") {
  const bytes = bytesView(value);
  if (
    bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 &&
    bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d &&
    bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(asciiAt(bytes, 0, 6))) {
    return "image/gif";
  }
  if (isValidWebP(bytes)) return "image/webp";
  if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === "ftyp") {
    const brand = asciiAt(bytes, 8, 4);
    if (["avif", "avis"].includes(brand)) return "image/avif";
  }
  const prefix = new TextDecoder().decode(bytes.subarray(0, Math.min(1024, bytes.length)))
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(prefix)) return "image/svg+xml";
  const cleanDeclared = String(declared || "").split(";", 1)[0].trim().toLowerCase();
  if (["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/svg+xml"]
    .includes(cleanDeclared)) return cleanDeclared;
  return "";
}

function canvasBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("封面編碼失敗")),
      mime,
      quality,
    );
  });
}

function loadImageFromBytes(value, mime) {
  const bytes = bytesView(value);
  const blob = new Blob([bytes], { type: mime });
  const objectUrl = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const image = new Image();
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (error) {
        URL.revokeObjectURL(objectUrl);
        reject(error);
      } else {
        resolve({ image, objectUrl });
      }
    };
    const timer = window.setTimeout(() => finish(new Error("封面解碼逾時")), 20000);
    image.decoding = "async";
    image.onload = () => finish();
    image.onerror = () => finish(new Error("無法解碼封面圖片"));
    image.src = objectUrl;
  });
}

function srgbToLinear(value) {
  const channel = value / 255;
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value) {
  const channel = value <= 0.0031308
    ? 12.92 * value
    : 1.055 * Math.max(0, value) ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, channel)) * 255);
}

function rgbToOklab(r, g, b) {
  const red = srgbToLinear(r);
  const green = srgbToLinear(g);
  const blue = srgbToLinear(b);
  const l = 0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue;
  const m = 0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue;
  const s = 0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue;
  const lRoot = Math.cbrt(l);
  const mRoot = Math.cbrt(m);
  const sRoot = Math.cbrt(s);
  return [
    0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot,
    1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot,
    0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot,
  ];
}

function oklabToLinearRgb(L, a, b) {
  const lRoot = L + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = L - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = L - 0.0894841775 * a - 1.291485548 * b;
  const l = lRoot ** 3;
  const m = mRoot ** 3;
  const s = sRoot ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function quantizedSpineRgb(L, a, b) {
  let lightness = Math.round(Math.min(0.76, Math.max(0.32, L)) * 100) / 100;
  let chroma = Math.hypot(a, b);
  let hue = Math.atan2(b, a);
  if (chroma < 0.018) {
    chroma = 0;
    hue = 0;
  } else {
    chroma = Math.round(Math.min(0.16, chroma) / 0.005) * 0.005;
    const degrees = ((hue * 180 / Math.PI) + 360) % 360;
    hue = Math.round(degrees / 4) * 4 * Math.PI / 180;
  }
  for (let factor = 1; factor >= 0; factor -= 0.02) {
    const channels = oklabToLinearRgb(
      lightness,
      Math.cos(hue) * chroma * factor,
      Math.sin(hue) * chroma * factor,
    );
    if (channels.every((channel) => channel >= 0 && channel <= 1)) {
      return channels.map((channel) => linearToSrgb(channel));
    }
  }
  return [lightness, lightness, lightness].map((channel) => linearToSrgb(channel));
}

function rgbHex(rgb) {
  return `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

function tunedSpineRgb(baseRgb, rawParams = DEFAULT_BOOKSHELF_APPEARANCE_PARAMS) {
  const params = normalizeBookshelfAppearance({
    version: BOOKSHELF_APPEARANCE.version,
    transformVersion: BOOKSHELF_APPEARANCE.transformVersion,
    params: rawParams,
  }).params;
  const base = Array.isArray(baseRgb) ? baseRgb.map((value) => Number(value)) : [];
  if (base.length !== 3 || base.some((value) => !Number.isFinite(value))) return [82, 96, 72];
  if (params.lightnessOffset === 0 && params.chromaScale === 1) {
    return base.map((value) => Math.round(Math.min(255, Math.max(0, value))));
  }
  const [baseL, baseA, baseB] = rgbToOklab(...base);
  const lightness = Math.min(0.86, Math.max(0.24, baseL + params.lightnessOffset));
  const baseChroma = Math.hypot(baseA, baseB);
  const hue = Math.atan2(baseB, baseA);
  const chroma = baseChroma < 0.018 ? 0 : Math.min(0.2, baseChroma * params.chromaScale);
  for (let factor = 1; factor >= 0; factor -= 0.02) {
    const channels = oklabToLinearRgb(
      lightness,
      Math.cos(hue) * chroma * factor,
      Math.sin(hue) * chroma * factor,
    );
    if (channels.every((channel) => channel >= 0 && channel <= 1)) {
      return channels.map((channel) => linearToSrgb(channel));
    }
  }
  return [lightness, lightness, lightness].map((channel) => linearToSrgb(channel));
}

function relativeLuminanceFromRgb(rgb) {
  const channels = rgb.map((value) => srgbToLinear(value));
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function readableInk(rgb, inkLightMaxLuminance = DEFAULT_BOOKSHELF_APPEARANCE_PARAMS.inkLightMaxLuminance) {
  // A strict "highest contrast wins" split makes dark-looking reds and browns
  // use black ink. Bias the visual boundary toward white so the shelf reads as
  // dark spine/light type vs. light spine/dark type, without rapid flips near
  // the mathematical crossover point.
  const light = [255, 255, 255];
  const dark = [10, 21, 40];
  const background = relativeLuminanceFromRgb(rgb);
  return rgbHex(background <= inkLightMaxLuminance ? light : dark);
}

function rgbFromHex(value) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(value || ""));
  return match ? match.slice(1).map((channel) => parseInt(channel, 16)) : null;
}

function weightedLab(pixels, predicate, weightFor) {
  let total = 0;
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  for (const pixel of pixels) {
    if (!predicate(pixel)) continue;
    const weight = weightFor(pixel);
    if (!(weight > 0)) continue;
    total += weight;
    sumL += pixel.L * weight;
    sumA += pixel.a * weight;
    sumB += pixel.b * weight;
  }
  return total ? [sumL / total, sumA / total, sumB / total] : null;
}

async function analyzeEncodedCover(value) {
  const decoded = await loadImageFromBytes(value, "image/webp");
  let canvas = null;
  try {
    const { image } = decoded;
    const scale = Math.min(
      COVER_CACHE.analysisWidth / image.naturalWidth,
      COVER_CACHE.analysisHeight / image.naturalHeight,
    );
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("無法建立封面取樣畫布");
    context.clearRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height).data;
    const pixels = [];
    let alphaTotal = 0;
    let colorfulTotal = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      const alpha = data[offset + 3] / 255;
      if (alpha < 16 / 255) continue;
      const alphaWeight = alpha ** 1.5;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      const [L, a, labB] = rgbToOklab(r, g, b);
      const chroma = Math.hypot(a, labB);
      const colorful = chroma >= 0.025 && L >= 0.06 && L <= 0.96;
      const hue = (Math.atan2(labB, a) + Math.PI * 2) % (Math.PI * 2);
      const pixel = { r, g, b, L, a, b: labB, chroma, hue, alphaWeight, colorful };
      pixels.push(pixel);
      alphaTotal += alphaWeight;
      if (colorful) colorfulTotal += alphaWeight;
      sumR += r * alphaWeight;
      sumG += g * alphaWeight;
      sumB += b * alphaWeight;
    }
    if (!pixels.length || !alphaTotal) throw new Error("封面沒有可見像素");
    const averageRgb = [sumR, sumG, sumB].map((sum) => Math.round(sum / alphaTotal));
    const colorfulCoverage = colorfulTotal / alphaTotal;
    const useColorful = colorfulCoverage >= 0.08;
    const colorWeight = (pixel) => {
      const chromaWeight = 0.35 + 0.65 * Math.min(1, pixel.chroma / 0.16);
      const midToneWeight = 0.55 + 0.45 * (1 - Math.min(1, Math.abs(pixel.L - 0.55) / 0.49));
      return pixel.alphaWeight * chromaWeight * midToneWeight;
    };
    let representative = weightedLab(
      pixels,
      (pixel) => useColorful ? pixel.colorful : true,
      (pixel) => useColorful ? colorWeight(pixel) : pixel.alphaWeight,
    );
    if (!representative) representative = rgbToOklab(...averageRgb);

    if (useColorful && Math.hypot(representative[1], representative[2]) < 0.018) {
      const bins = Array(24).fill(0);
      for (const pixel of pixels) {
        if (!pixel.colorful) continue;
        const index = Math.floor(pixel.hue / (Math.PI * 2) * bins.length) % bins.length;
        bins[index] += colorWeight(pixel);
      }
      const smoothed = bins.map((weight, index) =>
        bins[(index + bins.length - 1) % bins.length] + weight * 2 + bins[(index + 1) % bins.length]);
      let best = 0;
      for (let index = 1; index < smoothed.length; index++) {
        if (smoothed[index] > smoothed[best]) best = index;
      }
      const targetHue = (best + 0.5) / bins.length * Math.PI * 2;
      const hueDistance = (left, right) => {
        const difference = Math.abs(left - right);
        return Math.min(difference, Math.PI * 2 - difference);
      };
      const hueAverage = weightedLab(
        pixels,
        (pixel) => pixel.colorful && hueDistance(pixel.hue, targetHue) <= Math.PI / 6,
        colorWeight,
      );
      if (hueAverage) representative = hueAverage;
    }

    const spineRgb = quantizedSpineRgb(...representative);
    return {
      averageRgb,
      representativeRgb: spineRgb,
      spineColor: rgbHex(spineRgb),
      spineInk: readableInk(spineRgb),
      colorfulCoverage: Math.round(colorfulCoverage * 1000) / 1000,
    };
  } finally {
    URL.revokeObjectURL(decoded.objectUrl);
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
}

async function optimizeCoverBytes(value, declaredMime = "") {
  const input = bytesView(value);
  if (!input.length || input.length > COVER_CACHE.maxInputBytes) {
    throw new Error("封面檔案過大或內容為空");
  }
  const mime = detectImageMime(input, declaredMime);
  if (!mime) throw new Error("下載內容不是支援的圖片格式");
  const decoded = await loadImageFromBytes(input, mime);
  let canvas = null;
  try {
    const { image } = decoded;
    if (!image.naturalWidth || !image.naturalHeight ||
        image.naturalWidth * image.naturalHeight > COVER_CACHE.maxPixels) {
      throw new Error("封面像素尺寸無效或過大");
    }
    const scale = Math.min(
      1,
      COVER_CACHE.maxWidth / image.naturalWidth,
      COVER_CACHE.maxHeight / image.naturalHeight,
    );
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error("無法建立封面轉檔畫布");
    context.clearRect(0, 0, width, height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);
    let blob = await canvasBlob(canvas, "image/webp", COVER_CACHE.quality);
    let output = await blob.arrayBuffer();
    if (output.byteLength > COVER_CACHE.retryAboveBytes) {
      blob = await canvasBlob(canvas, "image/webp", COVER_CACHE.retryQuality);
      output = await blob.arrayBuffer();
    }
    if (blob.type !== "image/webp" || !isValidWebP(output)) {
      const error = new Error("此裝置不支援可靠的 WebP 編碼；已保留既有封面");
      error.code = "WEBP_UNSUPPORTED";
      throw error;
    }
    const analysis = await analyzeEncodedCover(output);
    return {
      bytes: output,
      width,
      height,
      byteLength: output.byteLength,
      assetHash: await sha256Hex(output),
      ...analysis,
    };
  } finally {
    URL.revokeObjectURL(decoded.objectUrl);
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
}

/** Icon-only or icon+text button. */
function iconButton(parent, iconId, { text, title, cls } = {}) {
  const btn = parent.createEl("button", { cls: cls || "" });
  btn.type = "button";
  setIcon(btn, iconId);
  if (text) btn.createSpan({ text });
  if (title) {
    btn.setAttribute("title", title);
    if (!text) btn.setAttribute("aria-label", title);
  }
  return btn;
}

function sectionTitle(parent, iconId, text) {
  const el = parent.createEl("div", { cls: "bm-section-title" });
  const iconSpan = el.createSpan({ cls: "bm-section-icon" });
  setIcon(iconSpan, iconId);
  el.createSpan({ text });
  return el;
}

// ---------- modals ----------

class UrlInputModal extends Modal {
  constructor(app, onSubmit) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "貼小說網址建書" });

    const input = contentEl.createEl("input", { type: "text" });
    input.style.width = "100%";
    input.placeholder = "https://www.jjwxc.net/onebook.php?novelid=... 等";
    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        submit();
      }
    });

    const submit = () => {
      const value = input.value.trim();
      if (!value) return;
      this.close();
      this.onSubmit(value);
    };

    new Setting(contentEl).addButton((btn) =>
      btn.setButtonText("建立").setCta().onClick(submit),
    );

    window.setTimeout(() => input.focus(), 0);
  }

  onClose() {
    this.contentEl.empty();
  }
}

class FileSuggestModal extends FuzzySuggestModal {
  constructor(app, files, labelFn, onChoose) {
    super(app);
    this.files = files;
    this.labelFn = labelFn || ((f) => f.basename);
    this.onChoose = onChoose;
  }
  getItems() {
    return this.files;
  }
  getItemText(file) {
    return this.labelFn(file);
  }
  onChooseItem(file) {
    this.onChoose(file);
  }
}

class CancelTimerModal extends Modal {
  constructor(app, bookName, onConfirm) {
    super(app);
    this.bookName = bookName;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "取消這次計時？" });
    contentEl.createEl("p", {
      text: `這會刪除《${this.bookName}》目前進行中的時間段，不會保留這次閱讀時數。`,
    });

    new Setting(contentEl)
      .addButton((button) =>
        button
          .setButtonText("繼續計時")
          .onClick(() => this.close()),
      )
      .addButton((button) =>
        button
          .setButtonText("取消並刪除")
          .setWarning()
          .onClick(() => {
            this.close();
            void this.onConfirm();
          }),
      );
  }

  onClose() {
    this.contentEl.empty();
  }
}

class StatusUpdateModal extends Modal {
  constructor(app, current, onSubmit) {
    super(app);
    this.current = current; // { status, rate, review }
    this.onSubmit = onSubmit;
    this.chosenStatus = current.status || "";
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "更改閱讀狀態" });

    contentEl.createEl("div", { text: "狀態", cls: "setting-item-name" });
    const statusRow = contentEl.createEl("div");
    statusRow.style.display = "flex";
    statusRow.style.gap = "6px";
    statusRow.style.flexWrap = "wrap";
    statusRow.style.margin = "8px 0 16px";

    const buttons = {};
    STATUSES.forEach((s) => {
      const b = statusRow.createEl("button", { text: s });
      if (s === this.chosenStatus) b.addClass("mod-cta");
      b.addEventListener("click", () => {
        this.chosenStatus = s;
        Object.values(buttons).forEach((btn) => btn.removeClass("mod-cta"));
        b.addClass("mod-cta");
      });
      buttons[s] = b;
    });

    let rateValue = this.current.rate ?? "";
    new Setting(contentEl).setName("評分（非必填，0-5）").addText((text) => {
      text.inputEl.type = "number";
      text.inputEl.min = "0";
      text.inputEl.max = "5";
      text.inputEl.step = "0.5";
      text.setValue(
        rateValue === null || rateValue === undefined ? "" : String(rateValue),
      );
      text.onChange((v) => (rateValue = v));
    });

    let reviewValue = this.current.review ?? "";
    contentEl.createEl("div", {
      text: "心得（非必填）",
      cls: "setting-item-name",
    });
    const reviewArea = contentEl.createEl("textarea");
    reviewArea.style.width = "100%";
    reviewArea.rows = 5;
    reviewArea.value = reviewValue;
    reviewArea.addEventListener(
      "input",
      () => (reviewValue = reviewArea.value),
    );

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText("儲存")
        .setCta()
        .onClick(() => {
          this.close();
          this.onSubmit({
            status: this.chosenStatus,
            rate: rateValue === "" ? null : Number(rateValue),
            review: reviewValue,
          });
        }),
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}

// Second entry point for building a book note, alongside "貼網址建書" — for
// books whose original source page is gone and there's no URL left to
// parse. Submits the same bookData shape createBookNote() expects.
class ManualBookModal extends Modal {
  constructor(app, onSubmit) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "手動新增書籍" });

    const data = {
      title: "", author: "", type: "", platform: "",
      tags: "", wordCount: "", synopsis: "", cover: "", sourceUrl: "",
    };

    new Setting(contentEl).setName("標題").addText((text) => {
      text.inputEl.style.width = "100%";
      text.onChange((v) => (data.title = v));
      window.setTimeout(() => text.inputEl.focus(), 0);
    });
    new Setting(contentEl).setName("作者").addText((text) =>
      text.onChange((v) => (data.author = v)));
    new Setting(contentEl).setName("類型").addText((text) =>
      text.onChange((v) => (data.type = v)));
    new Setting(contentEl).setName("平台 / 來源").addText((text) =>
      text.onChange((v) => (data.platform = v)));
    new Setting(contentEl).setName("標籤（逗號分隔）").addText((text) =>
      text.onChange((v) => (data.tags = v)));
    new Setting(contentEl).setName("字數（非必填）").addText((text) => {
      text.inputEl.type = "number";
      text.onChange((v) => (data.wordCount = v));
    });

    let coverInput;
    const coverSetting = new Setting(contentEl).setName("封面（網址、留空使用預設圖，或從 vault 選圖）");
    coverSetting.addText((text) => {
      coverInput = text;
      text.inputEl.style.width = "100%";
      text.onChange((v) => (data.cover = v));
    });
    coverSetting.addButton((btn) =>
      btn.setButtonText("選擇本機圖片").onClick(() => {
        const imageFiles = this.app.vault.getFiles()
          .filter((f) => /\.(png|jpe?g|gif|webp|svg)$/i.test(f.extension || f.name));
        new FileSuggestModal(this.app, imageFiles, (f) => f.path, (file) => {
          data.cover = file.path;
          coverInput.setValue(file.path);
        }).open();
      }),
    );

    new Setting(contentEl).setName("來源網址（原出處已消失可留空）").addText((text) => {
      text.inputEl.style.width = "100%";
      text.onChange((v) => (data.sourceUrl = v));
    });

    contentEl.createEl("div", { text: "簡介（非必填）", cls: "setting-item-name" });
    const synopsisArea = contentEl.createEl("textarea");
    synopsisArea.style.width = "100%";
    synopsisArea.rows = 5;
    synopsisArea.addEventListener("input", () => (data.synopsis = synopsisArea.value));

    new Setting(contentEl).addButton((btn) =>
      btn.setButtonText("建立").setCta().onClick(() => {
        const title = data.title.trim();
        if (!title) {
          new Notice("請填寫標題");
          return;
        }
        this.close();
        this.onSubmit({
          title,
          author: data.author.trim(),
          type: data.type.trim(),
          platform: data.platform.trim(),
          tags: data.tags.split(",").map((t) => t.trim()).filter(Boolean),
          wordCount: data.wordCount ? Number(data.wordCount) : "",
          synopsis: data.synopsis.trim(),
          cover: data.cover.trim(),
          sourceUrl: data.sourceUrl.trim(),
        });
      }),
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ---------- versioned cover cache ----------

class CoverCacheService {
  constructor(plugin, statusEl) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.statusEl = statusEl;
    this.disposed = false;
    this.generation = new Map();
    this.pending = new Map();
    this.activePaths = new Set();
    this.activeCount = 0;
    this.concurrency = Platform.isMobile ? 1 : 2;
    this.bookTimers = new Map();
    this.bookKeys = new Map();
    this.bookDescriptors = new Map();
    this.localDependents = new Map();
    this.liveKeys = new Set();
    this.index = { version: COVER_CACHE.schemaVersion, entries: {} };
    this.indexPending = {};
    this.indexFlushTimer = null;
    this.indexWriteChain = Promise.resolve();
    this.folderPromise = null;
    this.legacyLoaded = false;
    this.legacyBooks = {};
    this.legacyByIdentity = new Map();
    this.reconcilePromise = null;
    this.reconcileTimer = null;
    this.reconcileOptions = { verify: false };
    this.lastSummary = null;
    // Device-local first-observed timestamps prevent old synced mtimes from
    // bypassing the arrival grace. They never enter shared cache metadata.
    this.missingAssetSince = new Map();
    this.missingMetadataSince = new Map();
    this.retryAttempts = new Map();
    this.selfWrites = new Map();
    this.cleanupPromise = null;
    this.cleanupDirty = false;
    this.mapRevision = 0;
  }

  async initialize() {
    await this.ensureFolders();
    await Promise.all([this.loadIndex(), this.loadLegacyManifest()]);
    if (this.disposed) return;
    // A cold start verifies the small optimized payload (currently only a
    // few MiB) so a truncated Sync transfer is detected automatically.
    await this.reconcileAll({ verify: true, notify: true });
  }

  dispose() {
    this.disposed = true;
    for (const timer of this.bookTimers.values()) window.clearTimeout(timer);
    this.bookTimers.clear();
    if (this.indexFlushTimer) window.clearTimeout(this.indexFlushTimer);
    if (this.reconcileTimer) window.clearTimeout(this.reconcileTimer);
    this.indexFlushTimer = null;
    this.reconcileTimer = null;
    for (const task of this.pending.values()) {
      task.waiters.forEach((resolve) => resolve({ status: "cancelled" }));
    }
    this.pending.clear();
    this.missingAssetSince.clear();
    this.missingMetadataSince.clear();
    this.retryAttempts.clear();
    this.selfWrites.clear();
    this.setStatus("");
  }

  markSelfWrite(path) {
    this.selfWrites.set(normalizePath(path), Date.now() + 3000);
  }

  isRecentSelfWrite(path) {
    const normalized = normalizePath(String(path || ""));
    const expires = this.selfWrites.get(normalized) || 0;
    if (expires <= Date.now()) {
      this.selfWrites.delete(normalized);
      return false;
    }
    return true;
  }

  setStatus(text) {
    if (!this.statusEl) return;
    this.statusEl.setText(text || "");
    this.statusEl.toggleClass("is-hidden", !text);
    if (text) this.statusEl.setAttribute("aria-label", text);
  }

  summaryText() {
    if (!this.lastSummary) return "啟動後會自動檢查；書櫃只讀取已完成的封面資產。";
    const { valid, total, bytes, failed, waiting } = this.lastSummary;
    const size = `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
    return `${valid}/${total} 張有效 WebP · ${size}` +
      `${waiting ? ` · ${waiting} 張等待同步` : ""}` +
      `${failed ? ` · ${failed} 張待重試` : ""}`;
  }

  isBookFile(file) {
    return file instanceof TFile && file.extension === "md" &&
      isInsideFolder(file.path, this.plugin.settings.booksFolder);
  }

  isCachePath(path) {
    return isInsideFolder(path, COVER_CACHE.root);
  }

  getBookFiles() {
    return this.app.vault.getMarkdownFiles().filter((file) => this.isBookFile(file));
  }

  async ensureFolders() {
    if (!this.folderPromise) {
      this.folderPromise = (async () => {
        for (const folder of [
          "Bookshelf/Cover Cache",
          COVER_CACHE.root,
          COVER_CACHE.assets,
          COVER_CACHE.metadata,
        ]) {
          if (await this.app.vault.adapter.exists(folder)) continue;
          try {
            await this.app.vault.createFolder(folder);
          } catch (error) {
            if (!await this.app.vault.adapter.exists(folder)) throw error;
          }
        }
      })();
    }
    return this.folderPromise;
  }

  async readJson(path) {
    try {
      if (!await this.app.vault.adapter.exists(path)) return null;
      return JSON.parse(await this.app.vault.adapter.read(path));
    } catch (error) {
      console.warn("book-manager: ignored invalid cover-cache metadata", path, error);
      return null;
    }
  }

  async writeText(path, content) {
    await this.ensureFolders();
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      try {
        if (await this.app.vault.cachedRead(file) === content) return false;
      } catch (_) {}
      this.markSelfWrite(path);
      await this.app.vault.modify(file, content);
      return true;
    }
    try {
      this.markSelfWrite(path);
      await this.app.vault.create(path, content);
    } catch (error) {
      const raced = this.app.vault.getAbstractFileByPath(path);
      if (!(raced instanceof TFile)) throw error;
      this.markSelfWrite(path);
      await this.app.vault.modify(raced, content);
    }
    return true;
  }

  async writeJson(path, value) {
    return this.writeText(path, JSON.stringify(value, null, 2));
  }

  descriptorForBook(file, suppliedCache = null) {
    if (!(file instanceof TFile)) return null;
    const cache = suppliedCache || this.app.metadataCache.getFileCache(file);
    const frontmatter = cache?.frontmatter || {};
    const rawValue = frontmatter["封面"];
    const raw = unwrapWikilink(rawValue);
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) {
      return {
        kind: "remote",
        source: raw,
        identity: remoteCoverIdentity(raw),
      };
    }
    const frontmatterLink = cache?.frontmatterLinks?.find((link) => link.key === "封面");
    const linkPath = normalizePath(frontmatterLink?.link || raw);
    if (!linkPath) return null;
    if (linkPath.toLowerCase().endsWith("attachments/default-book-cover.svg") ||
        linkPath.toLowerCase().endsWith("default-book-cover.svg")) {
      return { kind: "default", source: linkPath, identity: "default-cover" };
    }
    const linked = this.app.metadataCache.getFirstLinkpathDest(linkPath, file.path);
    const localPath = linked instanceof TFile ? linked.path : linkPath;
    return {
      kind: "local",
      source: linkPath,
      localPath,
      identity: `vault:${normalizePath(localPath)}`,
    };
  }

  async sourceKey(descriptor) {
    if (!descriptor?.identity) return "";
    return (await sha256Hex(descriptor.identity)).slice(0, 32);
  }

  metadataPath(key) {
    return `${COVER_CACHE.metadata}/${key}.json`;
  }

  compactIndexEntry(meta) {
    return {
      version: COVER_CACHE.schemaVersion,
      key: meta.key,
      asset: meta.asset,
      assetHash: meta.assetHash,
      width: meta.width,
      height: meta.height,
      byteLength: meta.byteLength,
      averageRgb: meta.averageRgb,
      representativeRgb: meta.representativeRgb,
      spineColor: meta.spineColor,
      spineInk: meta.spineInk,
      renderProfile: meta.renderProfile,
      colorfulCoverage: meta.colorfulCoverage,
      pipelineVersion: meta.pipelineVersion,
      updated: meta.updated,
    };
  }

  async loadIndex() {
    const saved = await this.readJson(COVER_CACHE.index);
    if (saved?.version === COVER_CACHE.schemaVersion && saved.entries &&
        typeof saved.entries === "object") {
      this.index = saved;
    }
  }

  queueIndex(meta) {
    if (this.disposed) return;
    const entry = this.compactIndexEntry(meta);
    const current = this.index.entries?.[meta.key];
    if (current && JSON.stringify(current) === JSON.stringify(entry)) return;
    if (!this.index.entries) this.index.entries = {};
    // Keep this runtime coherent immediately. The synced index is only a
    // derived last-good snapshot; per-source sidecars remain authoritative.
    this.index.entries[meta.key] = entry;
    this.indexPending[meta.key] = entry;
    if (!this.indexFlushTimer) {
      this.indexFlushTimer = window.setTimeout(() => {
        this.indexFlushTimer = null;
        void this.flushIndex();
      }, 700);
    }
  }

  async flushIndex() {
    if (this.disposed) return;
    if (this.indexFlushTimer) {
      window.clearTimeout(this.indexFlushTimer);
      this.indexFlushTimer = null;
    }
    const pending = this.indexPending;
    this.indexPending = {};
    if (!Object.keys(pending).length) return;
    this.indexWriteChain = this.indexWriteChain.then(async () => {
      const latest = await this.readJson(COVER_CACHE.index);
      const next = latest?.version === COVER_CACHE.schemaVersion && latest.entries
        ? latest
        : { version: COVER_CACHE.schemaVersion, entries: {} };
      let changed = false;
      for (const [key, entry] of Object.entries(pending)) {
        if (JSON.stringify(next.entries[key]) === JSON.stringify(entry)) continue;
        next.entries[key] = entry;
        changed = true;
      }
      if (changed) {
        next.pipelineVersion = COVER_CACHE.pipelineVersion;
        next.updated = new Date().toISOString();
        await this.writeJson(COVER_CACHE.index, next);
      }
      this.index = next;
    }).catch((error) => console.warn("book-manager: cover index write failed", error));
    await this.indexWriteChain;
  }

  async readMeta(key) {
    const meta = await this.readJson(this.metadataPath(key));
    return meta && typeof meta === "object" ? meta : null;
  }

  metaStructurallyValid(meta, key) {
    const rgbValid = (value) => Array.isArray(value) && value.length === 3 &&
      value.every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255);
    return !!meta && meta.version === COVER_CACHE.schemaVersion &&
      meta.pipelineVersion === COVER_CACHE.pipelineVersion && meta.key === key &&
      /^#[0-9a-f]{6}$/i.test(meta.spineColor || "") &&
      /^[0-9a-f]{64}$/i.test(meta.assetHash || "") &&
      rgbValid(meta.averageRgb) && rgbValid(meta.representativeRgb) &&
      Number.isInteger(meta.width) && meta.width > 0 && meta.width <= COVER_CACHE.maxWidth &&
      Number.isInteger(meta.height) && meta.height > 0 && meta.height <= COVER_CACHE.maxHeight &&
      Number.isInteger(meta.byteLength) && meta.byteLength > 0 &&
      isInsideFolder(meta.asset, COVER_CACHE.assets) &&
      meta.asset === `${COVER_CACHE.assets}/${meta.assetHash}.webp`;
  }

  assetFile(meta) {
    const file = meta?.asset && this.app.vault.getAbstractFileByPath(meta.asset);
    return file instanceof TFile ? file : null;
  }

  async metaUsable(meta, key) {
    return this.metaStructurallyValid(meta, key) && !!this.assetFile(meta);
  }

  async verifyMetaAsset(meta) {
    try {
      if (!await this.metaUsable(meta, meta?.key)) return false;
      const bytes = await this.app.vault.readBinary(this.assetFile(meta));
      return bytes.byteLength === meta.byteLength && isValidWebP(bytes) &&
        await sha256Hex(bytes) === meta.assetHash;
    } catch (_) {
      return false;
    }
  }

  async resolveForBook(file) {
    const descriptor = this.descriptorForBook(file);
    if (!descriptor || descriptor.kind === "default") return null;
    const key = await this.sourceKey(descriptor);
    // The source-keyed sidecar is canonical. The monolithic index is only a
    // last-good fallback because Sync can merge its whole-file writes out of
    // order across devices.
    let meta = await this.readMeta(key);
    if (!await this.metaUsable(meta, key)) meta = this.index.entries?.[key] || null;
    if (!await this.metaUsable(meta, key)) return null;
    const asset = this.assetFile(meta);
    return asset instanceof TFile
      ? { src: this.app.vault.getResourcePath(asset), meta }
      : null;
  }

  async loadLegacyManifest() {
    if (this.legacyLoaded) return;
    this.legacyLoaded = true;
    const saved = await this.readJson(COVER_CACHE.legacyManifest);
    if (saved?.books && typeof saved.books === "object") {
      this.legacyBooks = saved.books;
      for (const entry of Object.values(saved.books)) {
        if (!entry?.source || !entry?.cover) continue;
        const identity = /^https?:\/\//i.test(entry.source)
          ? remoteCoverIdentity(entry.source)
          : `vault:${normalizePath(unwrapWikilink(entry.source))}`;
        this.legacyByIdentity.set(identity, entry);
      }
    }
  }

  legacyEntryFor(file, descriptor) {
    const direct = this.legacyBooks[file.path];
    const directIdentity = direct?.source && /^https?:\/\//i.test(direct.source)
      ? remoteCoverIdentity(direct.source)
      : direct?.source ? `vault:${normalizePath(unwrapWikilink(direct.source))}` : "";
    if (direct?.cover && directIdentity === descriptor.identity) return direct;
    return this.legacyByIdentity.get(descriptor.identity) || null;
  }

  async responseMime(response) {
    const headers = response?.headers || {};
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === "content-type") return String(value || "");
    }
    return "";
  }

  async readCoverInput(file, descriptor) {
    await this.loadLegacyManifest();
    if (descriptor.kind === "local") {
      const linked = this.app.vault.getAbstractFileByPath(descriptor.localPath);
      if (!(linked instanceof TFile)) throw new Error("找不到本機封面來源");
      const bytes = await this.app.vault.readBinary(linked);
      const mime = detectImageMime(bytes);
      if (!mime) throw new Error("本機封面格式無法辨識");
      return { bytes, mime, origin: "vault" };
    }
    const legacy = this.legacyEntryFor(file, descriptor);
    if (legacy?.cover && await this.app.vault.adapter.exists(legacy.cover)) {
      const bytes = await this.app.vault.adapter.readBinary(legacy.cover);
      const mime = detectImageMime(bytes);
      if (mime) return { bytes, mime, origin: "legacy" };
    }
    if (descriptor.kind !== "remote") throw new Error("沒有可用的封面來源");
    let timeoutId = null;
    try {
      const timeout = new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => reject(new Error("下載封面逾時")), 20000);
      });
      const response = await Promise.race([
        requestUrl({ url: descriptor.source, throw: false }),
        timeout,
      ]);
      if (!response || response.status < 200 || response.status >= 300 || !response.arrayBuffer) {
        throw new Error(`封面下載失敗（HTTP ${response?.status || "?"}）`);
      }
      if (response.arrayBuffer.byteLength > COVER_CACHE.maxInputBytes) {
        throw new Error("遠端封面超過大小限制");
      }
      const mime = detectImageMime(response.arrayBuffer, await this.responseMime(response));
      if (!mime) throw new Error("遠端回應不是圖片");
      return { bytes: response.arrayBuffer, mime, origin: "remote" };
    } finally {
      if (timeoutId) window.clearTimeout(timeoutId);
    }
  }

  async writeAsset(path, value, expectedHash) {
    await this.ensureFolders();
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      try {
        const current = await this.app.vault.readBinary(existing);
        if (isValidWebP(current) && await sha256Hex(current) === expectedHash) return;
      } catch (_) {}
      this.markSelfWrite(path);
      await this.app.vault.modifyBinary(existing, value);
      return;
    }
    try {
      this.markSelfWrite(path);
      await this.app.vault.createBinary(path, value);
    } catch (error) {
      const raced = this.app.vault.getAbstractFileByPath(path);
      if (!(raced instanceof TFile)) throw error;
      const current = await this.app.vault.readBinary(raced);
      if (!isValidWebP(current) || await sha256Hex(current) !== expectedHash) {
        this.markSelfWrite(path);
        await this.app.vault.modifyBinary(raced, value);
      }
    }
  }

  async commitMeta(meta) {
    await this.writeJson(this.metadataPath(meta.key), meta);
    this.queueIndex(meta);
  }

  taskIsCurrent(path, generation) {
    return !this.disposed && this.generation.get(path) === generation;
  }

  normalizeMetaPresentation(meta) {
    // Existing color metadata stays byte-for-byte stable across devices.
    // Ink is recomputed by the reader; persist the new profile only when a
    // sidecar must already be rewritten to revive an actual reference.
    if (!meta?.orphanedAt) return meta;
    const rgb = rgbFromHex(meta.spineColor);
    const next = {
      ...meta,
      spineInk: rgb ? readableInk(rgb) : meta.spineInk,
      renderProfile: COVER_CACHE.presentationVersion,
    };
    delete next.orphanedAt;
    next.updated = new Date().toISOString();
    return next;
  }

  deferForMissingAsset(task, meta) {
    const now = Date.now();
    const previous = this.missingAssetSince.get(meta.key);
    const firstSeen = previous?.assetHash === meta.assetHash ? previous.since : now;
    this.missingAssetSince.set(meta.key, { assetHash: meta.assetHash, since: firstSeen });
    const remaining = COVER_CACHE.missingAssetGraceMs - (now - firstSeen);
    if (remaining <= 0) return false;
    this.scheduleBook(task.path, {
      verify: task.verify,
      delay: remaining + 500 + Math.floor(Math.random() * 1500),
    });
    return true;
  }

  deferForMissingMetadata(task, key) {
    const now = Date.now();
    const firstSeen = this.missingMetadataSince.get(key) || now;
    this.missingMetadataSince.set(key, firstSeen);
    const remaining = COVER_CACHE.missingMetadataGraceMs - (now - firstSeen);
    if (remaining <= 0) return false;
    this.scheduleBook(task.path, {
      verify: task.verify,
      delay: remaining + 250 + Math.floor(Math.random() * 750),
    });
    return true;
  }

  handleTaskResult(path, result) {
    if (["valid", "processed", "default"].includes(result?.status)) {
      this.retryAttempts.delete(path);
      if (result?.status === "processed") this.scheduleReconcile(1000);
      return;
    }
    if (result?.status !== "failed" || result?.code === "WEBP_UNSUPPORTED" || this.disposed) return;
    const attempt = this.retryAttempts.get(path) || 0;
    if (attempt >= COVER_CACHE.retryDelaysMs.length) return;
    this.retryAttempts.set(path, attempt + 1);
    this.scheduleBook(path, { delay: COVER_CACHE.retryDelaysMs[attempt] });
  }

  enqueueBook(fileOrPath, { verify = false } = {}) {
    const path = typeof fileOrPath === "string" ? fileOrPath : fileOrPath?.path;
    if (!path || this.disposed) return Promise.resolve({ status: "cancelled" });
    if (this.cleanupPromise) {
      this.cleanupDirty = true;
      return Promise.resolve({ status: "cleanup" });
    }
    const generation = (this.generation.get(path) || 0) + 1;
    this.generation.set(path, generation);
    return new Promise((resolve) => {
      const existing = this.pending.get(path);
      if (existing) {
        existing.verify ||= verify;
        existing.generation = generation;
        existing.waiters.push(resolve);
      } else {
        this.pending.set(path, {
          path,
          verify,
          generation,
          waiters: [resolve],
        });
      }
      this.pump();
    });
  }

  pump() {
    if (this.disposed) return;
    while (this.activeCount < this.concurrency) {
      let selected = null;
      for (const [path, task] of this.pending) {
        if (!this.activePaths.has(path)) {
          selected = [path, task];
          break;
        }
      }
      if (!selected) return;
      const [path, task] = selected;
      this.pending.delete(path);
      this.activePaths.add(path);
      this.activeCount++;
      void this.processTask(task)
        .catch((error) => {
          const message = error?.message || String(error);
          if (error?.code !== "WEBP_UNSUPPORTED") {
            console.warn("book-manager: cover optimization failed", path, message);
          }
          return { status: "failed", message, code: error?.code || "" };
        })
        .then((result) => {
          this.handleTaskResult(path, result);
          task.waiters.forEach((resolve) => resolve(result));
        })
        .finally(() => {
          this.activePaths.delete(path);
          this.activeCount--;
          this.pump();
        });
    }
  }

  async processTask(task) {
    await this.ensureFolders();
    if (!this.taskIsCurrent(task.path, task.generation)) return { status: "cancelled" };
    const file = this.app.vault.getAbstractFileByPath(task.path);
    if (!this.isBookFile(file)) return { status: "cancelled" };
    const descriptor = this.descriptorForBook(file);
    if (!descriptor || descriptor.kind === "default") return { status: "default" };
    const key = await this.sourceKey(descriptor);
    if (!this.taskIsCurrent(task.path, task.generation)) return { status: "cancelled" };
    let meta = await this.readMeta(key);
    if (!this.metaStructurallyValid(meta, key) && this.deferForMissingMetadata(task, key)) {
      // A synced note can arrive just before its tiny source sidecar. A brief
      // grace avoids two devices independently encoding the same new cover.
      return { status: "waiting-sync" };
    }
    const lastGood = this.index.entries?.[key] || null;
    const lastGoodUsable = task.verify
      ? await this.verifyMetaAsset(lastGood)
      : await this.metaUsable(lastGood, key);
    if (!this.metaStructurallyValid(meta, key) && lastGoodUsable) {
      // Index is allowed only as a verified local last-good fallback after
      // the canonical sidecar arrival grace expires.
      await this.commitMeta(lastGood);
      this.missingMetadataSince.delete(key);
      return { status: "valid", meta: lastGood };
    }
    if (this.metaStructurallyValid(meta, key) && !this.assetFile(meta) &&
        this.deferForMissingAsset(task, meta)) {
      // Sync commonly delivers the tiny sidecar before its binary. Preserve
      // that remote commit instead of downloading/re-encoding over it.
      this.queueIndex(this.normalizeMetaPresentation(meta));
      return { status: "waiting-sync", meta };
    }
    let usable = await this.metaUsable(meta, key);
    if (usable && task.verify) usable = await this.verifyMetaAsset(meta);
    if (usable && descriptor.kind === "local") {
      try {
        const sourceFile = this.app.vault.getAbstractFileByPath(descriptor.localPath);
        const sourceBytes = sourceFile instanceof TFile
          ? await this.app.vault.readBinary(sourceFile)
          : null;
        usable = !!sourceBytes && await sha256Hex(sourceBytes) === meta.sourceHash;
      } catch (_) {
        usable = false;
      }
    }
    if (usable) {
      this.missingAssetSince.delete(key);
      this.missingMetadataSince.delete(key);
      const presented = this.normalizeMetaPresentation(meta);
      if (presented !== meta) {
        meta = presented;
        await this.commitMeta(meta);
      } else {
        this.queueIndex(meta);
      }
      return { status: "valid", meta };
    }

    const input = await this.readCoverInput(file, descriptor);
    if (!this.taskIsCurrent(task.path, task.generation)) return { status: "cancelled" };
    const optimized = await optimizeCoverBytes(input.bytes, input.mime);
    if (!this.taskIsCurrent(task.path, task.generation)) return { status: "cancelled" };

    const latestFile = this.app.vault.getAbstractFileByPath(task.path);
    const latestDescriptor = this.descriptorForBook(latestFile);
    if (!latestDescriptor || await this.sourceKey(latestDescriptor) !== key) {
      return { status: "cancelled" };
    }
    const synced = await this.readMeta(key);
    const syncedUsable = task.verify
      ? await this.verifyMetaAsset(synced)
      : await this.metaUsable(synced, key);
    if (syncedUsable) {
      this.missingAssetSince.delete(key);
      this.missingMetadataSince.delete(key);
      const presented = this.normalizeMetaPresentation(synced);
      if (presented !== synced) await this.commitMeta(presented);
      else this.queueIndex(synced);
      return { status: "valid", meta: presented };
    }
    const assetPath = `${COVER_CACHE.assets}/${optimized.assetHash}.webp`;
    await this.writeAsset(assetPath, optimized.bytes, optimized.assetHash);
    if (!this.taskIsCurrent(task.path, task.generation)) return { status: "cancelled" };
    const nextMeta = {
      version: COVER_CACHE.schemaVersion,
      key,
      identity: descriptor.identity,
      asset: assetPath,
      assetHash: optimized.assetHash,
      sourceHash: await sha256Hex(input.bytes),
      sourceKind: descriptor.kind,
      width: optimized.width,
      height: optimized.height,
      byteLength: optimized.byteLength,
      averageRgb: optimized.averageRgb,
      representativeRgb: optimized.representativeRgb,
      spineColor: optimized.spineColor,
      spineInk: optimized.spineInk,
      renderProfile: COVER_CACHE.presentationVersion,
      colorfulCoverage: optimized.colorfulCoverage,
      pipelineVersion: COVER_CACHE.pipelineVersion,
      updated: new Date().toISOString(),
    };
    if (!this.taskIsCurrent(task.path, task.generation)) return { status: "cancelled" };
    await this.commitMeta(nextMeta);
    this.missingAssetSince.delete(key);
    this.missingMetadataSince.delete(key);
    return { status: "processed", meta: nextMeta, origin: input.origin };
  }

  removeLocalDependent(path, bookPath) {
    if (!path) return;
    const dependents = this.localDependents.get(path);
    if (!dependents) return;
    dependents.delete(bookPath);
    if (!dependents.size) this.localDependents.delete(path);
  }

  addLocalDependent(path, bookPath) {
    if (!path) return;
    if (!this.localDependents.has(path)) this.localDependents.set(path, new Set());
    this.localDependents.get(path).add(bookPath);
  }

  async setBookDescriptor(file, descriptor) {
    const path = file.path;
    const oldDescriptor = this.bookDescriptors.get(path);
    const oldKey = this.bookKeys.get(path) || "";
    if (oldDescriptor?.kind === "local") {
      this.removeLocalDependent(oldDescriptor.localPath, path);
    }
    if (!descriptor || descriptor.kind === "default") {
      this.bookDescriptors.delete(path);
      this.bookKeys.delete(path);
      this.liveKeys = new Set(this.bookKeys.values());
      if (oldKey) await this.markOrphan(oldKey);
      return "";
    }
    const key = await this.sourceKey(descriptor);
    this.bookDescriptors.set(path, descriptor);
    this.bookKeys.set(path, key);
    if (descriptor.kind === "local") this.addLocalDependent(descriptor.localPath, path);
    this.liveKeys = new Set(this.bookKeys.values());
    if (oldKey && oldKey !== key) await this.markOrphan(oldKey);
    return key;
  }

  async refreshLiveMaps(files = this.getBookFiles()) {
    const revision = this.mapRevision;
    const records = await Promise.all(files.map(async (file) => {
      const descriptor = this.descriptorForBook(file);
      if (!descriptor || descriptor.kind === "default") return { file, descriptor, key: "" };
      return { file, descriptor, key: await this.sourceKey(descriptor) };
    }));
    if (revision !== this.mapRevision) {
      this.scheduleReconcile(500);
      return records;
    }
    const bookKeys = new Map();
    const bookDescriptors = new Map();
    const localDependents = new Map();
    for (const { file, descriptor, key } of records) {
      if (!key) continue;
      bookKeys.set(file.path, key);
      bookDescriptors.set(file.path, descriptor);
      if (descriptor.kind === "local") {
        if (!localDependents.has(descriptor.localPath)) localDependents.set(descriptor.localPath, new Set());
        localDependents.get(descriptor.localPath).add(file.path);
      }
    }
    this.bookKeys = bookKeys;
    this.bookDescriptors = bookDescriptors;
    this.localDependents = localDependents;
    this.liveKeys = new Set(this.bookKeys.values());
    return records;
  }

  async syncBook(file, { verify = false } = {}) {
    if (!this.isBookFile(file) || this.disposed) return;
    const descriptor = this.descriptorForBook(file);
    const key = await this.setBookDescriptor(file, descriptor);
    this.liveKeys = new Set(this.bookKeys.values());
    if (key) void this.enqueueBook(file, { verify });
  }

  scheduleBook(fileOrPath, { verify = false, delay = 500 } = {}) {
    const path = typeof fileOrPath === "string" ? fileOrPath : fileOrPath?.path;
    if (!path || this.isCachePath(path) || this.disposed) return;
    if (this.cleanupPromise) {
      this.cleanupDirty = true;
      return;
    }
    const current = this.bookTimers.get(path);
    if (current) window.clearTimeout(current.timer);
    const options = {
      verify: current?.verify || verify,
    };
    const timer = window.setTimeout(() => {
      this.bookTimers.delete(path);
      const file = this.app.vault.getAbstractFileByPath(path);
      if (this.isBookFile(file)) {
        void this.syncBook(file, options);
      }
    }, delay);
    this.bookTimers.set(path, { timer, ...options });
  }

  scheduleReconcile(delay = 1200, { verify = false } = {}) {
    if (this.disposed) return;
    if (this.cleanupPromise) {
      this.cleanupDirty = true;
      this.reconcileOptions.verify ||= verify;
      return;
    }
    if (this.reconcileTimer) window.clearTimeout(this.reconcileTimer);
    this.reconcileOptions.verify ||= verify;
    this.reconcileTimer = window.setTimeout(() => {
      this.reconcileTimer = null;
      const options = this.reconcileOptions;
      this.reconcileOptions = { verify: false };
      void this.reconcileAll(options);
    }, delay);
  }

  async markOrphan(key) {
    if (!key || this.liveKeys.has(key)) return false;
    const meta = await this.readMeta(key);
    if (!this.metaStructurallyValid(meta, key) || meta.orphanedAt) return false;
    await this.writeJson(this.metadataPath(key), {
      ...meta,
      orphanedAt: new Date().toISOString(),
    });
    return true;
  }

  async removeBookPath(path, { mark = true, fallbackDescriptor = null } = {}) {
    this.generation.set(path, (this.generation.get(path) || 0) + 1);
    const pending = this.pending.get(path);
    if (pending) {
      this.pending.delete(path);
      pending.waiters.forEach((resolve) => resolve({ status: "cancelled" }));
    }
    const timer = this.bookTimers.get(path);
    if (timer) window.clearTimeout(timer.timer);
    this.bookTimers.delete(path);
    const descriptor = this.bookDescriptors.get(path);
    let key = this.bookKeys.get(path) || "";
    if (!key && fallbackDescriptor && fallbackDescriptor.kind !== "default") {
      key = await this.sourceKey(fallbackDescriptor);
    }
    if (descriptor?.kind === "local") this.removeLocalDependent(descriptor.localPath, path);
    this.bookDescriptors.delete(path);
    this.bookKeys.delete(path);
    this.liveKeys = new Set(this.bookKeys.values());
    if (mark && key) await this.markOrphan(key);
  }

  onMetadataChanged(file) {
    if (this.isBookFile(file)) {
      this.mapRevision++;
      this.scheduleBook(file);
    }
  }

  onMetadataDeleted(file, previousCache = null) {
    if (file?.path && isInsideFolder(file.path, this.plugin.settings.booksFolder)) {
      this.mapRevision++;
      const descriptor = previousCache ? this.descriptorForBook(file, previousCache) : null;
      void this.removeBookPath(file.path, { fallbackDescriptor: descriptor });
    }
  }

  onVaultCreate(file) {
    if (this.isCachePath(file?.path)) {
      if (!this.isRecentSelfWrite(file.path)) {
        this.scheduleReconcile(1200, { verify: true });
      }
      return;
    }
    if (this.isBookFile(file)) {
      this.mapRevision++;
      this.scheduleBook(file, { delay: 800 });
    }
  }

  onVaultModify(file) {
    if (!(file instanceof TFile)) return;
    if (this.isCachePath(file.path)) {
      if (!this.isRecentSelfWrite(file.path)) {
        this.scheduleReconcile(1200, { verify: true });
      }
      return;
    }
    if (this.isBookFile(file)) {
      this.mapRevision++;
      this.scheduleBook(file);
      return;
    }
    for (const bookPath of this.localDependents.get(file.path) || []) {
      this.scheduleBook(bookPath, { verify: true });
    }
  }

  onVaultDelete(file) {
    if (!file?.path) return;
    if (this.isCachePath(file.path)) {
      if (!this.isRecentSelfWrite(file.path)) this.scheduleReconcile(1200, { verify: true });
      return;
    }
    if (isInsideFolder(file.path, this.plugin.settings.booksFolder)) {
      this.mapRevision++;
      void this.removeBookPath(file.path);
      return;
    }
    const dependents = [...(this.localDependents.get(file.path) || [])];
    for (const bookPath of dependents) this.scheduleBook(bookPath, { verify: true, delay: 1000 });
  }

  onVaultRename(file, oldPath) {
    if (this.isCachePath(oldPath) || this.isCachePath(file?.path)) {
      if (!this.isRecentSelfWrite(oldPath) && !this.isRecentSelfWrite(file?.path)) {
        this.scheduleReconcile(1200, { verify: true });
      }
      return;
    }
    const oldWasBook = isInsideFolder(oldPath, this.plugin.settings.booksFolder);
    const newIsBook = this.isBookFile(file);
    if (oldWasBook || newIsBook) this.mapRevision++;
    if (oldWasBook) void this.removeBookPath(oldPath, { mark: !newIsBook });
    if (newIsBook) this.scheduleBook(file, { delay: 700 });
    if (!(file instanceof TFile) || this.localDependents.has(oldPath)) {
      this.scheduleReconcile(1000);
    }
  }

  async reconcileOrphans(expectedRevision) {
    // Deliberately manual-only. A synced vault has no authoritative signal
    // that its local book list is complete, so time-based background GC can
    // destroy files that belong to a device whose notes have not arrived yet.
    const metadataFiles = this.app.vault.getFiles().filter((file) =>
      file.extension === "json" && isInsideFolder(file.path, COVER_CACHE.metadata));
    let removedMetadata = 0;
    const candidateAssets = new Set();
    for (const file of metadataFiles) {
      if (expectedRevision !== this.mapRevision || this.cleanupDirty) {
        throw new Error("書籍狀態已變更，已停止後續清理");
      }
      const key = file.basename;
      if (this.liveKeys.has(key)) continue;
      const meta = await this.readJson(file.path);
      if (!meta?.orphanedAt) continue;
      if (meta.asset && isInsideFolder(meta.asset, COVER_CACHE.assets)) {
        candidateAssets.add(meta.asset);
      }
      this.markSelfWrite(file.path);
      await this.app.vault.delete(file);
      removedMetadata++;
    }
    const remainingMetadata = this.app.vault.getFiles().filter((file) =>
      file.extension === "json" && isInsideFolder(file.path, COVER_CACHE.metadata));
    const referencedAssets = new Set();
    const nextEntries = {};
    for (const file of remainingMetadata) {
      const meta = await this.readJson(file.path);
      if (meta?.asset && isInsideFolder(meta.asset, COVER_CACHE.assets)) referencedAssets.add(meta.asset);
      if (this.metaStructurallyValid(meta, file.basename)) {
        nextEntries[file.basename] = this.compactIndexEntry(meta);
      }
    }
    let removedAssets = 0;
    for (const path of candidateAssets) {
      if (expectedRevision !== this.mapRevision || this.cleanupDirty) {
        throw new Error("書籍狀態已變更，已停止後續清理");
      }
      if (referencedAssets.has(path)) continue;
      const asset = this.app.vault.getAbstractFileByPath(path);
      if (!(asset instanceof TFile) || !isInsideFolder(asset.path, COVER_CACHE.assets)) continue;
      this.markSelfWrite(asset.path);
      await this.app.vault.delete(asset);
      removedAssets++;
    }
    const nextIndex = {
      version: COVER_CACHE.schemaVersion,
      pipelineVersion: COVER_CACHE.pipelineVersion,
      updated: new Date().toISOString(),
      entries: nextEntries,
    };
    if (expectedRevision !== this.mapRevision || this.cleanupDirty) {
      throw new Error("書籍狀態已變更，已停止後續清理");
    }
    await this.writeJson(COVER_CACHE.index, nextIndex);
    this.index = nextIndex;
    this.indexPending = {};
    return { removedMetadata, removedAssets };
  }

  async cacheStats(total = this.bookKeys.size, failed = 0) {
    const assets = this.app.vault.getFiles().filter((file) =>
      file.extension === "webp" && isInsideFolder(file.path, COVER_CACHE.assets));
    const validKeys = new Set();
    for (const key of this.liveKeys) {
      if (await this.metaUsable(await this.readMeta(key), key)) validKeys.add(key);
    }
    return {
      valid: [...this.bookKeys.values()].filter((key) => validKeys.has(key)).length,
      total,
      bytes: assets.reduce((sum, file) => sum + file.stat.size, 0),
      failed,
    };
  }

  async reconcileAll({ verify = false, notify = false } = {}) {
    if (this.disposed) return null;
    if (this.cleanupPromise) {
      this.cleanupDirty = true;
      this.reconcileOptions.verify ||= verify;
      return this.lastSummary;
    }
    if (this.reconcilePromise) {
      await this.reconcilePromise;
      if (verify) return this.reconcileAll({ verify, notify });
      return this.lastSummary;
    }
    this.reconcilePromise = (async () => {
      await this.ensureFolders();
      await Promise.all([this.loadIndex(), this.loadLegacyManifest()]);
      const files = this.getBookFiles();
      const records = await this.refreshLiveMaps(files);
      const work = records.filter((record) => record.key);
      let done = 0;
      let processed = 0;
      let failed = 0;
      let waiting = 0;
      if (work.length) this.setStatus(`封面最佳化 0/${work.length}`);
      const results = await Promise.all(work.map(async ({ file }) => {
        const result = await this.enqueueBook(file, { verify });
        done++;
        if (result.status === "processed") processed++;
        if (result.status === "failed") failed++;
        if (result.status === "waiting-sync") waiting++;
        this.setStatus(`封面最佳化 ${done}/${work.length}`);
        if (done % 8 === 0) await new Promise((resolve) => window.setTimeout(resolve, 0));
        return result;
      }));
      await this.flushIndex();
      this.lastSummary = await this.cacheStats(work.length, failed);
      this.lastSummary.processed = processed;
      this.lastSummary.waiting = waiting;
      this.lastSummary.results = results;
      if (waiting) this.setStatus(`等待同步 ${waiting} 張封面`);
      else if (failed) this.setStatus(`封面待重試 ${failed} 張`);
      else this.setStatus(`封面完成 ${this.lastSummary.valid}/${work.length}`);
      window.setTimeout(() => {
        if (!this.disposed) this.setStatus("");
      }, 4500);
      if (notify && (processed || failed)) {
        const size = (this.lastSummary.bytes / 1024 / 1024).toFixed(2);
        new Notice(failed
          ? `封面快取：完成 ${this.lastSummary.valid}/${work.length}，${failed} 張稍後重試`
          : `封面快取已完成：${this.lastSummary.valid} 張 · ${size} MiB`);
      }
      return this.lastSummary;
    })().finally(() => {
      this.reconcilePromise = null;
    });
    return this.reconcilePromise;
  }

  async hasCompleteCoverage() {
    const revision = this.mapRevision;
    const files = this.getBookFiles();
    if (!files.length) return false;
    const records = await this.refreshLiveMaps(files);
    if (revision !== this.mapRevision) return false;
    for (const { key } of records) {
      if (key && !await this.verifyMetaAsset(await this.readMeta(key))) return false;
    }
    return revision === this.mapRevision;
  }

  async cleanupLegacy(expectedRevision) {
    if (expectedRevision !== this.mapRevision) throw new Error("書籍狀態已變更，已取消清理");
    await this.loadLegacyManifest();
    const paths = new Set(Object.values(this.legacyBooks)
      .map((entry) => entry?.cover)
      .filter((path) => path && isInsideFolder(path, "Bookshelf/Cover Cache") &&
        !isInsideFolder(path, COVER_CACHE.root)));
    let removed = 0;
    for (const path of paths) {
      if (expectedRevision !== this.mapRevision || this.cleanupDirty) {
        throw new Error("書籍狀態已變更，已停止後續清理");
      }
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) {
        this.markSelfWrite(file.path);
        await this.app.vault.delete(file);
        removed++;
      }
    }
    const manifest = this.app.vault.getAbstractFileByPath(COVER_CACHE.legacyManifest);
    if (manifest instanceof TFile) {
      if (expectedRevision !== this.mapRevision || this.cleanupDirty) {
        throw new Error("書籍狀態已變更，已停止後續清理");
      }
      this.markSelfWrite(manifest.path);
      await this.app.vault.delete(manifest);
    }
    this.legacyBooks = {};
    this.legacyByIdentity.clear();
    return removed;
  }

  async cleanupUnused({ includeLegacy = false } = {}) {
    if (this.cleanupPromise) return this.cleanupPromise;
    this.cleanupPromise = (async () => {
      this.cleanupDirty = false;
      if (this.reconcilePromise || this.activeCount || this.pending.size) {
        throw new Error("封面工作仍在進行，請完成後再清理");
      }
      if (this.bookTimers.size || this.reconcileTimer) {
        throw new Error("封面更新已排程，請完成後再清理");
      }
      const revision = this.mapRevision;
      if (!await this.hasCompleteCoverage() || revision !== this.mapRevision) {
        throw new Error("新版封面尚未全部驗證，沒有刪除任何檔案");
      }
      if (revision !== this.mapRevision || this.cleanupDirty) {
        throw new Error("書籍狀態已變更，沒有刪除任何檔案");
      }
      const legacy = includeLegacy ? await this.cleanupLegacy(revision) : 0;
      if (revision !== this.mapRevision || this.cleanupDirty) {
        throw new Error("書籍狀態已變更，已停止後續清理");
      }
      const unused = await this.reconcileOrphans(revision);
      this.lastSummary = await this.cacheStats(this.bookKeys.size, 0);
      return { ...unused, legacy };
    })().finally(() => {
      this.cleanupPromise = null;
      const dirty = this.cleanupDirty;
      this.cleanupDirty = false;
      if (dirty && !this.disposed) this.scheduleReconcile(250, { verify: true });
    });
    return this.cleanupPromise;
  }
}

// ---------- main plugin ----------

module.exports = class BookManagerPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.applyAccentColor();
    this._isUnloading = false;
    this.registerEvent(this.app.vault.on("create", (file) =>
      this.onBookshelfAppearanceFileEvent(file)));
    this.registerEvent(this.app.vault.on("modify", (file) =>
      this.onBookshelfAppearanceFileEvent(file)));
    this.registerEvent(this.app.vault.on("delete", (file) =>
      this.onBookshelfAppearanceFileEvent(file)));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) =>
      this.onBookshelfAppearanceFileEvent(file, oldPath)));
    await this.loadBookshelfAppearance();
    // In-flight guards against double-tap/rapid-click duplicate notes —
    // same idea as the existing open-timer check in cmdStartTimer, just
    // covering clip-url and new-reading-log too. Keyed by the thing being
    // created so unrelated actions (e.g. clipping two different URLs at
    // once) still work concurrently.
    this._clippingUrls = new Set();
    this._creatingLogForBook = new Set();
    this._cancellingTimeSlices = new Set();
    this._coverStatusEl = this.addStatusBarItem();
    this.coverCache = new CoverCacheService(this, this._coverStatusEl);
    this.addSettingTab(new BookManagerSettingTab(this.app, this));
    this.registerView(VIEW_TYPE, (leaf) => new BookManagerView(leaf, this));
    this.registerView(VIEW_TYPE_BOOKSHELF, (leaf) => new BookshelfView(leaf, this));
    this.registerView(VIEW_TYPE_STATS, (leaf) => new StatsView(leaf, this));
    this.registerMarkdownPostProcessor((el, ctx) =>
      this.renderBookNotePage(el, ctx),
    );
    this.registerMarkdownPostProcessor((el, ctx) =>
      this.renderReadingLogPage(el, ctx),
    );
    this.registerMarkdownPostProcessor((el, ctx) =>
      this.renderTimeSlicePage(el, ctx),
    );

    this.addCommand({
      id: "clip-novel-from-url",
      name: "貼小說網址建書",
      callback: () =>
        new UrlInputModal(this.app, (url) => this.clipUrl(url)).open(),
    });
    this.addCommand({
      id: "new-reading-log",
      name: "新增閱讀紀錄",
      callback: () => this.cmdNewReadingLog(),
    });
    this.addCommand({
      id: "new-book-manual",
      name: "手動新增書籍",
      callback: () => this.cmdNewBookManual(),
    });
    this.addCommand({
      id: "start-timer",
      name: "開始計時",
      callback: () => this.cmdStartTimer(),
    });
    this.addCommand({
      id: "stop-timer",
      name: "結束計時",
      callback: () => this.cmdStopTimer(),
    });
    this.addCommand({
      id: "update-reading-status",
      name: "更改閱讀狀態",
      callback: () => this.cmdUpdateStatus(),
    });
    this.addCommand({
      id: "open-book-manager-panel",
      name: "開啟書籍管理面板",
      callback: () => this.activateView(),
    });
    this.addCommand({
      id: "open-bookshelf",
      name: "開啟書櫃",
      callback: () => this.activateBookshelfView(),
    });
    this.addCommand({
      id: "open-reading-stats",
      name: "開啟閱讀統計",
      callback: () => this.activateStatsView(),
    });
    this.addCommand({
      id: "refresh-all-synopses",
      name: "重新抓取所有書籍簡介（修復換行遺失）",
      callback: () => this.refreshAllSynopses(),
    });
    this.addCommand({
      id: "check-cover-cache",
      name: "檢查並修復封面快取",
      callback: () => this.coverCache?.reconcileAll({ verify: true, notify: true }),
    });
    this.addCommand({
      id: "rebuild-cover-cache",
      name: "完整驗證封面快取與書脊顏色",
      callback: () => this.coverCache?.reconcileAll({ verify: true, notify: true }),
    });
    this.addCommand({
      id: "cleanup-cover-cache",
      name: "清理未使用與舊版封面快取",
      callback: async () => {
        const notice = new Notice("正在安全清理封面快取…", 0);
        try {
          const result = await this.coverCache?.cleanupUnused({ includeLegacy: true });
          notice.hide();
          new Notice(`已清理 ${result.removedAssets + result.legacy} 張封面與 ${result.removedMetadata} 筆資料`);
        } catch (error) {
          notice.hide();
          new Notice(error?.message || String(error));
        }
      },
    });

    this.addRibbonIcon("book-marked", "書籍管理面板", () => this.activateView());
    this.addRibbonIcon("shelving-unit", "開啟書櫃", () => this.activateBookshelfView());
    this.addRibbonIcon("bar-chart-3", "開啟閱讀統計", () => this.activateStatsView());

    const refresh = debounce(() => this.refreshPanels(), 300);
    const refreshUnlessCache = (file) => {
      if (!this.coverCache?.isCachePath(file?.path) && !this.isBookshelfAppearancePath(file?.path)) {
        refresh();
      }
    };
    this.registerEvent(this.app.metadataCache.on("changed", refreshUnlessCache));
    this.registerEvent(this.app.vault.on("create", refreshUnlessCache));
    this.registerEvent(this.app.vault.on("delete", refreshUnlessCache));
    this.registerEvent(this.app.vault.on("rename", refreshUnlessCache));

    this.app.workspace.onLayoutReady(() => {
      if (this._isUnloading || !this.coverCache) return;
      this.registerEvent(this.app.metadataCache.on("changed", (file) =>
        this.coverCache?.onMetadataChanged(file)));
      this.registerEvent(this.app.metadataCache.on("deleted", (file, previousCache) =>
        this.coverCache?.onMetadataDeleted(file, previousCache)));
      this.registerEvent(this.app.vault.on("create", (file) =>
        this.coverCache?.onVaultCreate(file)));
      this.registerEvent(this.app.vault.on("modify", (file) =>
        this.coverCache?.onVaultModify(file)));
      this.registerEvent(this.app.vault.on("delete", (file) =>
        this.coverCache?.onVaultDelete(file)));
      this.registerEvent(this.app.vault.on("rename", (file, oldPath) =>
        this.coverCache?.onVaultRename(file, oldPath)));
      void this.coverCache.initialize().catch((error) => {
        console.error("book-manager: cover cache initialization failed", error);
        new Notice(`封面快取啟動失敗：${error?.message || error}`);
      });
    });

  }

  onunload() {
    this._isUnloading = true;
    if (this._appearanceReloadTimer) window.clearTimeout(this._appearanceReloadTimer);
    this._appearanceReloadTimer = null;
    this.coverCache?.dispose();
    this.coverCache = null;
    for (const prop of ["--bm-accent", "--bm-accent-soft", "--bm-accent-text", "--bm-accent-hover"]) {
      document.body.style.removeProperty(prop);
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }

  // Derives --bm-accent(-soft/-text/-hover) from settings.accentColor using
  // the same OKLab helpers CoverCacheService already uses for spine colors,
  // and writes them on <body> so every plugin surface (bookshelf, stats,
  // detail pages, sidebar) picks them up. Book spine colors are untouched —
  // this only overrides the plugin's own UI chrome accent. Background/text
  // colors are deliberately left alone; they stay on Obsidian's own theme
  // variables.
  applyAccentColor() {
    const body = document.body;
    const hex = this.settings.accentColor;
    if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) {
      body.style.removeProperty("--bm-accent");
      body.style.removeProperty("--bm-accent-soft");
      body.style.removeProperty("--bm-accent-text");
      body.style.removeProperty("--bm-accent-hover");
      return;
    }
    const baseRgb = rgbFromHex(hex);
    const hoverRgb = tunedSpineRgb(baseRgb, { lightnessOffset: -0.06, chromaScale: 1 });
    const ink = readableInk(baseRgb, DEFAULT_BOOKSHELF_APPEARANCE_PARAMS.inkLightMaxLuminance);
    body.style.setProperty("--bm-accent", hex);
    body.style.setProperty("--bm-accent-soft", `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.1)`);
    body.style.setProperty("--bm-accent-text", ink);
    body.style.setProperty("--bm-accent-hover", rgbHex(hoverRgb));
  }

  isBookshelfAppearancePath(path) {
    return normalizePath(String(path || "")) === BOOKSHELF_APPEARANCE.path;
  }

  broadcastBookshelfAppearance() {
    window.dispatchEvent(new CustomEvent(BOOKSHELF_APPEARANCE.eventName, {
      detail: { profile: this.bookshelfAppearance },
    }));
  }

  async readBookshelfAppearanceFile() {
    let raw = null;
    try {
      if (await this.app.vault.adapter.exists(BOOKSHELF_APPEARANCE.path)) {
        raw = JSON.parse(await this.app.vault.adapter.read(BOOKSHELF_APPEARANCE.path));
      }
    } catch (error) {
      console.warn("book-manager: invalid bookshelf appearance; using defaults", error);
    }
    return normalizeBookshelfAppearance(raw);
  }

  async loadBookshelfAppearance({ broadcast = false } = {}) {
    this.bookshelfAppearance = await this.readBookshelfAppearanceFile();
    if (broadcast) this.broadcastBookshelfAppearance();
    return this.bookshelfAppearance;
  }

  async saveBookshelfAppearance(rawParams, { expectedUpdatedAt = "" } = {}) {
    const current = await this.readBookshelfAppearanceFile();
    if (current.updatedAt !== expectedUpdatedAt &&
        !bookshelfAppearanceParamsEqual(current.params, rawParams)) {
      this.bookshelfAppearance = current;
      this.broadcastBookshelfAppearance();
      const error = new Error("外觀設定已由其他裝置更新，已載入最新版本；請重新調整後再套用");
      error.code = "APPEARANCE_CONFLICT";
      throw error;
    }
    const profile = normalizeBookshelfAppearance({
      version: BOOKSHELF_APPEARANCE.version,
      transformVersion: BOOKSHELF_APPEARANCE.transformVersion,
      params: rawParams,
      updatedAt: new Date().toISOString(),
    });
    profile.updatedAt = new Date().toISOString();
    const content = `${JSON.stringify(profile, null, 2)}\n`;
    let file = this.app.vault.getAbstractFileByPath(BOOKSHELF_APPEARANCE.path);
    if (file instanceof TFile) {
      await this.app.vault.modify(file, content);
    } else {
      const folder = BOOKSHELF_APPEARANCE.path.split("/").slice(0, -1).join("/");
      if (!(await this.app.vault.adapter.exists(folder))) await this.app.vault.createFolder(folder);
      file = await this.app.vault.create(BOOKSHELF_APPEARANCE.path, content);
    }
    this.bookshelfAppearance = profile;
    this.broadcastBookshelfAppearance();
    return profile;
  }

  onBookshelfAppearanceFileEvent(file, oldPath = "") {
    if (!this.isBookshelfAppearancePath(file?.path) && !this.isBookshelfAppearancePath(oldPath)) return;
    if (this._appearanceReloadTimer) window.clearTimeout(this._appearanceReloadTimer);
    this._appearanceReloadTimer = window.setTimeout(() => {
      this._appearanceReloadTimer = null;
      if (!this._isUnloading) void this.loadBookshelfAppearance({ broadcast: true });
    }, 180);
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async activateBookshelfView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_BOOKSHELF)[0];
    if (!leaf) {
      leaf = workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE_BOOKSHELF, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async activateStatsView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_STATS)[0];
    if (!leaf) {
      leaf = workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE_STATS, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  refreshPanels() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof BookManagerView) leaf.view.render();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BOOKSHELF)) {
      if (leaf.view instanceof BookshelfView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_STATS)) {
      if (leaf.view instanceof StatsView) void leaf.view.refresh();
    }
  }

  // ---------- file helpers ----------

  filesInFolder(folder) {
    return this.app.vault
      .getMarkdownFiles()
      .filter((f) => f.parent && f.parent.path === folder)
      .sort((a, b) => a.basename.localeCompare(b.basename));
  }

  getBookFiles() {
    return this.filesInFolder(this.settings.booksFolder);
  }
  getReadingLogFiles() {
    return this.filesInFolder(this.settings.readingLogsFolder);
  }
  getTimeSliceFiles() {
    return this.filesInFolder(this.settings.timeSlicesFolder);
  }

  activeFileFrom(folder) {
    const f = this.app.workspace.getActiveFile();
    if (f && f.parent && f.parent.path === folder) return f;
    return null;
  }

  async ensureFolder(path) {
    const exists = await this.app.vault.adapter.exists(path);
    if (!exists) await this.app.vault.createFolder(path);
  }

  async uniquePath(folder, baseName, ext) {
    let fileName = `${baseName}.${ext}`;
    let i = 2;
    while (await this.app.vault.adapter.exists(`${folder}/${fileName}`)) {
      fileName = `${baseName} (${i}).${ext}`;
      i++;
    }
    return fileName;
  }

  /** Resolve a wikilink stored in frontmatter[key] on `file` to a TFile. */
  resolveLinkedFile(file, key) {
    const cache = this.app.metadataCache.getFileCache(file);
    if (!cache) return null;

    const fmLinks = cache.frontmatterLinks;
    if (fmLinks && fmLinks.length) {
      const hit = fmLinks.find((l) => l.key === key);
      if (hit)
        return this.app.metadataCache.getFirstLinkpathDest(hit.link, file.path);
    }

    const raw = cache.frontmatter && cache.frontmatter[key];
    if (typeof raw === "string") {
      const m = /\[\[([^\]|]+)/.exec(raw);
      if (m)
        return this.app.metadataCache.getFirstLinkpathDest(m[1], file.path);
    }
    return null;
  }

  async renderBookNotePage(el, ctx) {
    if (
      !ctx.sourcePath.startsWith(this.settings.booksFolder + "/") ||
      el.querySelector(":scope > .book-note-page")
    )
      return;
    const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) return;
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    };

    const page = make("article", "book-note-page");
    const hero = make("header", "book-note-hero");
    const cover = make("div", "book-note-cover");
    const coverValue = fm["封面"];
    let coverSrc = "";
    const cache = this.app.metadataCache.getFileCache(file);
    const coverLink = cache?.frontmatterLinks?.find((link) => link.key === "封面");
    const isDefaultCover = !!coverLink?.link?.endsWith(
      "Attachments/default-book-cover.svg",
    );
    if (coverLink) {
      const coverFile = this.app.metadataCache.getFirstLinkpathDest(
        coverLink.link,
        file.path,
      );
      if (coverFile) coverSrc = this.app.vault.getResourcePath(coverFile);
    } else if (typeof coverValue === "string" && /^https?:\/\//.test(coverValue)) {
      coverSrc = coverValue;
    }
    const optimizedCover = await this.coverCache?.resolveForBook(file);
    if (optimizedCover?.src) coverSrc = optimizedCover.src;
    const title = fm["標題"] || file.basename;
    if (coverSrc && !isDefaultCover) {
      const image = document.createElement("img");
      image.src = coverSrc;
      image.alt = title;
      image.addEventListener("error", () => {
        image.remove();
        cover.classList.add("is-default");
      });
      cover.appendChild(image);
    } else {
      cover.classList.add("is-default");
    }
    cover.appendChild(make("span", "book-note-cover-title", title));

    const intro = make("div", "book-note-intro");
    intro.appendChild(make("div", "book-note-kicker", "BOOK PROFILE"));
    intro.appendChild(make("h1", "book-note-title", title));
    intro.appendChild(
      make("div", "book-note-author", fm["作者"] || "作者未填"),
    );
    const facts = make("div", "book-note-facts");
    [
      ["類型", fm["類型"]],
      ["平台", fm["平台"]],
      ["篇幅", typeof fm["字數"] === "number" ? `${fm["字數"].toLocaleString()} 字` : ""],
    ].forEach(([label, value]) => {
      if (!value) return;
      const fact = make("div", "book-note-fact");
      fact.append(make("span", "book-note-fact-label", label), make("strong", "", value));
      facts.appendChild(fact);
    });
    intro.appendChild(facts);
    const tags = Array.isArray(fm["標籤"]) ? fm["標籤"] : [];
    if (tags.length) {
      const tagRow = make("div", "book-note-tags");
      tags.forEach((tag) => tagRow.appendChild(make("span", "book-note-tag", tag)));
      intro.appendChild(tagRow);
    }
    if (fm["連結"]) {
      const original = make("a", "book-note-original", "前往原文 ↗");
      original.href = fm["連結"];
      original.target = "_blank";
      original.rel = "noopener";
      intro.appendChild(original);
    }
    hero.append(cover, intro);
    page.appendChild(hero);

    const description = make("section", "book-note-section book-note-description");
    description.append(
      make("div", "book-note-section-kicker", "SYNOPSIS"),
      make("h2", "book-note-section-title", "內容簡介"),
      make("div", "book-note-prose", fm["簡介"] || "尚無簡介。"),
    );
    page.appendChild(description);

    const logs = this.getReadingLogFiles()
      .filter((log) => this.resolveLinkedFile(log, "書籍")?.path === file.path)
      .map((log) => ({
        file: log,
        fm: this.app.metadataCache.getFileCache(log)?.frontmatter || {},
      }))
      .sort((a, b) =>
        String(b.fm["開始時間"] || "").localeCompare(String(a.fm["開始時間"] || "")),
      );
    const history = make("section", "book-note-section book-note-history");
    const historyHead = make("div", "book-note-history-head");
    const historyTitle = make("div", "");
    historyTitle.append(
      make("div", "book-note-section-kicker", "READING HISTORY"),
      make("h2", "book-note-section-title", "閱讀紀錄"),
    );
    historyHead.append(historyTitle, make("span", "book-note-log-count", `${logs.length} 筆`));
    history.appendChild(historyHead);
    const logList = make("div", "book-note-log-list");
    if (!logs.length) {
      logList.appendChild(make("div", "book-note-empty", "尚無閱讀紀錄"));
    } else {
      logs.forEach(({ file: logFile, fm: log }) => {
        const card = make("button", "book-note-log-card");
        card.type = "button";
        const top = make("div", "book-note-log-top");
        const dates = log["結束時間"]
          ? `${log["開始時間"] || ""} → ${log["結束時間"]}`
          : log["開始時間"] || "日期未填";
        top.append(make("span", "book-note-log-date", dates), make("span", "book-note-log-status", log["狀態"] || ""));
        card.appendChild(top);
        if (typeof log["評分"] === "number")
          card.appendChild(make("div", "book-note-log-rating", `${"★".repeat(Math.floor(log["評分"]))}  ${log["評分"].toFixed(1)}`));
        if (log["心得"])
          card.appendChild(make("div", "book-note-log-review", log["心得"]));
        card.addEventListener("click", () =>
          this.app.workspace.openLinkText(logFile.path, file.path, false),
        );
        logList.appendChild(card);
      });
    }
    history.appendChild(logList);
    page.appendChild(history);
    el.prepend(page);
  }

  async renderReadingLogPage(el, ctx) {
    if (!ctx.sourcePath.startsWith(this.settings.readingLogsFolder + "/")) return;
    const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile) || el.querySelector(":scope > .reading-log-page")) return;
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    const bookFile = this.resolveLinkedFile(file, "書籍");
    const slices = this.getTimeSliceFiles()
      .filter((slice) => this.resolveLinkedFile(slice, "閱讀紀錄")?.path === file.path)
      .map((slice) => ({ file: slice, fm: this.app.metadataCache.getFileCache(slice)?.frontmatter || {} }))
      .sort((a, b) => String(a.fm["開始時間"] || "").localeCompare(String(b.fm["開始時間"] || "")));
    const minutesFor = (data) => { const start=parseDateTime(data["開始時間"]),end=parseDateTime(data["結束時間"]); return start&&end?Math.max(0,Math.round((end-start)/60000)):0; };
    const duration = (minutes) => minutes>=60?`${Math.floor(minutes/60)} 小時 ${minutes%60} 分`:`${minutes} 分鐘`;
    const total = slices.reduce((sum, slice) => sum + minutesFor(slice.fm), 0);
    const make = (tag, cls, text) => { const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined&&text!==null)node.textContent=String(text);return node; };
    const page = make("article", "reading-entry-page reading-log-page");
    const hero = make("header", "reading-log-hero"), heading=make("div","reading-log-heading"), headingText=make("div","");
    headingText.append(make("div","reading-entry-kicker","READING LOG"),make("h1","reading-entry-title",bookFile?.basename||file.basename));
    if(bookFile){const link=make("a","reading-entry-book","開啟書籍筆記");link.addEventListener("click",event=>{event.preventDefault();this.app.workspace.openLinkText(bookFile.path,file.path,false);});headingText.appendChild(link);}
    heading.append(headingText,make("span","reading-log-status",fm["狀態"]||"狀態未填"));hero.appendChild(heading);
    const metrics=make("div","reading-log-metrics");
    const metric=(label,value,extra="")=>{const node=make("div","reading-log-metric");node.append(make("span","reading-log-metric-label",label),make("strong",`reading-log-metric-value ${extra}`,value));return node;};
    const start=String(fm["開始時間"]||"").slice(0,10),end=String(fm["結束時間"]||"").slice(0,10);
    const periodMetric=metric("閱讀期間","");
    const periodValue=periodMetric.querySelector(".reading-log-metric-value");
    periodValue.classList.add("reading-log-period");
    periodValue.appendChild(make("span","reading-log-period-date",start||"尚未開始"));
    if(end){periodValue.appendChild(document.createElement("wbr"));periodValue.appendChild(make("span","reading-log-period-end",` → ${end}`));}
    metrics.append(periodMetric,metric("累計閱讀",total?duration(total):"尚無計時"),metric("閱讀次數",`${slices.length} 次`));
    if(typeof fm["評分"]==="number")metrics.append(metric("評分",`${"★".repeat(Math.floor(fm["評分"]))}  ${fm["評分"].toFixed(1)}`,"reading-log-rating"));
    hero.appendChild(metrics);page.appendChild(hero);
    const review=make("section","reading-entry-section");review.append(make("div","reading-entry-kicker","REVIEW"),make("h2","reading-entry-section-title","閱讀心得"),make("div",fm["心得"]?"reading-log-review":"reading-entry-empty",fm["心得"]||"尚未留下心得。"));page.appendChild(review);
    const sessionSection=make("section","reading-entry-section"),sessionHead=make("div","reading-entry-section-head"),sessionTitle=make("div","");sessionTitle.append(make("div","reading-entry-kicker","SESSIONS"),make("h2","reading-entry-section-title","閱讀時間段"));sessionHead.append(sessionTitle,make("span","reading-session-summary",`${slices.length} 次${total?` · ${duration(total)}`:""}`));sessionSection.appendChild(sessionHead);
    const list=make("div","reading-session-list");if(!slices.length)list.appendChild(make("div","reading-entry-empty","尚無閱讀時間段"));
    slices.forEach(({file:sliceFile,fm:data})=>{const startDate=parseDateTime(data["開始時間"]),endDate=parseDateTime(data["結束時間"]),row=make("button","reading-session-row");row.type="button";const clock=(date)=>date?`${pad(date.getHours())}:${pad(date.getMinutes())}`:"--:--";row.append(make("span","reading-session-date",String(data["開始時間"]||"").slice(0,10)),make("span","reading-session-time",`${clock(startDate)} → ${endDate?clock(endDate):"進行中"}`),make("span","reading-session-duration",endDate?duration(minutesFor(data)):"計時中"));row.addEventListener("click",()=>this.app.workspace.openLinkText(sliceFile.path,file.path,false));list.appendChild(row);});
    sessionSection.appendChild(list);page.appendChild(sessionSection);el.prepend(page);
  }

  async renderTimeSlicePage(el, ctx) {
    if (!ctx.sourcePath.startsWith(this.settings.timeSlicesFolder + "/")) return;
    const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile) || el.querySelector(":scope > .time-slice-page")) return;
    const fm=this.app.metadataCache.getFileCache(file)?.frontmatter||{},bookFile=this.resolveLinkedFile(file,"書籍"),logFile=this.resolveLinkedFile(file,"閱讀紀錄"),start=parseDateTime(fm["開始時間"]),end=parseDateTime(fm["結束時間"]);
    const make=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined&&text!==null)node.textContent=String(text);return node;};
    const clock=(date)=>date?`${pad(date.getHours())}:${pad(date.getMinutes())}`:"--:--",minutes=start&&end?Math.max(0,Math.round((end-start)/60000)):0,duration=minutes>=60?`${Math.floor(minutes/60)} 小時 ${minutes%60} 分`:`${minutes} 分鐘`;
    const page=make("article","reading-entry-page time-slice-page");page.append(make("div","reading-entry-kicker","READING SESSION"),make("h1","reading-entry-title",bookFile?.basename||file.basename));
    const card=make("section","time-slice-card");card.appendChild(make("div","time-slice-date",start?start.toLocaleDateString("zh-TW",{year:"numeric",month:"long",day:"numeric",weekday:"short"}):"日期未填"));const time=make("div","time-slice-clock");time.append(make("span","",clock(start)),make("span","time-slice-arrow","→"),make("span","",end?clock(end):"進行中"));card.append(time,make("div",end?"time-slice-duration":"time-slice-duration time-slice-open",end?duration:"閱讀計時進行中"));
    const links=make("div","time-slice-links");[[bookFile,"開啟書籍筆記 ↗"],[logFile,"開啟閱讀紀錄 ↗"]].forEach(([target,label])=>{if(!target)return;const link=make("a","time-slice-link",label);link.addEventListener("click",event=>{event.preventDefault();this.app.workspace.openLinkText(target.path,file.path,false);});links.appendChild(link);});card.appendChild(links);page.appendChild(card);el.prepend(page);
  }

  async pickBook(callback) {
    const active = this.activeFileFrom(this.settings.booksFolder);
    if (active) {
      callback(active);
      return;
    }
    const files = this.getBookFiles();
    if (files.length === 0) {
      new Notice(`${this.settings.booksFolder} 裡沒有書籍筆記`);
      return;
    }
    new FileSuggestModal(this.app, files, (f) => f.basename, callback).open();
  }

  async pickReadingLog(callback) {
    const active = this.activeFileFrom(this.settings.readingLogsFolder);
    if (active) {
      callback(active);
      return;
    }
    const files = this.getReadingLogFiles();
    if (files.length === 0) {
      new Notice(`${this.settings.readingLogsFolder} 裡沒有閱讀紀錄`);
      return;
    }
    new FileSuggestModal(this.app, files, (f) => f.basename, callback).open();
  }

  // ---------- web novel clipper ----------

  async authCookie() {
    if (!this.settings.appPassword) return null;
    const enc = new TextEncoder().encode(this.settings.appPassword);
    const digest = await crypto.subtle.digest("SHA-256", enc);
    const hex = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return `rs_auth=${hex}`;
  }

  // Shared by both the "貼網址建書" clip flow and the manual New Book modal —
  // whichever produced the data, file creation/naming/frontmatter-writing is
  // identical from here on. `bookData` fields map directly to frontmatter:
  // title/author/type/platform/tags/wordCount/synopsis/sourceUrl/cover.
  async createBookNote(bookData) {
    const folder = this.settings.booksFolder;
    await this.ensureFolder(folder);
    const base = sanitizeFilename(bookData.title);
    const fileName = await this.uniquePath(folder, base, "md");
    const path = `${folder}/${fileName}`;

    // Create with empty frontmatter, then let Obsidian's own YAML
    // serializer (via processFrontMatter) write the values. Unlike a
    // hand-built yamlStr() string, this correctly preserves embedded
    // newlines (e.g. in 簡介) using YAML block-literal style instead of
    // collapsing them into a single line.
    const file = await this.app.vault.create(path, "---\n---\n");
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm["標題"] = bookData.title || "";
      fm["創建時間"] = nowStr();
      fm["作者"] = bookData.author || "";
      fm["類型"] = bookData.type || "";
      fm["平台"] = bookData.platform || "";
      fm["標籤"] = Array.isArray(bookData.tags) ? bookData.tags : [];
      fm["字數"] = bookData.wordCount ?? "";
      fm["簡介"] = bookData.synopsis || "";
      // Covers a URL, a vault-relative path (wrapped as a wikilink), or
      // nothing at all — an empty/omitted cover falls back to the shared
      // default-cover wikilink, same as the clip flow always did.
      const cover = bookData.cover || "";
      fm["封面"] = /^https?:\/\//i.test(cover)
        ? cover
        : `[[${cover || "Attachments/default-book-cover.svg"}]]`;
      fm["連結"] = bookData.sourceUrl || "";
    });
    // Body stays empty — the book detail page is rendered natively by
    // renderBookNotePage() via registerMarkdownPostProcessor, not through a
    // dataviewjs `dv.view(...)` block. Appending that block here would make
    // this note depend on Dataview again and make the postprocessor bail
    // out (see the `source.includes(...)` guard in renderBookNotePage).

    const leaf = this.app.workspace.getLeaf(true);
    await leaf.openFile(file);
    await leaf.setViewState({
      type: "markdown",
      state: { file: file.path, mode: "preview" },
      active: true,
    });
    return file;
  }

  async createBookNoteFromClip(book, coverSource) {
    return this.createBookNote({
      title: book.title,
      author: book.author,
      type: book.categoryGuess,
      platform: book.platform,
      tags: book.tags,
      wordCount: book.wordCount,
      synopsis: book.synopsis,
      sourceUrl: book.sourceUrl,
      cover: coverSource,
    });
  }

  /**
   * Existing book notes were created before this fix and already have their
   * 簡介 flattened to a single line — that information can't be recovered
   * from the note itself. This re-parses each book's source URL (連結) via
   * the same API used when clipping, and rewrites just 簡介 using
   * processFrontMatter so the recovered text keeps its paragraph breaks.
   */
  async refreshAllSynopses() {
    if (!this.settings.appPassword) {
      new Notice("請先到外掛設定填入網站密碼");
      return;
    }
    const folder = this.settings.booksFolder;
    const files = this.app.vault
      .getFiles()
      .filter((f) => f.path.startsWith(folder + "/") && f.extension === "md");
    if (!files.length) {
      new Notice(`${folder} 裡沒有書籍筆記`);
      return;
    }

    const cookie = await this.authCookie();
    let ok = 0,
      fail = 0,
      skipped = 0;
    const notice = new Notice(`重新抓取簡介中… 0/${files.length}`, 0);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      notice.setMessage(`重新抓取簡介中… ${i + 1}/${files.length}`);
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
      const url = fm["連結"];
      if (!url) {
        skipped++;
        continue;
      }
      try {
        const res = await requestUrl({
          url: `${this.settings.apiBaseUrl}/api/parse`,
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ url }),
          throw: false,
        });
        if (res.status !== 200 || !res.json || !res.json.synopsis) {
          fail++;
          continue;
        }
        const synopsis = res.json.synopsis;
        await this.app.fileManager.processFrontMatter(file, (data) => {
          data["簡介"] = synopsis;
        });
        ok++;
      } catch (e) {
        console.error("book-manager: refresh synopsis failed", file.path, e);
        fail++;
      }
    }
    notice.hide();
    new Notice(`完成：更新 ${ok} 本，跳過（無連結）${skipped} 本，失敗 ${fail} 本`);
  }

  async clipUrl(url) {
    if (!this.settings.appPassword) {
      new Notice("請先到外掛設定填入網站密碼");
      return;
    }
    if (this._clippingUrls.has(url)) {
      new Notice("這個網址正在建立中，請稍候，避免重複建立筆記");
      return;
    }
    this._clippingUrls.add(url);

    const notice = new Notice("解析中…", 0);
    try {
      const cookie = await this.authCookie();
      const res = await requestUrl({
        url: `${this.settings.apiBaseUrl}/api/parse`,
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ url }),
        throw: false,
      });

      if (res.status !== 200) {
        const msg = (res.json && res.json.error) || `HTTP ${res.status}`;
        throw new Error(msg);
      }

      const book = res.json;
      notice.setMessage("建立筆記中…");
      const file = await this.createBookNoteFromClip(book, book.coverUrl || null);
      this.coverCache?.scheduleBook(file, { delay: 350 });

      notice.hide();
      new Notice(`已建立《${book.title}》；封面將在背景最佳化`);
    } catch (e) {
      notice.hide();
      new Notice(`解析失敗：${(e && e.message) || e}`);
      console.error("book-manager: clip failed", e);
    } finally {
      this._clippingUrls.delete(url);
    }
  }

  // ---------- reading log core actions ----------

  getOpenLogsForBook(bookFile) {
    return this.getReadingLogFiles().filter((f) => {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm || fm["結束時間"]) return false;
      const linked = this.resolveLinkedFile(f, "書籍");
      return linked && linked.path === bookFile.path;
    });
  }

  async createLogForBook(bookFile) {
    // Same double-tap/duplicate-note concern as cmdStartTimer's open-timer
    // check: an in-flight lock catches a second click landing before this
    // async call finishes, and the open-log check catches a second click
    // (or command re-run) landing *after* it finishes but for a book that
    // already has an unfinished reading log.
    if (this._creatingLogForBook.has(bookFile.path)) {
      new Notice("正在建立閱讀紀錄，請稍候，避免重複建立");
      return;
    }
    const openLogs = this.getOpenLogsForBook(bookFile);
    if (openLogs.length > 0) {
      new Notice(
        `《${bookFile.basename}》已經有一筆進行中的閱讀紀錄（${openLogs[0].basename}），請先結束或更新那筆，避免重複建立`,
      );
      return;
    }
    this._creatingLogForBook.add(bookFile.path);
    try {
      const folder = this.settings.readingLogsFolder;
      await this.ensureFolder(folder);
      const base = `${sanitizeFilename(bookFile.basename)} - ${todayStr()}`;
      const fileName = await this.uniquePath(folder, base, "md");

      // Body stays empty — rendered natively by renderReadingLogPage(), see
      // the note above createBookNoteFromClip()'s body handling.
      const content = [
        "---",
        `書籍: "[[${bookFile.basename}]]"`,
        `開始時間: "${nowStr()}"`,
        "結束時間:",
        `狀態: ${yamlStr("進行中")}`,
        "評分:",
        "心得:",
        "---",
        "",
      ].join("\n");

      const path = `${folder}/${fileName}`;
      const file = await this.app.vault.create(path, content);
      new Notice(`已新增《${bookFile.basename}》的閱讀紀錄`);
      const leaf = this.app.workspace.getLeaf(true);
      await leaf.openFile(file);
      await leaf.setViewState({
        type: "markdown",
        state: { file: file.path, mode: "preview" },
        active: true,
      });
    } finally {
      this._creatingLogForBook.delete(bookFile.path);
    }
  }

  async startTimerForLog(logFile) {
    const bookFile = this.resolveLinkedFile(logFile, "書籍");
    const bookName = bookFile ? bookFile.basename : logFile.basename;

    const folder = this.settings.timeSlicesFolder;
    await this.ensureFolder(folder);
    const base = `${sanitizeFilename(bookName)} - ${nowStampForFilename()}`;
    const fileName = await this.uniquePath(folder, base, "md");

      // Body stays empty — rendered natively by renderTimeSlicePage(), see
      // the note above createBookNoteFromClip()'s body handling.
      const content = [
      "---",
      bookFile ? `書籍: "[[${bookFile.basename}]]"` : "書籍:",
      `閱讀紀錄: "[[${logFile.basename}]]"`,
      `開始時間: "${nowStr()}"`,
      "結束時間:",
        "---",
        "",
    ].join("\n");

    const path = `${folder}/${fileName}`;
    await this.app.vault.create(path, content);
    new Notice(`開始計時：《${bookName}》`);
    window.dispatchEvent(new CustomEvent(TIMER_CHANGED_EVENT));
  }

  async stopTimerForSlice(file) {
    // Check freshness *inside* the processFrontMatter callback, not via
    // metadataCache beforehand — across-device sync can leave the panel
    // showing a slice as still "open" for a moment after another device
    // already stopped it. processFrontMatter re-reads the file right before
    // this callback runs, so this is the freshest data available. Without
    // this guard, stopping an already-ended slice would blindly overwrite
    // 結束時間 with `data["結束時間"] = nowStr()`, and if that overwrite
    // race-condition-merges with the other device's sync of the same
    // field, the two values can end up concatenated into one corrupt
    // string instead of either write cleanly winning.
    let alreadyEnded = null;
    let durationText = "";
    await this.app.fileManager.processFrontMatter(file, (data) => {
      if (data["結束時間"]) {
        alreadyEnded = data["結束時間"];
        return;
      }
      const start = parseDateTime(data["開始時間"]);
      const end = new Date();
      if (start) {
        const minutes = Math.max(0, Math.round((end - start) / 60000));
        const h = Math.floor(minutes / 60);
        const m = minutes % 60;
        durationText = h > 0 ? `${h} 小時 ${m} 分鐘` : `${m} 分鐘`;
      }
      data["結束時間"] = nowStr();
    });
    if (alreadyEnded !== null) {
      new Notice(
        `這筆計時其實已經結束過了（${alreadyEnded}），可能是其他裝置同步過來的，沒有覆蓋——請檢查《${file.basename}》內容是否正確。`,
        0,
      );
      return;
    }
    new Notice(`結束計時${durationText ? "：" + durationText : ""}`);
    window.dispatchEvent(new CustomEvent(TIMER_CHANGED_EVENT));
  }

  requestCancelTimerForSlice(file) {
    const bookFile = this.resolveLinkedFile(file, "書籍");
    const bookName = bookFile ? bookFile.basename : file.basename;
    new CancelTimerModal(this.app, bookName, () => this.cancelTimerForSlice(file)).open();
  }

  async cancelTimerForSlice(file) {
    if (this._cancellingTimeSlices.has(file.path)) return;
    this._cancellingTimeSlices.add(file.path);
    try {
      const current = this.app.vault.getAbstractFileByPath(file.path);
      if (!(current instanceof TFile)) {
        new Notice("這筆計時已不存在，可能已在其他裝置取消");
        return;
      }

      // Re-read through processFrontMatter immediately before trashing so a
      // timer stopped by another synced device is not deleted from a stale
      // panel card. The callback is intentionally read-only.
      let alreadyEnded = null;
      await this.app.fileManager.processFrontMatter(current, (data) => {
        if (data["結束時間"]) alreadyEnded = String(data["結束時間"]);
      });
      if (alreadyEnded !== null) {
        new Notice(`這筆計時已在 ${alreadyEnded} 結束，沒有刪除`);
        return;
      }

      await this.app.fileManager.trashFile(current);
      new Notice("已取消計時並移至垃圾桶");
      window.dispatchEvent(new CustomEvent(TIMER_CHANGED_EVENT));
    } catch (error) {
      console.error("book-manager: cancel timer failed", file.path, error);
      new Notice(`取消計時失敗：${error?.message || error}`);
    } finally {
      this._cancellingTimeSlices.delete(file.path);
    }
  }

  updateStatusForLog(logFile) {
    const fm = this.app.metadataCache.getFileCache(logFile)?.frontmatter || {};
    const current = {
      status: fm["狀態"] || "",
      rate: fm["評分"] ?? null,
      review: fm["心得"] || "",
    };

    new StatusUpdateModal(this.app, current, async (result) => {
      // Freshness check *inside* processFrontMatter, same idea as
      // stopTimerForSlice: `current` is a snapshot from when the modal
      // opened, but the file may have synced in a change from another
      // device while the modal sat open. processFrontMatter re-reads right
      // before this callback runs, so comparing against that live read
      // (not the stale snapshot) catches the race instead of silently
      // overwriting whatever the other device just wrote.
      let stale = false;
      await this.app.fileManager.processFrontMatter(logFile, (data) => {
        const live = {
          status: data["狀態"] || "",
          rate: data["評分"] ?? null,
          review: data["心得"] || "",
        };
        if (
          live.status !== current.status ||
          live.rate !== current.rate ||
          live.review !== current.review
        ) {
          stale = true;
          return;
        }
        if (result.status) data["狀態"] = result.status;
        if (result.rate !== null) data["評分"] = result.rate;
        if (result.review) data["心得"] = result.review;
        if (CLOSING_STATUSES.includes(result.status) && !data["結束時間"]) {
          data["結束時間"] = nowStr();
        }
      });
      if (stale) {
        new Notice(
          `《${logFile.basename}》在你編輯時已經被其他裝置同步更新過，這次修改沒有套用，避免覆蓋掉新的內容——請重新打開確認最新狀態`,
          0,
        );
        return;
      }
      new Notice(`已更新《${logFile.basename}》`);
    }).open();
  }

  // ---------- commands (pick a target first, then run the core action) ----------

  async cmdNewReadingLog() {
    await this.pickBook((bookFile) => this.createLogForBook(bookFile));
  }

  cmdNewBookManual() {
    new ManualBookModal(this.app, (bookData) => this.createBookNote(bookData)).open();
  }

  getOpenTimeSlices() {
    return this.getTimeSliceFiles().filter((f) => {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      return fm && fm["開始時間"] && !fm["結束時間"];
    });
  }

  async cmdStartTimer() {
    // Guards against double-tapping "開始計時": without this, a second tap
    // before the picker even closes would silently create a second,
    // overlapping Time Slice instead of reusing the one already running.
    const openSlices = this.getOpenTimeSlices();
    if (openSlices.length > 0) {
      const fm = this.app.metadataCache.getFileCache(openSlices[0])?.frontmatter || {};
      const bookFile = this.resolveLinkedFile(openSlices[0], "書籍");
      const bookName = bookFile ? bookFile.basename : openSlices[0].basename;
      new Notice(
        `《${bookName}》的計時已經在進行中（開始於 ${fm["開始時間"] || "?"}），請先「結束計時」再開始新的`,
      );
      return;
    }
    await this.pickReadingLog((logFile) => this.startTimerForLog(logFile));
  }

  async cmdStopTimer() {
    const openSlices = this.getOpenTimeSlices();

    if (openSlices.length === 0) {
      new Notice("沒有進行中的計時");
      return;
    }
    if (openSlices.length === 1) {
      await this.stopTimerForSlice(openSlices[0]);
      return;
    }
    new FileSuggestModal(
      this.app,
      openSlices,
      (f) => {
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter || {};
        return `${f.basename}（開始於 ${fm["開始時間"] || "?"}）`;
      },
      (f) => this.stopTimerForSlice(f),
    ).open();
  }

  async cmdUpdateStatus() {
    await this.pickReadingLog((logFile) => this.updateStatusForLog(logFile));
  }
};

// ---------- side panel ----------

class BookManagerView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    // slice path -> { el, start }, rebuilt each render(); a single shared
    // interval below ticks all of them instead of one setInterval per row.
    this.timerNodes = new Map();
  }

  getViewType() {
    return VIEW_TYPE;
  }
  getDisplayText() {
    return "書籍管理";
  }
  getIcon() {
    return "book-marked";
  }

  async onOpen() {
    this.render();
    this.registerInterval(window.setInterval(() => this.updateRunningTimerDisplays(), 1000));
  }

  updateRunningTimerDisplays() {
    for (const { el, start } of this.timerNodes.values()) {
      el.textContent = formatElapsed(start);
    }
  }

  render() {
    const root = this.contentEl;
    root.empty();
    root.addClass("bm-root");

    const app = this.plugin.app;

    const header = root.createEl("div", { cls: "bm-header" });
    const titleEl = header.createEl("div", { cls: "bm-title" });
    const titleIcon = titleEl.createSpan();
    setIcon(titleIcon, "book-marked");
    titleEl.createSpan({ text: "書籍管理" });

    const actions = root.createEl("div", { cls: "bm-actions" });
    iconButton(actions, "link", { text: "貼網址建書", cls: "bm-btn" }).addEventListener(
      "click",
      () => {
        new UrlInputModal(app, (url) => this.plugin.clipUrl(url)).open();
      },
    );
    iconButton(actions, "edit-3", { text: "手動新增書籍", cls: "bm-btn" }).addEventListener(
      "click",
      () => this.plugin.cmdNewBookManual(),
    );
    iconButton(actions, "plus", {
      text: "新增閱讀紀錄",
      cls: "bm-btn bm-btn-primary",
    }).addEventListener("click", () => this.plugin.cmdNewReadingLog());

    // ---- active timers ----
    const activeSlices = this.plugin.getTimeSliceFiles().filter((f) => {
      const fm = app.metadataCache.getFileCache(f)?.frontmatter;
      return fm && fm["開始時間"] && !fm["結束時間"];
    });

    sectionTitle(root, "timer", `進行中的計時（${activeSlices.length}）`);
    this.timerNodes.clear();
    if (activeSlices.length === 0) {
      root.createEl("div", { text: "目前沒有計時中", cls: "bm-empty" });
    } else {
      for (const slice of activeSlices) {
        const fm = app.metadataCache.getFileCache(slice)?.frontmatter || {};
        const bookFile = this.plugin.resolveLinkedFile(slice, "書籍");
        const start = parseDateTime(fm["開始時間"]);
        const card = root.createEl("div", { cls: "bm-timer-card" });

        const top = card.createEl("div", { cls: "bm-timer-top" });
        top.createEl("span", {
          text: bookFile ? bookFile.basename : slice.basename,
          cls: "bm-timer-title",
        });
        const timerActions = top.createEl("div", { cls: "bm-timer-actions" });
        iconButton(timerActions, "square", { title: "結束計時", cls: "bm-timer-control" }).addEventListener(
          "click",
          () => this.plugin.stopTimerForSlice(slice),
        );
        iconButton(timerActions, "trash-2", {
          title: "取消計時並刪除這筆時間段",
          cls: "bm-timer-control bm-timer-cancel",
        }).addEventListener("click", () => this.plugin.requestCancelTimerForSlice(slice));

        if (fm["開始時間"]) {
          card.createEl("div", {
            text: `${fm["開始時間"]} 開始`,
            cls: "bm-timer-meta",
          });
        }

        if (start) {
          const elapsedBlock = card.createEl("div", { cls: "bm-timer-elapsed" });
          elapsedBlock.createEl("span", { text: "已閱讀", cls: "bm-timer-elapsed-label" });
          const elapsedEl = elapsedBlock.createEl("span", {
            text: formatElapsed(start),
            cls: "bm-timer-elapsed-value",
          });
          this.timerNodes.set(slice.path, { el: elapsedEl, start });
        }
      }
    }

    // ---- open reading logs ----
    const openLogs = this.plugin.getReadingLogFiles().filter((f) => {
      const fm = app.metadataCache.getFileCache(f)?.frontmatter;
      return !fm || !fm["狀態"] || !["完成", "放棄"].includes(fm["狀態"]);
    });

    sectionTitle(root, "book-open", `進行中的書（${openLogs.length}）`);
    if (openLogs.length === 0) {
      root.createEl("div", { text: "沒有進行中的閱讀紀錄", cls: "bm-empty" });
    } else {
      for (const log of openLogs) {
        const fm = app.metadataCache.getFileCache(log)?.frontmatter || {};
        const bookFile = this.plugin.resolveLinkedFile(log, "書籍");
        const isTiming = activeSlices.some(
          (s) =>
            this.plugin.resolveLinkedFile(s, "閱讀紀錄")?.path === log.path,
        );

        const row = root.createEl("div", { cls: "bm-book-row" });
        row.createEl("div", {
          text: bookFile ? bookFile.basename : log.basename,
          cls: "bm-book-title",
        });

        const meta = row.createEl("div", { cls: "bm-book-meta" });
        meta.createEl("span", { text: fm["狀態"] || "未設定", cls: "bm-book-status" });

        const rowActions = meta.createEl("div", { cls: "bm-book-actions" });
        iconButton(rowActions, "external-link", {
          text: "開啟",
          title: "開啟筆記",
        }).addEventListener("click", () =>
          app.workspace.getLeaf(true).openFile(log),
        );

        if (!isTiming) {
          const playBtn = iconButton(rowActions, "play", { text: "開始", title: "開始計時" });
          playBtn.addEventListener("click", () => {
            // Disable immediately on click, synchronously — the panel only
            // re-renders (hiding this button) after a debounced refresh, so
            // a fast double-click can otherwise fire twice before that
            // refresh lands and create two overlapping Time Slices.
            if (playBtn.disabled) return;
            playBtn.disabled = true;
            this.plugin.startTimerForLog(log);
          });
        }

        iconButton(rowActions, "pencil", { text: "狀態", title: "更改狀態" }).addEventListener(
          "click",
          () => this.plugin.updateStatusForLog(log),
        );
      }
    }
  }

  async onClose() {}
}

// ---------- bookshelf ----------

// Shared data-scan helper: turn a list of TFiles into {file, fm} pairs.
// BookshelfView and StatsView both build on this instead of each re-reading
// vault.getMarkdownFiles()/metadataCache.getFileCache() separately.
function filesWithFrontmatter(app, files) {
  return files.map((file) => ({
    file,
    fm: app.metadataCache.getFileCache(file)?.frontmatter || {},
  }));
}

// ==============================
// Bookshelf helpers
// ==============================

const BOOKSHELF_PALETTE = [
  "#425b4a", "#536047", "#315b58", "#40546a", "#4e4968", "#65485c",
  "#70494a", "#695640", "#45545b", "#615849", "#526448", "#554a3f",
];

function bsText(value) {
  return value == null ? "" : String(value);
}
function bsValues(value) {
  return value == null ? [] : Array.isArray(value) ? value.map(bsText) : [bsText(value)];
}
function bsHashTitle(title) {
  let hash = 0;
  for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash;
}
function bsFormatCtime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function bsVaultResourcePath(app, path) {
  if (!path) return "";
  const file = app.vault.getAbstractFileByPath(path);
  return file ? app.vault.getResourcePath(file) : "";
}
function bsCoverIdentity(app, source, fromPath) {
  if (/^https?:\/\//i.test(source || "")) return remoteCoverIdentity(source);
  const cleaned = bsText(source).trim();
  if (!cleaned) return "";
  const file = app.metadataCache.getFirstLinkpathDest(cleaned, fromPath);
  return `vault:${normalizePath(file?.path || cleaned)}`;
}
function bsLegacyColor(sample) {
  if (!Array.isArray(sample) || sample.length < 3 || sample.some((value) => !Number.isFinite(value))) return null;
  const [r0, g0, b0] = sample;
  const maxByte = Math.max(r0, g0, b0), minByte = Math.min(r0, g0, b0);
  // A near-neutral 1x1 legacy sample shouldn't get blown up into a spurious
  // pink/green/yellow tint by amplifying tiny per-channel noise.
  if (maxByte - minByte <= 8) return null;
  let r = r0 / 255, g = g0 / 255, b = b0 / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  const d = max - min;
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  s = Math.min(0.6, s);
  l = Math.min(0.76, Math.max(0.32, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = l - c / 2;
  const rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] :
    h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return rgbHex(rgb.map((value) => (value + m) * 255));
}
async function bsLegacyManifest(plugin) {
  if (plugin._bsLegacyManifest) return plugin._bsLegacyManifest;
  let manifest = { books: {} };
  try {
    if (await plugin.app.vault.adapter.exists(COVER_CACHE.legacyManifest)) {
      const raw = JSON.parse(await plugin.app.vault.adapter.read(COVER_CACHE.legacyManifest));
      if (raw?.version === 1 && raw.books) manifest = raw;
    }
  } catch (_) { /* keep default empty manifest */ }
  plugin._bsLegacyManifest = manifest;
  return manifest;
}
async function bsLegacyEntryFor(plugin, file, coverValue) {
  const manifest = await bsLegacyManifest(plugin);
  const identity = bsCoverIdentity(plugin.app, coverValue, file.path);
  if (!identity) return null;
  const direct = manifest.books?.[file.path];
  if (direct && bsCoverIdentity(plugin.app, direct.source, file.path) === identity) return direct;
  for (const entry of Object.values(manifest.books || {})) {
    if (entry?.source && bsCoverIdentity(plugin.app, entry.source, file.path) === identity) return entry;
  }
  return null;
}

// Resolve a book's cover image + spine base color. The v2 WebP/OKLab cache
// (CoverCacheService) is canonical and already knows how to do this
// correctly — bookshelf is a pure read-only consumer of it, same as before.
// A handful of books that haven't been reconciled into v2 yet fall back to
// the legacy v1 manifest so their spines don't flash back to a plain
// palette color; this mirrors the fallback 書櫃.md always had.
async function bsResolveCover(plugin, file, coverValue) {
  const coverPath = unwrapWikilink(coverValue);
  const isDefaultCover = coverPath.toLowerCase().endsWith("default-book-cover.svg");
  if (!coverPath || isDefaultCover) {
    return { cover: "", coverFallback: "", isDefaultCover: true, baseColor: null, baseRgb: null };
  }
  const originalCover = /^https?:\/\//i.test(coverPath)
    ? coverPath
    : bsVaultResourcePath(plugin.app, plugin.app.metadataCache.getFirstLinkpathDest(coverPath, file.path)?.path || "");
  const resolved = plugin.coverCache
    ? await plugin.coverCache.resolveForBook(file).catch(() => null)
    : null;
  if (resolved) {
    return {
      cover: resolved.src,
      coverFallback: originalCover && originalCover !== resolved.src ? originalCover : "",
      isDefaultCover: false,
      baseColor: resolved.meta?.spineColor || null,
      baseRgb: resolved.meta?.representativeRgb || null,
    };
  }
  const legacy = await bsLegacyEntryFor(plugin, file, coverPath);
  const legacyCover = legacy?.cover ? bsVaultResourcePath(plugin.app, legacy.cover) : "";
  return {
    cover: legacyCover || originalCover,
    coverFallback: "",
    isDefaultCover: false,
    baseColor: bsLegacyColor(legacy?.sample),
    baseRgb: null,
  };
}

function bsPreferredTitleBreak(chars, capacity) {
  const midpoint = chars.length / 2;
  const punctuation = new Set([..."，。！？；：、,.!?;:"]);
  const opening = new Map([["（", "）"], ["(", ")"], ["【", "】"], ["[", "]"], ["《", "》"], ["〈", "〉"], ["「", "」"], ["『", "』"]]);
  const closing = new Set(opening.values());
  const stack = [];
  const protectedBoundaries = new Set();
  const candidates = [];

  for (let index = 0; index < chars.length; index++) {
    const char = chars[index];
    if (opening.has(char)) {
      stack.push(opening.get(char));
      if (index > 0) candidates.push({ index, priority: 1 });
    }
    if (stack.length) protectedBoundaries.add(index + 1);
    if (closing.has(char) && stack.at(-1) === char) stack.pop();
    if (!stack.length && punctuation.has(char) && index < chars.length - 1) {
      candidates.push({ index: index + 1, priority: 0 });
    }
  }

  const fits = (index) => index > 0 && index < chars.length && index <= capacity && chars.length - index <= capacity;
  const valid = candidates.filter((candidate) => fits(candidate.index) && !protectedBoundaries.has(candidate.index));
  if (valid.length) {
    valid.sort((a, b) => a.priority - b.priority || Math.abs(a.index - midpoint) - Math.abs(b.index - midpoint));
    return valid[0].index;
  }

  // No suitable punctuation — fall back to a balanced split near the
  // midpoint that still doesn't break inside brackets.
  const balanced = Math.ceil(midpoint);
  const fallback = Array.from({ length: chars.length - 1 }, (_, offset) => offset + 1)
    .filter((index) => fits(index) && !protectedBoundaries.has(index))
    .sort((a, b) => Math.abs(a - balanced) - Math.abs(b - balanced));
  return fallback[0] || balanced;
}

function bsDisplayedWidth(book) {
  return Math.round(book.width * (window.innerWidth <= 560 ? 1 : 1.2));
}
function bsDisplayedHeight(book) {
  return Math.round(book.height * (window.innerWidth <= 560 ? 1 : 1.14));
}

// Shared between the width prediction pass in loadBooks() and the actual
// title-break decision in bsSetBalancedSpineTitle() below, so a spine is
// always sized wide enough for however many vertical-text columns its own
// title actually gets split into — a title that has to wrap must not end
// up on a spine too thin to hold the extra column. These font-size/
// line-height estimates intentionally mirror the real values in
// bookshelf-dashboard.css (.bs-spine-title / .bs-pulled-spine span); keep
// the two in sync if that CSS changes.
function bsSpineTitleMetrics(chars, displayedHeight, { mobile, pulled = false } = {}) {
  const isLong = chars.length > 12;
  const isVeryLong = chars.length > 16;
  const fontSize = pulled ? (mobile ? 10 : 12) : mobile ? 11 : isVeryLong ? 12 : isLong ? 12.5 : 13.5;
  const lineHeight = pulled ? 1.04 : mobile ? 1.03 : isVeryLong ? 1 : isLong ? 1.03 : 1.08;
  const letterSpacing = pulled || mobile || isVeryLong ? 0 : fontSize * (isLong ? 0.015 : 0.035);
  const verticalPadding = pulled ? 18 : 20;
  const availableHeight = displayedHeight - verticalPadding;
  const capacity = Math.max(1, Math.floor(availableHeight / (fontSize * lineHeight + letterSpacing)));
  const columns = Math.max(1, Math.ceil(chars.length / capacity));
  return { isLong, isVeryLong, fontSize, lineHeight, letterSpacing, capacity, columns };
}

function bsSetBalancedSpineTitle(element, book, pulled = false) {
  const chars = [...book.title];
  const mobile = window.innerWidth <= 560;
  const metrics = bsSpineTitleMetrics(chars, bsDisplayedHeight(book), { mobile, pulled });
  element.classList.toggle("is-long-title", metrics.isLong);
  element.classList.toggle("is-very-long-title", metrics.isVeryLong);
  element.setAttribute("aria-label", book.title);

  const breakAt = chars.length > metrics.capacity ? bsPreferredTitleBreak(chars, metrics.capacity) : 0;
  element.classList.toggle("has-title-break", Boolean(breakAt));
  const content = breakAt
    ? [
        document.createTextNode(chars.slice(0, breakAt).join("")),
        document.createElement("br"),
        document.createTextNode(chars.slice(breakAt).join("")),
      ]
    : [document.createTextNode(book.title)];
  element.replaceChildren(...content);
}

function bsPackRows(items, available) {
  const rows = [];
  let row = [];
  let width = 0;
  const gap = window.innerWidth <= 560 ? 1 : 3;
  for (const book of items) {
    const bookWidth = bsDisplayedWidth(book);
    const next = bookWidth + (row.length ? gap : 0);
    if (row.length && width + next > available) {
      rows.push(row);
      row = [book];
      width = bookWidth;
    } else {
      row.push(book);
      width += next;
    }
  }
  if (row.length) rows.push(row);
  return rows;
}

class BookshelfView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.books = [];
    this.state = { platform: "", type: "" };
    this.storageKey = `book-manager:${this.plugin.app.vault.getName()}:bookshelf-state`;
  }

  getViewType() { return VIEW_TYPE_BOOKSHELF; }
  getDisplayText() { return "書櫃"; }
  getIcon() { return "shelving-unit"; }

  async onOpen() {
    try {
      this.state = { ...this.state, ...JSON.parse(sessionStorage.getItem(this.storageKey) || "{}") };
    } catch (_) { /* ignore malformed saved state */ }

    const root = this.contentEl;
    root.empty();
    root.addClass("bs-dashboard");
    this.rootEl = root;
    this.controlsEl = root.createDiv({ cls: "bs-controls" });
    this.summaryEl = root.createDiv({ cls: "bs-summary" });
    this.shelvesEl = root.createDiv({ cls: "bs-shelves" });

    this.applyAppearanceRootVariables();
    await this.loadBooks();
    this.renderControls();
    requestAnimationFrame(() => this.renderShelves());

    this.registerDomEvent(document, "click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".bs-book, .bs-pulled-book")) return;
      this.putBookBack();
    });
    const onResize = debounce(() => this.renderShelves(), 160);
    this.registerDomEvent(window, "resize", onResize);
    if (typeof ResizeObserver !== "undefined") {
      let observedWidth = 0;
      const shelfResizeObserver = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect?.width || this.shelvesEl?.clientWidth || 0;
        if (width <= 0 || Math.abs(width - observedWidth) < 0.5) return;
        observedWidth = width;
        onResize();
      });
      shelfResizeObserver.observe(this.shelvesEl);
      this.register(() => shelfResizeObserver.disconnect());
    }
    this.registerDomEvent(window, BOOKSHELF_APPEARANCE.eventName, (event) => {
      this.applyAppearanceProfile(event?.detail?.profile);
    });
  }

  saveState() {
    sessionStorage.setItem(this.storageKey, JSON.stringify(this.state));
  }

  async loadBooks() {
    const app = this.plugin.app;
    const entries = filesWithFrontmatter(app, this.plugin.getBookFiles());
    this.books = await Promise.all(entries.map(async ({ file, fm }) => {
      const title = bsText(fm["標題"] || file.name);
      const hash = bsHashTitle(title);
      const wordCount = Number(fm["字數"]) || 0;
      const { cover, coverFallback, isDefaultCover, baseColor: resolvedBase, baseRgb: resolvedRgb } =
        await bsResolveCover(this.plugin, file, fm["封面"]);
      const wordMin = Math.log(80000);
      const wordMax = Math.log(1500000);
      const lengthScale = wordCount ? Math.min(1, Math.max(0, (Math.log(wordCount) - wordMin) / (wordMax - wordMin))) : 0.25;
      const widthVariation = ((hash >>> 4) % 100) / 99;
      const heightVariation = ((hash >>> 12) % 100) / 99;
      const baseColor = resolvedBase || BOOKSHELF_PALETTE[hash % BOOKSHELF_PALETTE.length];
      const baseRgb = resolvedRgb || rgbFromHex(baseColor);
      const params = this.plugin.bookshelfAppearance?.params || DEFAULT_BOOKSHELF_APPEARANCE_PARAMS;
      const tunedRgb = tunedSpineRgb(baseRgb, params);
      const color = rgbHex(tunedRgb);
      const ink = readableInk(tunedRgb, params.inkLightMaxLuminance);

      // Height must be known first — the title-break prediction below needs
      // it to know how much vertical room the title actually has to work
      // with (a taller spine fits more characters per column before it
      // needs to wrap into a second one).
      const height = Math.round(124 + lengthScale * 20 + heightVariation * 8);
      const mobile = window.innerWidth <= 560;
      const displayedHeightForWidth = Math.round(height * (mobile ? 1 : 1.14));
      const spineMetrics = bsSpineTitleMetrics([...title], displayedHeightForWidth, { mobile });
      // A title that needs N vertical-text columns needs roughly N times a
      // single column's footprint (font size + letter spacing), plus a
      // little edge padding so the glyphs don't press against the spine's
      // bevel — this is what actually stops a wrapped title from ending up
      // on a spine too thin to hold it.
      const columnFootprint = spineMetrics.fontSize + spineMetrics.letterSpacing + 2;
      const baseWidth = 22 + lengthScale * 9 + widthVariation * 4;
      const titleWidth = spineMetrics.columns * columnFootprint + 6;

      return {
        title,
        author: bsText(fm["作者"]),
        types: bsValues(fm["類型"]),
        platforms: bsValues(fm["平台"]),
        cover: cover || "",
        coverFallback: coverFallback || "",
        isDefaultCover,
        path: file.path,
        created: bsText(fm["創建時間"]) || bsFormatCtime(file.stat?.ctime),
        hash,
        baseColor,
        baseRgb,
        color,
        ink,
        inkShadow: ink === "#ffffff" && params.textShadowOpacity > 0
          ? `0 1px 1px rgba(0,0,0,${params.textShadowOpacity})`
          : "none",
        width: Math.round(Math.max(baseWidth, titleWidth)),
        height,
      };
    }));
    this.books.sort((a, b) => b.created.localeCompare(a.created) || a.title.localeCompare(b.title, "zh-Hant"));
  }

  applyAppearanceRootVariables(params = this.plugin.bookshelfAppearance?.params || DEFAULT_BOOKSHELF_APPEARANCE_PARAMS) {
    const alpha = (value) => String(Number(Math.min(1, Math.max(0, value)).toFixed(4)));
    const root = this.rootEl;
    if (!root) return;
    root.style.setProperty("--bs-spine-highlight-alpha", alpha(0.28 * params.spineBevel));
    root.style.setProperty("--bs-spine-shade-alpha", alpha(0.3 * params.spineBevel));
    root.style.setProperty("--bs-spine-seam-alpha", alpha(0.045 * params.spineBevel));
    root.style.setProperty("--bs-book-contact-light-alpha", alpha(0.24 * params.bookShadow));
    root.style.setProperty("--bs-book-ambient-light-alpha", alpha(0.15 * params.bookShadow));
    root.style.setProperty("--bs-book-contact-dark-alpha", alpha(0.42 * params.bookShadow));
    root.style.setProperty("--bs-book-ambient-dark-alpha", alpha(0.27 * params.bookShadow));
    root.style.setProperty("--bs-plank-shadow-alpha", alpha(0.14 * params.bookShadow));
    root.style.setProperty("--bs-pulled-shadow-alpha", alpha(0.2 * params.bookShadow));
  }

  applyAppearanceProfile(rawProfile) {
    const profile = normalizeBookshelfAppearance(rawProfile);
    this.applyAppearanceRootVariables(profile.params);
    for (const book of this.books) {
      const tunedRgb = tunedSpineRgb(book.baseRgb, profile.params);
      book.color = rgbHex(tunedRgb);
      book.ink = readableInk(tunedRgb, profile.params.inkLightMaxLuminance);
      book.inkShadow = book.ink === "#ffffff" && profile.params.textShadowOpacity > 0
        ? `0 1px 1px rgba(0,0,0,${profile.params.textShadowOpacity})`
        : "none";
      if (book.el?.isConnected) this.setBookAppearanceVariables(book.el, book);
    }
    const pulled = this.rootEl?.querySelector(".bs-pulled-book[data-book-path]");
    if (pulled) {
      const book = this.books.find((candidate) => candidate.path === pulled.dataset.bookPath);
      if (book) this.setBookAppearanceVariables(pulled, book);
    }
  }

  setBookAppearanceVariables(element, book) {
    if (!element) return;
    element.style.setProperty("--book-color", book.color);
    element.style.setProperty("--book-ink", book.ink);
    element.style.setProperty("--book-ink-shadow", book.inkShadow);
  }

  uniqueValues(key) {
    return [...new Set(this.books.flatMap((book) => book[key]).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "zh-Hant"));
  }

  renderControls() {
    const makeFilter = (label, key, options) => {
      const row = document.createElement("div");
      row.className = "bs-filter-row";
      const name = document.createElement("span");
      name.className = "bs-filter-label";
      name.textContent = label;
      const choices = document.createElement("div");
      choices.className = "bs-filter-choices";
      ["", ...options].forEach((value) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "bs-filter-button";
        button.classList.toggle("is-active", this.state[key] === value);
        button.textContent = value || "全部";
        button.addEventListener("click", () => {
          this.state[key] = value;
          this.saveState();
          this.renderControls();
          this.renderShelves();
        });
        choices.appendChild(button);
      });
      row.append(name, choices);
      return row;
    };
    this.controlsEl.replaceChildren(
      makeFilter("平台", "platform", this.uniqueValues("platforms")),
      makeFilter("類型", "type", this.uniqueValues("types")),
    );
  }

  matches(book) {
    return (!this.state.platform || book.platforms.includes(this.state.platform)) &&
      (!this.state.type || book.types.includes(this.state.type));
  }

  async openBook(book) {
    const app = this.plugin.app;
    const file = app.vault.getAbstractFileByPath(book.path);
    if (!file) return;
    const leaf = app.workspace.getLeaf(false);
    await leaf.openFile(file);
    await leaf.setViewState({ type: "markdown", state: { file: book.path, mode: "preview" }, active: true });
  }

  preloadBookCover(book) {
    if (!book.cover || book.isDefaultCover) return;
    if (!this._coverPreloads) this._coverPreloads = new Map();
    if (this._coverPreloads.has(book.cover)) return;
    const image = new Image();
    image.decoding = "async";
    image.src = book.cover;
    this._coverPreloads.set(book.cover, image);
  }

  putBookBack() {
    this.rootEl?.querySelectorAll(".bs-pulled-book").forEach((el) => el.remove());
    this.rootEl?.querySelectorAll(".bs-book.is-selected").forEach((el) => el.classList.remove("is-selected"));
  }

  pullBook(item, book) {
    const line = item.closest(".bs-shelf-line");
    this.putBookBack();
    item.classList.add("is-selected");
    const bookWidth = bsDisplayedWidth(book);
    const bookHeight = bsDisplayedHeight(book);
    const pulled = document.createElement("div");
    pulled.className = "bs-pulled-book";
    pulled.dataset.bookPath = book.path;
    pulled.style.cssText = `--book-h:${bookHeight}px;--book-d:${bookWidth}px;`;
    this.setBookAppearanceVariables(pulled, book);
    const previewWidth = window.innerWidth <= 560 ? 88 : 116;
    const center = item.offsetLeft + item.offsetWidth / 2;
    const edgeRoom = previewWidth / 2 + bookWidth + (window.innerWidth <= 560 ? 10 : 16);
    pulled.style.left = `${Math.max(edgeRoom, Math.min(line.clientWidth - edgeRoom, center))}px`;

    const back = document.createElement("div");
    back.className = "bs-pulled-face bs-pulled-back";
    const spine = document.createElement("div");
    spine.className = "bs-pulled-face bs-pulled-spine";
    const spineTitle = document.createElement("span");
    bsSetBalancedSpineTitle(spineTitle, book, true);
    spine.appendChild(spineTitle);
    const pagesFace = document.createElement("div");
    pagesFace.className = "bs-pulled-face bs-pulled-pages";
    const pageTop = document.createElement("div");
    pageTop.className = "bs-pulled-face bs-pulled-top";
    const cover = document.createElement("div");
    cover.className = "bs-pulled-face bs-pulled-cover";
    if (book.cover && !book.isDefaultCover) {
      const image = document.createElement("img");
      image.decoding = "async";
      image.loading = "eager";
      image.fetchPriority = "high";
      image.src = book.cover;
      image.alt = book.title;
      let triedFallback = false;
      image.onerror = () => {
        if (!triedFallback && book.coverFallback) {
          triedFallback = true;
          image.src = book.coverFallback;
          return;
        }
        image.remove();
        cover.classList.add("is-default");
      };
      cover.appendChild(image);
    } else cover.classList.add("is-default");
    const fallback = document.createElement("span");
    fallback.textContent = book.title;
    cover.appendChild(fallback);
    pulled.append(back, spine, pagesFace, pageTop, cover);
    pulled.addEventListener("click", (event) => { event.stopPropagation(); this.openBook(book); });
    line.appendChild(pulled);
  }

  makeBook(book) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "bs-book";
    item.title = [book.title, book.author].filter(Boolean).join(" · ");
    item.style.cssText = `--book-h:${bsDisplayedHeight(book)}px;--book-d:${bsDisplayedWidth(book)}px;`;
    this.setBookAppearanceVariables(item, book);
    book.el = item;
    const spine = document.createElement("span");
    spine.className = "bs-spine";
    const title = document.createElement("span");
    title.className = "bs-spine-title";
    bsSetBalancedSpineTitle(title, book);
    spine.appendChild(title);
    item.appendChild(spine);
    item.addEventListener("click", (event) => {
      event.stopPropagation();
      item.classList.contains("is-selected") ? this.openBook(book) : this.pullBook(item, book);
    });
    item.addEventListener("pointerenter", () => this.preloadBookCover(book), { once: true });
    item.addEventListener("focus", () => this.preloadBookCover(book), { once: true });
    item.addEventListener("pointerdown", () => this.preloadBookCover(book), { once: true });
    return item;
  }

  renderShelves() {
    // A restored/inactive leaf can render before Obsidian has laid out its
    // pane. Packing against the old 220px fallback at that point creates
    // short rows which later get stretched across the real pane by
    // justify-content: space-between. Wait for a measurable container;
    // ResizeObserver above will render as soon as it becomes visible.
    const shelfWidth = this.shelvesEl.clientWidth;
    if (shelfWidth <= 0) return;
    const filtered = this.books.filter((book) => this.matches(book));
    this.summaryEl.textContent =
      `${filtered.length} / ${this.books.length} 本${this.state.platform ? ` · ${this.state.platform}` : ""}${this.state.type ? ` · ${this.state.type}` : ""}`;
    this.shelvesEl.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "bs-empty";
      empty.textContent = "沒有符合條件的書籍。";
      this.shelvesEl.appendChild(empty);
      return;
    }
    const available = Math.max(220, Math.min(1000, shelfWidth) - (window.innerWidth <= 560 ? 14 : 28));
    const packedRows = bsPackRows(filtered, available);
    packedRows.forEach((rowBooks, rowIndex) => {
      const line = document.createElement("div");
      line.className = "bs-shelf-line";
      const row = document.createElement("div");
      row.className = "bs-spines";
      // Only a full row that wraps because the next book didn't fit should
      // stretch to absorb the leftover width; the last row stays left-aligned.
      row.classList.toggle("is-packed", rowIndex < packedRows.length - 1);
      rowBooks.forEach((book) => row.appendChild(this.makeBook(book)));
      const plank = document.createElement("div");
      plank.className = "bs-plank";
      line.append(row, plank);
      this.shelvesEl.appendChild(line);
    });
  }

  async refresh() {
    await this.loadBooks();
    this.renderControls();
    this.renderShelves();
  }

  async onClose() {}
}

// ---------- reading stats ----------

// ==============================
// Stats date helpers
// ==============================
// A minimal, Luxon-DateTime-shaped wrapper covering only the operations the
// stats views actually use (parse, startOf/plus/minus, diff, calendar
// fields, a handful of format patterns) — deliberately not a general-purpose
// date library, since that's all `閱讀統計.md`'s dv.luxon usage needed.
class RSDate {
  constructor(date) { this._d = date; }
  static now() { return new RSDate(new Date()); }
  get isValid() { return !Number.isNaN(this._d.getTime()); }
  get year() { return this._d.getFullYear(); }
  get month() { return this._d.getMonth() + 1; }
  get day() { return this._d.getDate(); }
  get weekday() { const w = this._d.getDay(); return w === 0 ? 7 : w; } // ISO: Mon=1..Sun=7
  get daysInMonth() { return new Date(this.year, this.month, 0).getDate(); }
  startOf(unit) {
    const d = new Date(this._d);
    if (unit === "day") d.setHours(0, 0, 0, 0);
    else if (unit === "month") { d.setDate(1); d.setHours(0, 0, 0, 0); }
    else if (unit === "year") { d.setMonth(0, 1); d.setHours(0, 0, 0, 0); }
    return new RSDate(d);
  }
  set(spec = {}) {
    const d = new Date(this._d);
    if (spec.month !== undefined) d.setMonth(spec.month - 1);
    if (spec.day !== undefined) d.setDate(spec.day);
    return new RSDate(d);
  }
  plus(spec = {}) {
    const d = new Date(this._d);
    if (spec.years) d.setFullYear(d.getFullYear() + spec.years);
    if (spec.months) d.setMonth(d.getMonth() + spec.months);
    if (spec.days) d.setDate(d.getDate() + spec.days);
    if (spec.minutes) d.setMinutes(d.getMinutes() + spec.minutes);
    return new RSDate(d);
  }
  minus(spec = {}) {
    const inverted = {};
    for (const [key, value] of Object.entries(spec)) inverted[key] = -value;
    return this.plus(inverted);
  }
  diff(other, unit) {
    const ms = this._d.getTime() - other._d.getTime();
    if (unit === "minutes") return { minutes: ms / 60000 };
    if (unit === "days") return { days: ms / 86400000 };
    return { milliseconds: ms };
  }
  hasSame(other, unit) {
    if (unit === "day") return this.toISODate() === other.toISODate();
    if (unit === "month") return this.year === other.year && this.month === other.month;
    if (unit === "year") return this.year === other.year;
    return false;
  }
  toISODate() { return `${this.year}-${pad(this.month)}-${pad(this.day)}`; }
  toFormat(fmt) {
    const h = this._d.getHours(), m = this._d.getMinutes();
    if (fmt === "MM.dd") return `${pad(this.month)}.${pad(this.day)}`;
    if (fmt === "HH:mm") return `${pad(h)}:${pad(m)}`;
    if (fmt === "yyyy.MM.dd") return `${this.year}.${pad(this.month)}.${pad(this.day)}`;
    return this.toISODate();
  }
  toMillis() { return this._d.getTime(); }
}

function rsParseDateTime(value) {
  if (!value) return null;
  const raw = String(value).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw);
  if (m) return new RSDate(new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) return new RSDate(new Date(+m[1], +m[2] - 1, +m[3]));
  const fallback = new Date(raw);
  return Number.isNaN(fallback.getTime()) ? null : new RSDate(fallback);
}
function rsSameOrAfter(a, b) { return a.toMillis() >= b.toMillis(); }
function rsBefore(a, b) { return a.toMillis() < b.toMillis(); }
function rsMaxDate(a, b) { return rsSameOrAfter(a, b) ? a : b; }
function rsMinDate(a, b) { return rsBefore(a, b) ? a : b; }
function rsDisplayDayTime(date, data) {
  return date.toMillis() === data.end.toMillis() ? "24:00" : date.toFormat("HH:mm");
}

function rsNormalizeValues(value) {
  if (value === null || value === undefined || value === "") return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((item) => String(item).replace(/^#/, "").trim()).filter(Boolean);
}
function rsFormatDuration(minutes, compact = false) {
  const value = Math.max(0, Math.round(minutes || 0));
  const hours = Math.floor(value / 60);
  const mins = value % 60;
  if (compact) return hours ? `${hours}h ${String(mins).padStart(2, "0")}m` : `${mins}m`;
  return hours ? `${hours} 小時 ${mins} 分` : `${mins} 分鐘`;
}
function rsMostCommon(records, getter) {
  const counts = new Map();
  for (const record of records) {
    for (const value of new Set(getter(record).filter(Boolean))) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "zh-Hant"))[0] ?? null;
}
function rsTimelineLanes(daySlices, dayStart) {
  const lanes = [];
  for (const slice of daySlices) {
    const startMinute = slice.clippedStart.diff(dayStart, "minutes").minutes;
    const endMinute = slice.clippedEnd.diff(dayStart, "minutes").minutes;
    const segment = { ...slice, startMinute, endMinute };
    let placed = false;
    for (const lane of lanes) {
      if (startMinute >= lane[lane.length - 1].endMinute) {
        lane.push(segment);
        placed = true;
        break;
      }
    }
    if (!placed) lanes.push([segment]);
  }
  return lanes;
}
function rsIsDefaultCover(value) {
  return !value || /default-book-cover\.(svg|png|jpe?g)/i.test(String(unwrapWikilink(value)));
}
function rsCoverSrc(app, coverValue, fromPath) {
  const raw = unwrapWikilink(coverValue);
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const file = app.metadataCache.getFirstLinkpathDest(raw, fromPath);
  return file ? app.vault.getResourcePath(file) : null;
}
function rsDefaultCoverSrc(app, fromPath) {
  const file = app.metadataCache.getFirstLinkpathDest("Attachments/default-book-cover.svg", fromPath)
    ?? app.metadataCache.getFirstLinkpathDest("default-book-cover.svg", fromPath);
  return file ? app.vault.getResourcePath(file) : null;
}
function rsButton(parent, text, cls, onClick, disabled = false) {
  const el = parent.createEl("button", { cls, text, attr: { type: "button" } });
  el.disabled = disabled;
  if (onClick && !disabled) el.addEventListener("click", onClick);
  return el;
}
function rsCreateSection(root, kicker, title, meta = "") {
  const section = root.createDiv({ cls: "rs-section" });
  const header = section.createDiv({ cls: "rs-section-header" });
  const heading = header.createDiv();
  heading.createDiv({ cls: "rs-kicker", text: kicker });
  heading.createDiv({ cls: "rs-section-title", text: title });
  if (meta) header.createDiv({ cls: "rs-section-meta", text: meta });
  return section;
}

class StatsView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.storageKey = `book-manager:${this.plugin.app.vault.getName()}:stats-nav`;
    this.state = this.loadNavState();
  }

  getViewType() { return VIEW_TYPE_STATS; }
  getDisplayText() { return "閱讀統計"; }
  getIcon() { return "bar-chart-3"; }

  loadNavState() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.storageKey) || "null");
      const anchor = rsParseDateTime(saved?.anchor);
      if (["day", "month", "year"].includes(saved?.view) && anchor) {
        return { view: saved.view, anchor: anchor.startOf("day") };
      }
    } catch (_) { /* ignore malformed saved state */ }
    return { view: "month", anchor: RSDate.now().startOf("day") };
  }

  saveNavState() {
    try {
      sessionStorage.setItem(this.storageKey, JSON.stringify({ view: this.state.view, anchor: this.state.anchor.toISODate() }));
    } catch (_) { /* ignore */ }
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("reading-stats");
    this.rootEl = root.createDiv({ cls: "rs-root" });
    await this.loadData();
    this.renderDashboard();

    this.registerDomEvent(window, TIMER_CHANGED_EVENT, () => this.syncLiveTick());
    this.syncLiveTick();
  }

  openNote(path, newLeaf = false) {
    if (path) this.plugin.app.workspace.openLinkText(path, "", newLeaf);
  }

  async loadData() {
    const app = this.plugin.app;
    const bookEntries = filesWithFrontmatter(app, this.plugin.getBookFiles());
    this.booksByPath = new Map();
    for (const { file, fm } of bookEntries) {
      this.booksByPath.set(file.path, {
        path: file.path,
        title: fm["標題"] ?? file.basename,
        author: fm["作者"] ?? "",
        type: rsNormalizeValues(fm["類型"]),
        platform: rsNormalizeValues(fm["平台"]),
        tags: rsNormalizeValues(fm["標籤"]),
        cover: fm["封面"],
      });
    }
    const bookFor = (file) => {
      const linked = this.plugin.resolveLinkedFile(file, "書籍");
      if (!linked) return null;
      return this.booksByPath.get(linked.path) ?? {
        path: linked.path, title: linked.basename, author: "", type: [], platform: [], tags: [], cover: null,
      };
    };

    const logEntries = filesWithFrontmatter(app, this.plugin.getReadingLogFiles());
    this.logs = logEntries.map(({ file, fm }) => ({
      file,
      path: file.path,
      book: bookFor(file),
      start: rsParseDateTime(fm["開始時間"]),
      end: rsParseDateTime(fm["結束時間"]),
      status: fm["狀態"] ?? "",
      rating: fm["評分"] === null || fm["評分"] === undefined || fm["評分"] === "" ? null : Number(fm["評分"]),
    }));

    const sliceEntries = filesWithFrontmatter(app, this.plugin.getTimeSliceFiles());
    // In-progress slices (started, not yet stopped) get `end = now()` so
    // they participate in aggregation like any finished session — this is
    // what lets today's still-running session show up on the day timeline
    // instead of only appearing once the timer is stopped.
    this.slices = sliceEntries.map(({ file, fm }) => {
      const start = rsParseDateTime(fm["開始時間"]);
      const rawEnd = rsParseDateTime(fm["結束時間"]);
      const inProgress = !!start && !rawEnd;
      const end = rawEnd || (inProgress ? RSDate.now() : null);
      return {
        file, path: file.path, book: bookFor(file), start, end, inProgress,
        valid: !!start && !!end && end.toMillis() > start.toMillis(),
      };
    }).filter((slice) => slice.valid);
  }

  hasLiveSliceToday() {
    // An in-progress slice's (dynamic) end is always "now", so it always
    // overlaps today's day view regardless of which calendar day it
    // started on (e.g. a session started just before midnight) — no need
    // to compare slice.start against today separately.
    return this.slices.some((slice) => slice.inProgress);
  }

  // Keeps a low-frequency (not per-second) interval running only while
  // there's an in-progress session AND the day view for today is on screen —
  // it re-renders just that view from already-loaded in-memory data, no
  // vault/file rescanning, so this is cheap even at a short interval.
  syncLiveTick() {
    const shouldRun = this.state.view === "day" && this.state.anchor.hasSame(RSDate.now(), "day") && this.hasLiveSliceToday();
    if (shouldRun && !this._liveTickHandle) {
      this._liveTickHandle = this.registerInterval(window.setInterval(() => {
        if (!this.hasLiveSliceToday()) { this.syncLiveTick(); return; }
        this.renderDashboard();
      }, 30000));
    } else if (!shouldRun && this._liveTickHandle) {
      window.clearInterval(this._liveTickHandle);
      this._liveTickHandle = null;
    }
  }

  aggregateMonth(anchor) {
    const start = anchor.startOf("month");
    const end = start.plus({ months: 1 });
    const monthSlices = [];
    const daily = new Map();
    const ranking = new Map();

    for (const slice of this.slices) {
      if (!rsBefore(slice.start, end) || !rsBefore(start, slice.end)) continue;
      const clippedStart = rsMaxDate(slice.start, start);
      const clippedEnd = rsMinDate(slice.end, end);
      const minutes = clippedEnd.diff(clippedStart, "minutes").minutes;
      if (!Number.isFinite(minutes) || minutes <= 0) continue;

      const record = { ...slice, clippedStart, clippedEnd, minutes };
      monthSlices.push(record);

      const key = slice.book?.path ?? `unlinked:${slice.path}`;
      const current = ranking.get(key) ?? { book: slice.book, title: slice.book?.title ?? slice.file.basename, minutes: 0 };
      current.minutes += minutes;
      ranking.set(key, current);

      let cursor = clippedStart;
      while (rsBefore(cursor, clippedEnd)) {
        const nextBoundary = rsMinDate(cursor.startOf("day").plus({ days: 1 }), clippedEnd);
        const partMinutes = nextBoundary.diff(cursor, "minutes").minutes;
        const dayKey = cursor.toISODate();
        daily.set(dayKey, (daily.get(dayKey) ?? 0) + partMinutes);
        cursor = nextBoundary;
      }
    }

    const completedLogs = this.logs.filter((log) => log.status === "完成" && log.end && rsSameOrAfter(log.end, start) && rsBefore(log.end, end));
    const ratedLogs = completedLogs.filter((log) => Number.isFinite(log.rating));
    const rankedBooks = [...ranking.values()].sort((a, b) => b.minutes - a.minutes);
    const longest = [...monthSlices].sort((a, b) => b.minutes - a.minutes)[0] ?? null;
    const intense = [...daily.entries()].sort((a, b) => b[1] - a[1])[0] ?? null;

    return {
      start, end, monthSlices, daily, rankedBooks, completedLogs, ratedLogs,
      totalMinutes: monthSlices.reduce((sum, item) => sum + item.minutes, 0),
      readingDays: [...daily.values()].filter((value) => value > 0).length,
      longest, intense,
    };
  }

  aggregateDay(anchor) {
    const start = anchor.startOf("day");
    const end = start.plus({ days: 1 });
    const daySlices = [];
    const books = new Set();

    for (const slice of this.slices) {
      if (!rsBefore(slice.start, end) || !rsBefore(start, slice.end)) continue;
      const clippedStart = rsMaxDate(slice.start, start);
      const clippedEnd = rsMinDate(slice.end, end);
      const minutes = clippedEnd.diff(clippedStart, "minutes").minutes;
      if (!Number.isFinite(minutes) || minutes <= 0) continue;
      daySlices.push({
        ...slice, clippedStart, clippedEnd, minutes,
        crossesStart: rsBefore(slice.start, start),
        crossesEnd: rsBefore(end, slice.end),
      });
      books.add(slice.book?.path ?? `unlinked:${slice.path}`);
    }

    daySlices.sort((a, b) => a.clippedStart.toMillis() - b.clippedStart.toMillis());
    return {
      start, end, daySlices,
      totalMinutes: daySlices.reduce((sum, slice) => sum + slice.minutes, 0),
      sessionCount: daySlices.length,
      bookCount: books.size,
    };
  }

  aggregateYear(anchor) {
    const start = anchor.startOf("year");
    const end = start.plus({ years: 1 });
    const yearSlices = [];
    const daily = new Map();
    const ranking = new Map();
    const monthlyMinutes = Array(12).fill(0);

    for (const slice of this.slices) {
      if (!rsBefore(slice.start, end) || !rsBefore(start, slice.end)) continue;
      const clippedStart = rsMaxDate(slice.start, start);
      const clippedEnd = rsMinDate(slice.end, end);
      const minutes = clippedEnd.diff(clippedStart, "minutes").minutes;
      if (!Number.isFinite(minutes) || minutes <= 0) continue;
      const record = { ...slice, clippedStart, clippedEnd, minutes };
      yearSlices.push(record);

      const key = slice.book?.path ?? `unlinked:${slice.path}`;
      const current = ranking.get(key) ?? { book: slice.book, title: slice.book?.title ?? slice.file.basename, minutes: 0 };
      current.minutes += minutes;
      ranking.set(key, current);

      let dayCursor = clippedStart;
      while (rsBefore(dayCursor, clippedEnd)) {
        const boundary = rsMinDate(dayCursor.startOf("day").plus({ days: 1 }), clippedEnd);
        const part = boundary.diff(dayCursor, "minutes").minutes;
        const dayKey = dayCursor.toISODate();
        daily.set(dayKey, (daily.get(dayKey) ?? 0) + part);
        dayCursor = boundary;
      }

      let monthCursor = clippedStart;
      while (rsBefore(monthCursor, clippedEnd)) {
        const boundary = rsMinDate(monthCursor.startOf("month").plus({ months: 1 }), clippedEnd);
        monthlyMinutes[monthCursor.month - 1] += boundary.diff(monthCursor, "minutes").minutes;
        monthCursor = boundary;
      }
    }

    const completedLogs = this.logs.filter((log) => log.status === "完成" && log.end && rsSameOrAfter(log.end, start) && rsBefore(log.end, end));
    const ratedLogs = completedLogs.filter((log) => Number.isFinite(log.rating));
    const wallRecords = completedLogs.filter((log) => log.book).sort((a, b) => a.end.toMillis() - b.end.toMillis());
    return {
      start, end, yearSlices, daily, monthlyMinutes,
      rankedBooks: [...ranking.values()].sort((a, b) => b.minutes - a.minutes),
      completedLogs, ratedLogs, wallRecords,
      totalMinutes: yearSlices.reduce((sum, item) => sum + item.minutes, 0),
      readingDays: [...daily.values()].filter((value) => value > 0).length,
      sessionCount: yearSlices.length,
    };
  }

  renderCover(parent, book) {
    const app = this.plugin.app;
    const fromPath = book?.path ?? "";
    const wrap = parent.createDiv({ cls: "rs-cover" });
    const defaultSrc = rsDefaultCoverSrc(app, fromPath);
    const actualSrc = rsIsDefaultCover(book?.cover) ? null : rsCoverSrc(app, book?.cover, fromPath);
    const src = actualSrc ?? defaultSrc;
    if (src) {
      const img = wrap.createEl("img", { attr: { src, alt: book?.title ?? "書籍封面", loading: "lazy" } });
      if (actualSrc && defaultSrc) {
        img.addEventListener("error", () => {
          if (img.dataset.fallback) return;
          img.dataset.fallback = "true";
          img.src = defaultSrc;
          wrap.addClass("is-default");
        }, { once: true });
      }
    }
    if (!actualSrc) wrap.addClass("is-default");
    wrap.createDiv({ cls: "rs-cover-title", text: book?.title ?? "未連結書籍" });
    return wrap;
  }

  renderStars(parent, rating) {
    const stars = parent.createDiv({ cls: "rs-stars", attr: { "aria-label": `${rating} / 5` } });
    for (let index = 0; index < 5; index++) {
      const fill = Math.max(0, Math.min(1, rating - index));
      const star = stars.createSpan({ cls: "rs-star", text: "★" });
      star.style.setProperty("--fill", `${fill * 100}%`);
    }
  }

  renderNavigation(root, data) {
    const nav = root.createDiv({ cls: "rs-navigation" });
    const tabs = nav.createDiv({ cls: "rs-tabs", attr: { "aria-label": "統計期間" } });
    rsButton(tabs, "日", `rs-tab${this.state.view === "day" ? " is-active" : ""}`, () => {
      if (this.state.view === "day") return;
      this.state.anchor = this.state.anchor.hasSame(RSDate.now(), "month") ? RSDate.now().startOf("day") : this.state.anchor.startOf("day");
      this.state.view = "day";
      this.saveNavState();
      this.renderDashboard();
    });
    rsButton(tabs, "月", `rs-tab${this.state.view === "month" ? " is-active" : ""}`, () => {
      if (this.state.view === "month") return;
      this.state.view = "month";
      this.saveNavState();
      this.renderDashboard();
    });
    rsButton(tabs, "年", `rs-tab${this.state.view === "year" ? " is-active" : ""}`, () => {
      if (this.state.view === "year") return;
      this.state.view = "year";
      this.saveNavState();
      this.renderDashboard();
    });

    const period = nav.createDiv({ cls: "rs-period" });
    rsButton(period, "←", "rs-nav-button", () => {
      this.state.anchor = this.state.view === "day" ? this.state.anchor.minus({ days: 1 }).startOf("day")
        : this.state.view === "month" ? this.state.anchor.minus({ months: 1 }).startOf("month")
        : this.state.anchor.minus({ years: 1 }).startOf("year");
      this.saveNavState();
      this.renderDashboard();
    });
    period.createDiv({
      cls: "rs-period-label",
      text: this.state.view === "day" ? `${data.start.year} 年 ${data.start.month} 月 ${data.start.day} 日`
        : this.state.view === "month" ? `${data.start.year} 年 ${data.start.month} 月`
        : `${data.start.year} 年`,
    });
    rsButton(period, "→", "rs-nav-button", () => {
      this.state.anchor = this.state.view === "day" ? this.state.anchor.plus({ days: 1 }).startOf("day")
        : this.state.view === "month" ? this.state.anchor.plus({ months: 1 }).startOf("month")
        : this.state.anchor.plus({ years: 1 }).startOf("year");
      this.saveNavState();
      this.renderDashboard();
    });
    const resetLabel = this.state.view === "day" ? "回到今天" : this.state.view === "month" ? "回到本月" : "回到今年";
    const reset = rsButton(nav, resetLabel, "rs-reset", () => {
      this.state.anchor = RSDate.now().startOf("day");
      this.saveNavState();
      this.renderDashboard();
    });
    const currentUnit = this.state.view === "day" ? "day" : this.state.view === "month" ? "month" : "year";
    if (data.start.hasSame(RSDate.now(), currentUnit)) reset.addClass("is-current");
  }

  renderMonthSummary(root, data) {
    const summary = root.createDiv({ cls: "rs-summary rs-summary-quad" });
    const metrics = [
      ["READING TIME", rsFormatDuration(data.totalMinutes, true), "本月閱讀總時間"],
      ["FINISHED", String(data.completedLogs.length), "本月完成 · 本"],
      ["READING DAYS", String(data.readingDays), "有閱讀紀錄的日子"],
      ["SESSIONS", String(data.monthSlices.length), "閱讀次數"],
    ];
    for (const [kicker, value, label] of metrics) {
      const item = summary.createDiv({ cls: "rs-summary-item" });
      item.createDiv({ cls: "rs-summary-kicker", text: kicker });
      item.createDiv({ cls: "rs-summary-value", text: value });
      item.createDiv({ cls: "rs-summary-label", text: label });
    }
  }

  renderDaySummary(root, data) {
    const summary = root.createDiv({ cls: "rs-summary rs-day-summary" });
    const metrics = [
      ["READING TIME", rsFormatDuration(data.totalMinutes, true), "今日閱讀總時間"],
      ["SESSIONS", String(data.sessionCount), "閱讀次數"],
      ["BOOKS", String(data.bookCount), "閱讀書籍"],
    ];
    for (const [kicker, value, label] of metrics) {
      const item = summary.createDiv({ cls: "rs-summary-item" });
      item.createDiv({ cls: "rs-summary-kicker", text: kicker });
      item.createDiv({ cls: "rs-summary-value", text: value });
      item.createDiv({ cls: "rs-summary-label", text: label });
    }
  }

  renderHeatmap(root, data) {
    const section = rsCreateSection(root, "READING CALENDAR", "每日閱讀熱力圖", `${data.readingDays} 天`);
    const weekdays = section.createDiv({ cls: "rs-weekdays" });
    for (const day of ["一", "二", "三", "四", "五", "六", "日"]) weekdays.createSpan({ text: day });
    const grid = section.createDiv({ cls: "rs-heatmap" });
    const offset = data.start.weekday - 1;
    for (let index = 0; index < offset; index++) grid.createDiv({ cls: "rs-heat-cell is-empty" });
    const values = [...data.daily.values()];
    const maxMinutes = Math.max(...values, 1);
    for (let day = 1; day <= data.start.daysInMonth; day++) {
      const date = data.start.set({ day });
      const minutes = data.daily.get(date.toISODate()) ?? 0;
      const ratio = minutes / maxMinutes;
      const cell = grid.createDiv({
        cls: `rs-heat-cell${minutes ? " has-reading" : ""}${ratio > 0.48 ? " is-strong" : ""}`,
        attr: { title: `${date.toFormat("MM.dd")} · ${rsFormatDuration(minutes)}` },
      });
      if (minutes) cell.style.setProperty("--heat", `${Math.round(20 + ratio * 80)}%`);
      cell.createSpan({ cls: "rs-day-number", text: String(day) });
      if (minutes) cell.createSpan({ cls: "rs-day-duration", text: rsFormatDuration(minutes, true) });
    }
  }

  renderRanking(root, data, options = {}) {
    const section = rsCreateSection(root, options.kicker ?? "MOST TIME SPENT", options.title ?? "閱讀時長排名",
      data.rankedBooks.length ? `${data.rankedBooks.length} 本` : "");
    if (!data.rankedBooks.length) {
      section.createDiv({ cls: "rs-empty", text: "這個期間還沒有閱讀時間紀錄。" });
      return;
    }
    const list = section.createDiv({ cls: "rs-ranking" });
    const max = data.rankedBooks[0].minutes || 1;
    data.rankedBooks.slice(0, 8).forEach((record, index) => {
      const row = list.createDiv({ cls: "rs-rank-row" });
      row.createDiv({ cls: "rs-rank-number", text: String(index + 1).padStart(2, "0") });
      const cover = this.renderCover(row, record.book);
      if (record.book?.path) cover.addEventListener("click", () => this.openNote(record.book.path));
      const main = row.createDiv({ cls: "rs-rank-main" });
      const title = main.createDiv({ cls: "rs-book-title", text: record.title });
      if (record.book?.path) title.addEventListener("click", () => this.openNote(record.book.path));
      if (record.book?.author) main.createDiv({ cls: "rs-book-author", text: record.book.author });
      const track = main.createDiv({ cls: "rs-rank-track" });
      const fill = track.createDiv({ cls: "rs-rank-fill" });
      fill.style.width = `${record.minutes / max * 100}%`;
      row.createDiv({ cls: "rs-rank-duration", text: rsFormatDuration(record.minutes) });
    });
  }

  renderRatings(root, data, options = {}) {
    const average = data.ratedLogs.length ? data.ratedLogs.reduce((sum, log) => sum + log.rating, 0) / data.ratedLogs.length : null;
    const section = rsCreateSection(root, options.kicker ?? "MONTHLY RATING", options.title ?? "本月評分",
      average === null ? "" : `平均 ${average.toFixed(1)}`);
    if (!data.ratedLogs.length) {
      section.createDiv({ cls: "rs-empty", text: "這個期間沒有已完成且有評分的書籍。" });
      return;
    }
    const intro = section.createDiv({ cls: "rs-rating-intro" });
    intro.createSpan({ cls: "rs-rating-average", text: average.toFixed(1) });
    intro.createSpan({ cls: "rs-rating-denominator", text: " / 5" });
    intro.createSpan({ cls: "rs-rating-count", text: `共 ${data.ratedLogs.length} 本` });
    const list = section.createDiv({ cls: "rs-rating-list" });
    const shownRatings = [...data.ratedLogs].sort((a, b) => b.rating - a.rating || a.end.toMillis() - b.end.toMillis())
      .slice(0, options.limit ?? data.ratedLogs.length);
    for (const log of shownRatings) {
      const row = list.createDiv({ cls: "rs-rating-row" });
      const info = row.createDiv({ cls: "rs-rating-book" });
      const title = info.createDiv({ cls: "rs-book-title", text: log.book?.title ?? log.file.basename });
      if (log.book?.path) title.addEventListener("click", () => this.openNote(log.book.path));
      info.createDiv({ cls: "rs-rating-date", text: log.end.toFormat("MM.dd") });
      this.renderStars(row, log.rating);
      row.createDiv({ cls: "rs-rating-value", text: log.rating.toFixed(1) });
    }
  }

  renderTaste(root, data, options = {}) {
    const completed = data.completedLogs.filter((log) => log.book);
    const tag = rsMostCommon(completed, (log) => log.book.tags);
    const type = rsMostCommon(completed, (log) => log.book.type);
    const platform = rsMostCommon(completed, (log) => log.book.platform);
    const platformBase = completed.filter((log) => log.book.platform.length).length;
    const section = rsCreateSection(root, "READING TASTE", options.title ?? "本月閱讀偏好");
    const grid = section.createDiv({ cls: "rs-taste" });
    const records = [
      ["TOP TAG", tag?.value ?? "—", tag ? `出現在 ${tag.count} 本書中` : "尚無標籤資料"],
      ["TOP TYPE", type?.value ?? "—", type ? `${type.count} 本` : "尚無類型資料"],
      ["TOP PLATFORM", platform?.value ?? "—", platform ? `${platform.count} 本 · ${Math.round(platform.count / platformBase * 100)}%` : "尚無平台資料"],
    ];
    for (const [kicker, value, detail] of records) {
      const item = grid.createDiv({ cls: "rs-taste-item" });
      item.createDiv({ cls: "rs-taste-kicker", text: kicker });
      item.createDiv({ cls: "rs-taste-value", text: value });
      item.createDiv({ cls: "rs-taste-detail", text: detail });
    }
  }

  renderRecords(root, data) {
    const section = rsCreateSection(root, "MONTH RECORDS", "月度紀錄");
    const grid = section.createDiv({ cls: "rs-records" });

    const day = grid.createDiv({ cls: "rs-record" });
    day.createDiv({ cls: "rs-record-label", text: "最投入的一天" });
    day.createDiv({ cls: "rs-record-value", text: data.intense ? rsParseDateTime(data.intense[0]).toFormat("MM.dd") : "—" });
    day.createDiv({ cls: "rs-record-detail", text: data.intense ? rsFormatDuration(data.intense[1]) : "這個月尚無紀錄" });

    const session = grid.createDiv({ cls: "rs-record" });
    session.createDiv({ cls: "rs-record-label", text: "最長單次閱讀" });
    session.createDiv({ cls: "rs-record-value", text: data.longest ? rsFormatDuration(data.longest.minutes, true) : "—" });
    const sessionTitle = session.createDiv({ cls: "rs-record-detail", text: data.longest?.book?.title ?? (data.longest ? "未連結書籍" : "這個月尚無紀錄") });
    if (data.longest?.book?.path) sessionTitle.addEventListener("click", () => this.openNote(data.longest.book.path));
    if (data.longest?.path) {
      const sliceLink = session.createEl("button", { cls: "rs-slice-link", text: "開啟時間段筆記 ↗", attr: { type: "button" } });
      sliceLink.addEventListener("click", () => this.openNote(data.longest.path));
    }
  }

  renderDayTimeline(root, data) {
    const section = rsCreateSection(root, "DAILY TIMELINE", "今日閱讀時間軸", `${data.sessionCount} 次`);
    if (!data.daySlices.length) {
      section.createDiv({ cls: "rs-empty", text: "這一天沒有閱讀紀錄。" });
      return;
    }

    const scroll = section.createDiv({ cls: "rs-timeline-scroll" });
    const timeline = scroll.createDiv({ cls: "rs-timeline" });
    const axis = timeline.createDiv({ cls: "rs-timeline-axis" });
    for (const hour of [0, 3, 6, 9, 12, 15, 18, 21, 24]) {
      const label = axis.createSpan({ text: String(hour).padStart(2, "0") });
      label.style.left = `${hour / 24 * 100}%`;
    }

    const body = timeline.createDiv({ cls: "rs-timeline-body" });
    const lanes = rsTimelineLanes(data.daySlices, data.start);
    lanes.forEach((lane, laneIndex) => {
      const row = body.createDiv({ cls: "rs-timeline-lane" });
      for (const slice of lane) {
        const left = slice.startMinute / 1440 * 100;
        const width = Math.max(0.45, (slice.endMinute - slice.startMinute) / 1440 * 100);
        const title = slice.book?.title ?? slice.file.basename;
        const time = `${rsDisplayDayTime(slice.clippedStart, data)}–${rsDisplayDayTime(slice.clippedEnd, data)}`;
        const segment = row.createEl("button", {
          cls: `rs-timeline-segment${slice.inProgress ? " is-live" : ""}`,
          attr: { type: "button", title: `${time} · ${title} · ${rsFormatDuration(slice.minutes)}${slice.inProgress ? "（進行中）" : ""}` },
        });
        segment.style.left = `${left}%`;
        segment.style.width = `${width}%`;
        segment.style.setProperty("--lane-tone", `${100 - (laneIndex % 3) * 13}%`);
        if (slice.minutes >= 120) segment.createSpan({ text: title });
        segment.addEventListener("click", () => this.openNote(slice.path));
      }
    });
    section.createDiv({ cls: "rs-timeline-hint", text: "點擊時間區段可開啟時間段筆記" });
  }

  renderDaySessions(root, data) {
    const section = rsCreateSection(root, "READING JOURNAL", "今日閱讀紀錄", data.daySlices.length ? `${data.daySlices.length} 筆` : "");
    if (!data.daySlices.length) {
      section.createDiv({ cls: "rs-empty", text: "尚無可列出的閱讀時間段。" });
      return;
    }
    const list = section.createDiv({ cls: "rs-session-list" });
    for (const slice of data.daySlices) {
      const item = list.createDiv({ cls: `rs-session-item${slice.inProgress ? " is-live" : ""}` });
      const marker = item.createDiv({ cls: "rs-session-marker" });
      marker.createSpan({ cls: "rs-session-dot" });
      const content = item.createDiv({ cls: "rs-session-content" });
      const top = content.createDiv({ cls: "rs-session-top" });
      top.createDiv({
        cls: "rs-session-time",
        text: slice.inProgress
          ? `${rsDisplayDayTime(slice.clippedStart, data)} – 進行中`
          : `${rsDisplayDayTime(slice.clippedStart, data)} – ${rsDisplayDayTime(slice.clippedEnd, data)}`,
      });
      if (slice.crossesStart || slice.crossesEnd) top.createSpan({ cls: "rs-crossday", text: "跨日" });
      const title = content.createDiv({ cls: "rs-session-title", text: slice.book?.title ?? slice.file.basename });
      if (slice.book?.path) title.addEventListener("click", () => this.openNote(slice.book.path));
      content.createDiv({ cls: "rs-session-duration", text: rsFormatDuration(slice.minutes) });
      const actions = content.createDiv({ cls: "rs-session-actions" });
      if (slice.book?.path) {
        const bookLink = actions.createEl("button", { cls: "rs-session-link", text: "書籍筆記", attr: { type: "button" } });
        bookLink.addEventListener("click", () => this.openNote(slice.book.path));
      }
      const sliceLink = actions.createEl("button", { cls: "rs-session-link", text: "時間段筆記 ↗", attr: { type: "button" } });
      sliceLink.addEventListener("click", () => this.openNote(slice.path));
    }
  }

  renderDayView(root, data) {
    this.renderDaySummary(root, data);
    this.renderDayTimeline(root, data);
    this.renderDaySessions(root, data);
  }

  renderMonthView(root, data) {
    this.renderMonthSummary(root, data);
    this.renderHeatmap(root, data);
    this.renderRanking(root, data);
    const lower = root.createDiv({ cls: "rs-lower-grid" });
    this.renderRatings(lower, data);
    this.renderTaste(lower, data);
    this.renderRecords(root, data);
  }

  renderYearSummary(root, data) {
    const summary = root.createDiv({ cls: "rs-summary rs-summary-quad" });
    const metrics = [
      ["READING TIME", rsFormatDuration(data.totalMinutes, true), "年度閱讀時間"],
      ["FINISHED", String(data.completedLogs.length), "完成書籍 · 本"],
      ["READING DAYS", String(data.readingDays), "有閱讀紀錄的日子"],
      ["SESSIONS", String(data.sessionCount), "閱讀次數"],
    ];
    for (const [kicker, value, label] of metrics) {
      const item = summary.createDiv({ cls: "rs-summary-item" });
      item.createDiv({ cls: "rs-summary-kicker", text: kicker });
      item.createDiv({ cls: "rs-summary-value", text: value });
      item.createDiv({ cls: "rs-summary-label", text: label });
    }
  }

  renderYearHeatmap(root, data) {
    const section = rsCreateSection(root, "YEAR IN DAYS", "年度閱讀熱力圖", `${data.readingDays} 天`);
    const gridStart = data.start.minus({ days: data.start.weekday - 1 });
    const lastDay = data.end.minus({ days: 1 });
    const gridEnd = lastDay.plus({ days: 7 - lastDay.weekday });
    const weekCount = Math.floor(gridEnd.diff(gridStart, "days").days / 7) + 1;
    const values = [...data.daily.values()];
    const maxMinutes = Math.max(...values, 1);

    const scroll = section.createDiv({ cls: "rs-year-heat-scroll" });
    const inner = scroll.createDiv({ cls: "rs-year-heat-inner" });
    inner.style.setProperty("--weeks", weekCount);
    const months = inner.createDiv({ cls: "rs-year-months" });
    for (let month = 1; month <= 12; month++) {
      const monthStart = data.start.set({ month, day: 1 });
      const week = Math.floor(monthStart.startOf("day").diff(gridStart, "days").days / 7) + 1;
      const label = months.createSpan({ text: `${month}月` });
      label.style.gridColumn = String(week);
    }

    const body = inner.createDiv({ cls: "rs-year-heat-body" });
    const weekdays = body.createDiv({ cls: "rs-year-weekdays" });
    for (const label of ["一", "", "三", "", "五", "", "日"]) weekdays.createSpan({ text: label });
    const grid = body.createDiv({ cls: "rs-year-heat-grid" });
    let cursor = gridStart;
    for (let week = 0; week < weekCount; week++) {
      const column = grid.createDiv({ cls: "rs-year-week" });
      for (let weekday = 0; weekday < 7; weekday++) {
        const inYear = cursor.year === data.start.year;
        const minutes = inYear ? (data.daily.get(cursor.toISODate()) ?? 0) : 0;
        const ratio = minutes / maxMinutes;
        const cell = column.createDiv({
          cls: `rs-year-cell${inYear ? "" : " is-outside"}${minutes ? " has-reading" : ""}`,
          attr: { title: inYear ? `${cursor.toFormat("yyyy.MM.dd")} · ${rsFormatDuration(minutes)}` : "" },
        });
        if (minutes) cell.style.setProperty("--heat", `${Math.round(20 + ratio * 80)}%`);
        cursor = cursor.plus({ days: 1 });
      }
    }
  }

  renderYearRhythm(root, data) {
    const defaultMetaText = rsFormatDuration(data.totalMinutes);
    const section = rsCreateSection(root, "MONTHLY RHYTHM", "每月閱讀時間", defaultMetaText);
    // Hover tooltips don't reliably show inside Obsidian (and don't exist
    // at all on mobile/touch), so clicking a bar is the real interaction —
    // it swaps the section's total-time display up top to that month's
    // figure instead. Click the same bar again to go back to the total.
    const metaEl = section.querySelector(".rs-section-meta");
    const max = Math.max(...data.monthlyMinutes, 1);
    const chart = section.createDiv({ cls: "rs-year-rhythm" });
    let selectedCol = null;
    data.monthlyMinutes.forEach((minutes, index) => {
      const monthText = `${index + 1} 月 · ${minutes ? rsFormatDuration(minutes) : "尚無紀錄"}`;
      const col = chart.createDiv({ cls: "rs-rhythm-col" });
      const track = col.createDiv({ cls: "rs-rhythm-track" });
      const fill = track.createDiv({ cls: "rs-rhythm-fill" });
      fill.style.height = `${minutes / max * 100}%`;
      if (!minutes) fill.addClass("is-empty");
      col.createDiv({ cls: "rs-rhythm-month", text: String(index + 1).padStart(2, "0") });
      col.addEventListener("click", () => {
        if (selectedCol === col) {
          selectedCol.removeClass("is-selected");
          selectedCol = null;
          if (metaEl) metaEl.textContent = defaultMetaText;
          return;
        }
        selectedCol?.removeClass("is-selected");
        col.addClass("is-selected");
        selectedCol = col;
        if (metaEl) metaEl.textContent = monthText;
      });
    });
  }

  renderYearWall(root, data) {
    const section = rsCreateSection(root, `${data.start.year} · BOOKS`, "年度閱讀牆", `${data.wallRecords.length} 本`);
    if (!data.wallRecords.length) {
      section.createDiv({ cls: "rs-empty", text: "這一年還沒有完成書籍。" });
      return;
    }
    const wall = section.createDiv({ cls: "rs-year-wall" });
    for (let month = 1; month <= 12; month++) {
      const records = data.wallRecords.filter((log) => log.end.month === month);
      if (!records.length) continue;
      const row = wall.createDiv({ cls: "rs-wall-row" });
      const label = row.createDiv({ cls: "rs-wall-month" });
      label.createDiv({ cls: "rs-wall-month-number", text: String(month).padStart(2, "0") });
      label.createDiv({ cls: "rs-wall-month-count", text: `${records.length} 本` });
      const books = row.createDiv({ cls: "rs-wall-books" });
      for (const log of records) {
        const item = books.createDiv({
          cls: "rs-wall-book",
          attr: { title: `${log.book.title}${Number.isFinite(log.rating) ? ` · ★ ${log.rating}` : ""}` },
        });
        const cover = this.renderCover(item, log.book);
        cover.addClass("rs-wall-cover");
        item.addEventListener("click", () => this.openNote(log.book.path));
      }
    }
  }

  renderYearView(root, data) {
    this.renderYearSummary(root, data);
    this.renderYearHeatmap(root, data);
    this.renderYearRhythm(root, data);
    this.renderRanking(root, data, { kicker: "YEAR'S MOST TIME SPENT", title: "年度閱讀時長排名" });
    const lower = root.createDiv({ cls: "rs-lower-grid" });
    this.renderRatings(lower, data, { kicker: "YEARLY RATING", title: "年度評分", limit: 12 });
    this.renderTaste(lower, data, { title: "年度閱讀偏好" });
    this.renderYearWall(root, data);
  }

  renderDashboard() {
    this.rootEl.replaceChildren();
    const data = this.state.view === "day" ? this.aggregateDay(this.state.anchor)
      : this.state.view === "year" ? this.aggregateYear(this.state.anchor)
      : this.aggregateMonth(this.state.anchor);
    this.renderNavigation(this.rootEl, data);
    if (this.state.view === "day") this.renderDayView(this.rootEl, data);
    else if (this.state.view === "year") this.renderYearView(this.rootEl, data);
    else this.renderMonthView(this.rootEl, data);
  }

  // Full reload: re-scans the three folders and re-renders, but preserves
  // the current day/month/year navigation position (does not jump back to
  // "this month"). Called from the plugin-wide debounced refresh (see
  // refreshPanels()) whenever book/log/slice data actually changes on disk.
  async refresh() {
    await this.loadData();
    this.renderDashboard();
    this.syncLiveTick();
  }

  async onClose() {
    if (this._liveTickHandle) {
      window.clearInterval(this._liveTickHandle);
      this._liveTickHandle = null;
    }
  }
}

// ---------- settings ----------

class BookManagerSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  renderBookshelfAppearanceSettings(containerEl) {
    let active = normalizeBookshelfAppearance(this.plugin.bookshelfAppearance);
    const draft = { ...active.params };
    const controls = [];
    const sampleBooks = [
      ["春水", "#9b3928"],
      ["重門", "#a7675a"],
      ["青山", "#4b8067"],
      ["心月", "#8caed0"],
      ["楚后", "#ccab6d"],
      ["金陵", "#bd9fae"],
      ["宿敵", "#45495f"],
      ["迷魂", "#b9ada2"],
    ];
    let applyButton = null;
    let previewFrame = null;

    const normalizedDraft = () => normalizeBookshelfAppearance({
      version: BOOKSHELF_APPEARANCE.version,
      transformVersion: BOOKSHELF_APPEARANCE.transformVersion,
      params: draft,
    }).params;
    const preview = containerEl.createDiv({ cls: "bm-appearance-preview" });
    preview.createDiv({ cls: "bm-appearance-preview-label", text: "即時預覽" });
    const previewShelf = preview.createDiv({ cls: "bm-appearance-preview-shelf" });
    const previewSpines = sampleBooks.map(([title, color]) => {
      const spine = previewShelf.createDiv({ cls: "bm-appearance-preview-spine" });
      spine.createSpan({ text: title });
      return { spine, color };
    });

    const refreshPreview = () => {
      previewFrame = null;
      const params = normalizedDraft();
      for (const { spine, color } of previewSpines) {
        const tuned = tunedSpineRgb(rgbFromHex(color), params);
        const ink = readableInk(tuned, params.inkLightMaxLuminance);
        const bevel = params.spineBevel;
        const shadow = params.bookShadow;
        spine.style.backgroundColor = rgbHex(tuned);
        spine.style.color = ink;
        spine.style.textShadow = ink === "#ffffff" && params.textShadowOpacity > 0
          ? `0 1px 1px rgba(0,0,0,${params.textShadowOpacity})`
          : "none";
        spine.style.boxShadow = [
          `inset 4px 0 4px -2px rgba(255,255,255,${0.28 * bevel})`,
          `inset -4px 0 4px -2px rgba(0,0,0,${0.3 * bevel})`,
          `3px 2px 5px -2px rgba(28,34,42,${0.24 * shadow})`,
        ].join(",");
      }
      const dirty = !bookshelfAppearanceParamsEqual(params, active.params);
      applyButton?.setDisabled(!dirty);
    };
    const schedulePreview = () => {
      if (previewFrame !== null) window.cancelAnimationFrame(previewFrame);
      previewFrame = window.requestAnimationFrame(refreshPreview);
    };
    const addSlider = ({ key, name, desc, format }) => {
      const [minimum, maximum, step] = BOOKSHELF_APPEARANCE_LIMITS[key];
      const setting = new Setting(containerEl).setName(name).setDesc(desc);
      setting.addSlider((slider) => {
        slider.setLimits(minimum, maximum, step).setValue(draft[key]);
        const valueEl = setting.controlEl.createSpan({
          cls: "bm-appearance-value",
          text: format(draft[key]),
        });
        slider.onChange((value) => {
          draft[key] = value;
          valueEl.setText(format(value));
          schedulePreview();
        });
        controls.push({ key, slider, valueEl, format });
      });
    };

    addSlider({
      key: "lightnessOffset",
      name: "書脊明暗",
      desc: "整體調暗或調亮，不改變封面取樣結果。",
      format: (value) => `${value > 0 ? "+" : ""}${Math.round(value * 100)}`,
    });
    addSlider({
      key: "chromaScale",
      name: "色彩濃度",
      desc: "降低會更柔和，提高會更鮮明。",
      format: (value) => `${Math.round(value * 100)}%`,
    });
    addSlider({
      key: "inkLightMaxLuminance",
      name: "白字使用範圍",
      desc: "提高後，更多中深色書脊會使用白字。",
      format: (value) => `${Math.round(value * 100)}%`,
    });
    addSlider({
      key: "spineBevel",
      name: "書脊立體感",
      desc: "控制左右邊光與內側陰影；0% 為平面。",
      format: (value) => `${Math.round(value * 100)}%`,
    });
    addSlider({
      key: "bookShadow",
      name: "書本與書架落影",
      desc: "控制書本接觸陰影、抽出封面與層板陰影。",
      format: (value) => `${Math.round(value * 100)}%`,
    });
    addSlider({
      key: "textShadowOpacity",
      name: "白字陰影",
      desc: "只套用於白字；0% 可完全關閉。",
      format: (value) => `${Math.round(value * 100)}%`,
    });

    new Setting(containerEl)
      .setName("套用書櫃外觀")
      .setDesc(`只寫入 ${BOOKSHELF_APPEARANCE.path}；不會重新下載或壓縮封面。`)
      .addButton((button) => button
        .setButtonText("重設預覽")
        .onClick(() => {
          Object.assign(draft, DEFAULT_BOOKSHELF_APPEARANCE_PARAMS);
          for (const control of controls) {
            control.slider.setValue(draft[control.key]);
            control.valueEl.setText(control.format(draft[control.key]));
          }
          schedulePreview();
        }))
      .addButton((button) => {
        applyButton = button;
        button
          .setButtonText("套用")
          .setCta()
          .setDisabled(true)
          .onClick(async () => {
            button.setDisabled(true);
            try {
              active = await this.plugin.saveBookshelfAppearance(normalizedDraft(), {
                expectedUpdatedAt: active.updatedAt,
              });
              new Notice("書櫃外觀已套用；封面快取沒有重新處理");
              this.display();
            } catch (error) {
              if (error?.code === "APPEARANCE_CONFLICT") {
                new Notice(error.message);
                this.display();
              } else {
                new Notice(`無法儲存書櫃外觀：${error?.message || error}`);
                schedulePreview();
              }
            }
          });
      });

    refreshPreview();
  }

  renderAccentColorSettings(containerEl) {
    const desc = containerEl.createEl("div", { cls: "setting-item-description" });
    desc.setText("插件自己介面（書櫃/統計頁的按鈕、分頁、熱力圖、排行圖表）的強調色，不影響書脊顏色——書脊仍然各自從封面萃取，不受這裡影響。");
    desc.style.margin = "4px 0 8px";

    new Setting(containerEl)
      .setName("預設色盤")
      .setDesc("套用後會覆蓋下面的自訂顏色")
      .addDropdown((dropdown) => {
        dropdown.addOption("", "自訂");
        for (const preset of ACCENT_PRESETS) dropdown.addOption(preset.id, preset.name);
        const current = ACCENT_PRESETS.find(
          (p) => p.accent.toLowerCase() === (this.plugin.settings.accentColor || "").toLowerCase(),
        );
        dropdown.setValue(current?.id || "");
        dropdown.onChange(async (id) => {
          const preset = ACCENT_PRESETS.find((p) => p.id === id);
          if (!preset) return;
          this.plugin.settings.accentColor = preset.accent;
          await this.plugin.saveSettings();
          this.plugin.applyAccentColor();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName("自訂強調色")
      .setDesc("留空則使用原本設計色（沿用既有的紅色強調色）")
      .addColorPicker((picker) => {
        picker.setValue(this.plugin.settings.accentColor || "#e34b4f");
        picker.onChange(async (value) => {
          this.plugin.settings.accentColor = value;
          await this.plugin.saveSettings();
          this.plugin.applyAccentColor();
        });
      })
      .addExtraButton((btn) => btn
        .setIcon("rotate-ccw")
        .setTooltip("重設為原始設計色")
        .onClick(async () => {
          this.plugin.settings.accentColor = "";
          await this.plugin.saveSettings();
          this.plugin.applyAccentColor();
          this.display();
        }));
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h3", { text: "貼網址建書（Private-Library）" });

    new Setting(containerEl)
      .setName("API 網址")
      .setDesc("Private-Library 部署網址（不要有結尾斜線）")
      .addText((text) =>
        text
          .setPlaceholder("https://your-app.vercel.app")
          .setValue(this.plugin.settings.apiBaseUrl)
          .onChange(async (value) => {
            this.plugin.settings.apiBaseUrl = value.replace(/\/+$/, "");
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("網站密碼")
      .setDesc("對應 Private-Library 的 APP_PASSWORD；是否跨裝置同步取決於 .obsidian 的同步設定")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setValue(this.plugin.settings.appPassword)
          .onChange(async (value) => {
            this.plugin.settings.appPassword = value;
            await this.plugin.saveSettings();
          });
      });

    containerEl.createEl("h3", { text: "書櫃外觀" });
    this.renderBookshelfAppearanceSettings(containerEl);

    containerEl.createEl("h3", { text: "UI 強調色" });
    this.renderAccentColorSettings(containerEl);

    containerEl.createEl("h3", { text: "封面快取" });

    new Setting(containerEl)
      .setName("WebP 與書脊顏色")
      .setDesc(this.plugin.coverCache?.summaryText() || "封面服務尚未啟動")
      .addButton((button) => button
        .setButtonText("檢查並修復")
        .onClick(async () => {
          button.setDisabled(true);
          await this.plugin.coverCache?.reconcileAll({ verify: true, notify: true });
          this.display();
        }))
      .addButton((button) => button
        .setButtonText("完整驗證")
        .onClick(async () => {
          button.setDisabled(true);
          await this.plugin.coverCache?.reconcileAll({ verify: true, notify: true });
          this.display();
        }));

    new Setting(containerEl)
      .setName("清理舊快取")
      .setDesc("不會在背景自動刪檔；確認所有書籍的新版 WebP 完整後，才清除已標記的舊封面與 V1 快取。")
      .addButton((button) => button
        .setButtonText("安全清理")
        .setWarning()
        .onClick(async () => {
          button.setDisabled(true);
          try {
            const result = await this.plugin.coverCache?.cleanupUnused({ includeLegacy: true });
            new Notice(`已清理 ${result.removedAssets + result.legacy} 張封面與 ${result.removedMetadata} 筆資料`);
          } catch (error) {
            new Notice(error?.message || String(error));
          }
          this.display();
        }));

    containerEl.createEl("h3", { text: "資料夾路徑" });

    new Setting(containerEl).setName("書籍資料夾").addText((text) =>
      text.setValue(this.plugin.settings.booksFolder).onChange(async (v) => {
        this.plugin.settings.booksFolder = v.replace(/\/+$/, "");
        await this.plugin.saveSettings();
        this.plugin.coverCache?.scheduleReconcile(1200);
      }),
    );

    new Setting(containerEl).setName("閱讀紀錄資料夾").addText((text) =>
      text
        .setValue(this.plugin.settings.readingLogsFolder)
        .onChange(async (v) => {
          this.plugin.settings.readingLogsFolder = v.replace(/\/+$/, "");
          await this.plugin.saveSettings();
        }),
    );

    new Setting(containerEl).setName("時間片段資料夾").addText((text) =>
      text
        .setValue(this.plugin.settings.timeSlicesFolder)
        .onChange(async (v) => {
          this.plugin.settings.timeSlicesFolder = v.replace(/\/+$/, "");
          await this.plugin.saveSettings();
        }),
    );
  }
}
