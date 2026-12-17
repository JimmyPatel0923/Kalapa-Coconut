import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  FLAVOURS,
  clamp,
  easeInOutCubic,
  easeOutBack,
  easeOutQuart,
  getHeroFrameRect,
  lerp,
  sampleTable,
  seg,
  type ViewportMetrics,
} from './constants';

export interface JarPose {
  x: number;
  y: number;
  h: number;
  rz: number;
}

interface JarMaterialEntry {
  mat: THREE.MeshStandardMaterial;
  baseColor: THREE.Color;
}

interface JarInstance {
  index: number;
  root: THREE.Group;
  spin: THREE.Group;
  lidGroup: THREE.Group;
  bodyRadius: number;
  bodyAspect: number;
  materials: JarMaterialEntry[];
  textures: THREE.Texture[];
  ready: boolean;
}

const SLOT_X_DESKTOP = [0, 0.17, 0.29, 0.39, 0.475, 0.55] as const;
const SLOT_X_MOBILE = [0, 0.62, 1.05, 1.4, 1.7, 2.0] as const;
const SLOT_SCALE = [1, 0.68, 0.64, 0.6, 0.57, 0.54] as const;

const _tmpVec = new THREE.Vector3();

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function dequantizeAttribute(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  itemSize: number
): THREE.BufferAttribute {
  const count = attr.count;
  const arr = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    arr[i * itemSize] = attr.getX(i);
    if (itemSize > 1) arr[i * itemSize + 1] = attr.getY(i);
    if (itemSize > 2) arr[i * itemSize + 2] = attr.getZ(i);
    if (itemSize > 3) arr[i * itemSize + 3] = attr.getW(i);
  }
  return new THREE.BufferAttribute(arr, itemSize);
}

function splitLidByCentroid(
  geo: THREE.BufferGeometry,
  yThreshold: number
): { bodyGeo: THREE.BufferGeometry; lidGeo: THREE.BufferGeometry } {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
  const idx = geo.getIndex();

  const triCount = idx ? idx.count / 3 : pos.count / 3;
  const bodyPos: number[] = [];
  const bodyNorm: number[] = [];
  const bodyUv: number[] = [];
  const lidPos: number[] = [];
  const lidNorm: number[] = [];
  const lidUv: number[] = [];

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    const cy = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3;
    const dstP = cy > yThreshold ? lidPos : bodyPos;
    const dstN = cy > yThreshold ? lidNorm : bodyNorm;
    const dstU = cy > yThreshold ? lidUv : bodyUv;

    const verts = [i0, i1, i2];
    for (let k = 0; k < 3; k++) {
      const vi = verts[k];
      dstP.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
      if (norm) dstN.push(norm.getX(vi), norm.getY(vi), norm.getZ(vi));
      if (uv) dstU.push(uv.getX(vi), uv.getY(vi));
    }
  }

  const makeGeo = (p: number[], n: number[], u: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    if (n.length > 0) g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    else g.computeVertexNormals();
    if (u.length > 0) g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    return g;
  };

  return {
    bodyGeo: makeGeo(bodyPos, bodyNorm, bodyUv),
    lidGeo: makeGeo(lidPos, lidNorm, lidUv),
  };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = url;
  });
}

function buildCrispLabelCanvas(img: HTMLImageElement, bodyRadius: number): HTMLCanvasElement | null {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  if (W < 100 || H < 100) return null;

  const srcCv = document.createElement('canvas');
  srcCv.width = W;
  srcCv.height = H;
  const srcCtx = srcCv.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return null;
  srcCtx.drawImage(img, 0, 0);
  const srcData = srcCtx.getImageData(0, 0, W, H).data;

  const getBg = (y: number): [number, number, number] => {
    const iL = (y * W + 40) * 4;
    const iR = (y * W + (W - 41)) * 4;
    return [
      (srcData[iL] + srcData[iR]) * 0.5,
      (srcData[iL + 1] + srcData[iR + 1]) * 0.5,
      (srcData[iL + 2] + srcData[iR + 2]) * 0.5,
    ];
  };

  // Step 1: Find jar silhouette with pixel threshold 70 against bg at x=40 and x=W-41
  let jarTop = -1;
  let jarBot = -1;
  const xMinScan = 41;
  const xMaxScan = W - 42;
  for (let y = 0; y < H; y++) {
    const [bgR, bgG, bgB] = getBg(y);
    let found = false;
    for (let x = xMinScan; x <= xMaxScan; x += 2) {
      const idx = (y * W + x) * 4;
      const dr = srcData[idx] - bgR;
      const dg = srcData[idx + 1] - bgG;
      const db = srcData[idx + 2] - bgB;
      if (Math.hypot(dr, dg, db) > 70) {
        found = true;
        break;
      }
    }
    if (found) {
      if (jarTop < 0) jarTop = y;
      jarBot = y;
    }
  }
  if (jarTop < 0 || jarBot <= jarTop + 20) return null;

  const jarH = jarBot - jarTop;
  // Step 2: Label spans jar height fractions 0.330 to 0.804
  const labTop = jarTop + 0.33 * jarH;
  const labBot = jarTop + 0.804 * jarH;
  const labMid = Math.round((labTop + labBot) * 0.5);

  // Step 3: Find label left & right edges at its middle row (threshold 60)
  const [midBgR, midBgG, midBgB] = getBg(labMid);
  let labL = -1;
  let labR = -1;
  for (let x = xMinScan; x <= xMaxScan; x++) {
    const idx = (labMid * W + x) * 4;
    const dist = Math.hypot(srcData[idx] - midBgR, srcData[idx + 1] - midBgG, srcData[idx + 2] - midBgB);
    if (dist > 60) {
      labL = x;
      break;
    }
  }
  for (let x = xMaxScan; x >= xMinScan; x--) {
    const idx = (labMid * W + x) * 4;
    const dist = Math.hypot(srcData[idx] - midBgR, srcData[idx + 1] - midBgG, srcData[idx + 2] - midBgB);
    if (dist > 60) {
      labR = x;
      break;
    }
  }
  if (labL < 0 || labR <= labL + 20) return null;

  const cx = (labL + labR) * 0.5;
  const rPx = (labR - labL) * 0.5;

  // Step 4: Unwrap label onto a 2048-wide canvas
  const outW = 2048;
  const outH = Math.max(64, Math.round(outW / ((2 * Math.PI * bodyRadius * 1.012) / 0.5)));

  const rawR = new Float32Array(outW * outH);
  const rawG = new Float32Array(outW * outH);
  const rawB = new Float32Array(outW * outH);
  const colAlpha = new Float32Array(outW);

  const maxDeg = 74;
  const fadeStartDeg = 64;
  let uMin = outW;
  let uMax = -1;

  for (let u = 0; u < outW; u++) {
    const theta = (u / outW - 0.5) * Math.PI * 2;
    const absDeg = Math.abs(theta) * (180 / Math.PI);
    if (absDeg > maxDeg) continue;

    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;

    const alpha = absDeg <= fadeStartDeg ? 1 : clamp((maxDeg - absDeg) / 10, 0, 1);
    colAlpha[u] = alpha;

    const sx = clamp(cx + Math.sin(theta) * rPx, 0, W - 1.001);
    const x0 = Math.floor(sx);
    const x1 = Math.min(W - 1, x0 + 1);
    const fx = sx - x0;

    for (let v = 0; v < outH; v++) {
      const sy = clamp(labTop + (v / (outH - 1)) * (labBot - labTop), 0, H - 1.001);
      const y0 = Math.floor(sy);
      const y1 = Math.min(H - 1, y0 + 1);
      const fy = sy - y0;

      const i00 = (y0 * W + x0) * 4;
      const i10 = (y0 * W + x1) * 4;
      const i01 = (y1 * W + x0) * 4;
      const i11 = (y1 * W + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const o = v * outW + u;
      rawR[o] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      rawG[o] = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
      rawB[o] = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
    }
  }

  if (uMax <= uMin) return null;

  // Step 5: Flatten studio shading from plain-paper rows near top of label (0.04..0.10)
  const vStart = Math.max(0, Math.floor(outH * 0.04));
  const vEnd = Math.min(outH - 1, Math.max(vStart + 1, Math.floor(outH * 0.1)));
  let prof = new Float32Array(outW);

  for (let u = uMin; u <= uMax; u++) {
    let sum = 0;
    let cnt = 0;
    for (let v = vStart; v <= vEnd; v++) {
      const o = v * outW + u;
      sum += 0.299 * rawR[o] + 0.587 * rawG[o] + 0.114 * rawB[o];
      cnt++;
    }
    prof[u] = cnt > 0 ? sum / cnt : 128;
  }

  // Smooth 3 times with ±20 px box filter
  for (let pass = 0; pass < 3; pass++) {
    const next = new Float32Array(outW);
    for (let u = uMin; u <= uMax; u++) {
      const lo = Math.max(uMin, u - 20);
      const hi = Math.min(uMax, u + 20);
      let s = 0;
      for (let k = lo; k <= hi; k++) s += prof[k];
      next[u] = s / (hi - lo + 1);
    }
    prof = next;
  }

  let pmax = 1;
  for (let u = uMin; u <= uMax; u++) {
    if (prof[u] > pmax) pmax = prof[u];
  }

  const colGain = new Float32Array(outW);
  for (let u = uMin; u <= uMax; u++) {
    colGain[u] = clamp(pmax / Math.max(prof[u], 1), 1, 1.7);
  }

  // Compute median kraft colour from flattened plain-paper rows (0.04..0.10) within |theta| <= 50°
  const sampleR: number[] = [];
  const sampleG: number[] = [];
  const sampleB: number[] = [];
  for (let u = uMin; u <= uMax; u += 2) {
    const absDeg = Math.abs((u / outW - 0.5) * 360);
    if (absDeg > 50) continue;
    const g = colGain[u];
    for (let v = vStart; v <= vEnd; v++) {
      const o = v * outW + u;
      sampleR.push(clamp(rawR[o] * g, 0, 255));
      sampleG.push(clamp(rawG[o] * g, 0, 255));
      sampleB.push(clamp(rawB[o] * g, 0, 255));
    }
  }
  sampleR.sort((a, b) => a - b);
  sampleG.sort((a, b) => a - b);
  sampleB.sort((a, b) => a - b);
  const midIdx = Math.floor(sampleR.length / 2);
  const kraftR = sampleR.length ? sampleR[midIdx] : 226;
  const kraftG = sampleG.length ? sampleG[midIdx] : 213;
  const kraftB = sampleB.length ? sampleB[midIdx] : 192;

  const outCv = document.createElement('canvas');
  outCv.width = outW;
  outCv.height = outH;
  const outCtx = outCv.getContext('2d');
  if (!outCtx) return null;

  const outImg = outCtx.createImageData(outW, outH);
  const dst = outImg.data;

  for (let v = 0; v < outH; v++) {
    for (let u = 0; u < outW; u++) {
      const p = (v * outW + u) * 4;
      const a = colAlpha[u];
      if (a <= 0) {
        dst[p] = kraftR;
        dst[p + 1] = kraftG;
        dst[p + 2] = kraftB;
        dst[p + 3] = 255;
      } else {
        const o = v * outW + u;
        const g = colGain[u];
        const rr = clamp(rawR[o] * g, 0, 255);
        const gg = clamp(rawG[o] * g, 0, 255);
        const bb = clamp(rawB[o] * g, 0, 255);
        dst[p] = Math.round(kraftR + (rr - kraftR) * a);
        dst[p + 1] = Math.round(kraftG + (gg - kraftG) * a);
        dst[p + 2] = Math.round(kraftB + (bb - kraftB) * a);
        dst[p + 3] = 255;
      }
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCv;
}

export class Jars3DStage {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private envTex: THREE.Texture;
  private isSoftwareGl: boolean;

  private jars: Array<JarInstance | null> = FLAVOURS.map(() => null);
  private readyCount = 0;
  private destroyed = false;

  private lastT = -999;
  private lastVW = 0;
  private lastVH = 0;
  private lastReadyCount = -1;
  private lastVisibleMask = -1;
  private forceRender = true;
  private onReadyChange: () => void;

  constructor(canvas: HTMLCanvasElement, onReadyChange: () => void) {
    this.canvas = canvas;
    this.onReadyChange = onReadyChange;
    this.isSoftwareGl = detectSoftwareGl();

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);

    this.scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTex;
    pmrem.dispose();

    const dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
    dirLight.position.set(-3, 5, 6);
    this.scene.add(dirLight);

    this.camera = new THREE.PerspectiveCamera(18, window.innerWidth / window.innerHeight, 0.1, 100);
    this.camera.position.set(0, 0, 10);
    this.camera.lookAt(0, 0, 0);

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault();
  };

  private handleContextRestored = () => {
    this.forceRender = true;
    this.onReadyChange();
  };

  getHeroAspect(): number {
    return this.jars[0]?.bodyAspect || 0.735;
  }

  getHeroPose(vp: ViewportMetrics): JarPose {
    const rect = getHeroFrameRect(vp);
    const bodyWidth = 0.209 * rect.dw;
    const h = bodyWidth / this.getHeroAspect();
    const x = rect.dx + 0.4995 * rect.dw;
    const y = rect.dy + 0.8 * rect.dh - h * 0.5;
    return { x, y, h, rz: 0 };
  }

  getOrbitPose(vp: ViewportMetrics): JarPose {
    if (vp.isMobile) {
      return { x: vp.VW / 2, y: 0.4 * vp.VH, h: 210 * vp.uM, rz: -15 };
    }
    return { x: vp.VW / 2, y: 0.455 * vp.VH, h: 420 * vp.U, rz: -15 };
  }

  getCarouselPose(vp: ViewportMetrics): JarPose {
    if (vp.isMobile) {
      return { x: vp.VW / 2, y: 0.43 * vp.VH, h: 230 * vp.uM, rz: 0 };
    }
    return { x: vp.VW / 2, y: 0.45 * vp.VH, h: 340 * vp.U, rz: 0 };
  }

  async loadAll(): Promise<void> {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder as unknown as Parameters<GLTFLoader['setMeshoptDecoder']>[0]);

    const allTextures: THREE.Texture[] = [];

    // Load jars one at a time, waiting one frame between heavy steps
    for (let i = 0; i < FLAVOURS.length; i++) {
      if (this.destroyed) return;
      const flavour = FLAVOURS[i];
      try {
        const gltf = await loader.loadAsync(flavour.glb);
        if (this.destroyed) return;
        await nextFrame();

        let sourceMesh: THREE.Mesh | null = null;
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((obj) => {
          if (!sourceMesh && (obj as THREE.Mesh).isMesh) {
            sourceMesh = obj as THREE.Mesh;
          }
        });
        if (!sourceMesh) continue;

        const mesh = sourceMesh as THREE.Mesh;
        const rawGeo = mesh.geometry;
        const cleanGeo = new THREE.BufferGeometry();

        const posAttr = rawGeo.getAttribute('position');
        if (posAttr) cleanGeo.setAttribute('position', dequantizeAttribute(posAttr, 3));
        const normAttr = rawGeo.getAttribute('normal');
        if (normAttr) cleanGeo.setAttribute('normal', dequantizeAttribute(normAttr, 3));
        const uvAttr = rawGeo.getAttribute('uv');
        if (uvAttr) cleanGeo.setAttribute('uv', dequantizeAttribute(uvAttr, 2));
        if (rawGeo.index) {
          cleanGeo.setIndex(rawGeo.index.clone());
        }

        cleanGeo.applyMatrix4(mesh.matrixWorld);
        cleanGeo.computeBoundingBox();
        const box = cleanGeo.boundingBox!;
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const scaleY = size.y > 0 ? 1 / size.y : 1;

        cleanGeo.translate(-center.x, -center.y, -center.z);
        cleanGeo.scale(scaleY, scaleY, scaleY);

        // Widest radius in y in [-0.17, 0.07]
        const p = cleanGeo.getAttribute('position') as THREE.BufferAttribute;
        let maxBodyRadius = 0;
        for (let vi = 0; vi < p.count; vi++) {
          const vy = p.getY(vi);
          if (vy >= -0.17 && vy <= 0.07) {
            const r = Math.hypot(p.getX(vi), p.getZ(vi));
            if (r > maxBodyRadius) maxBodyRadius = r;
          }
        }
        if (maxBodyRadius < 0.1) maxBodyRadius = 0.3675;
        const bodyAspect = maxBodyRadius * 2;

        const { bodyGeo, lidGeo } = splitLidByCentroid(cleanGeo, 0.365);
        cleanGeo.dispose();

        const rawMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const bodyMat = rawMat.clone() as THREE.MeshStandardMaterial;
        const lidMat = rawMat.clone() as THREE.MeshStandardMaterial;

        const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
        const lidMesh = new THREE.Mesh(lidGeo, lidMat);

        const root = new THREE.Group();
        const spin = new THREE.Group();
        const lidGroup = new THREE.Group();

        lidGroup.add(lidMesh);
        spin.add(bodyMesh);
        spin.add(lidGroup);
        root.add(spin);
        root.visible = false;

        const materials: JarMaterialEntry[] = [
          { mat: bodyMat, baseColor: bodyMat.color.clone() },
          { mat: lidMat, baseColor: lidMat.color.clone() },
        ];
        const textures: THREE.Texture[] = [];
        if (bodyMat.map) textures.push(bodyMat.map);
        if (bodyMat.normalMap) textures.push(bodyMat.normalMap);
        if (bodyMat.roughnessMap) textures.push(bodyMat.roughnessMap);

        await nextFrame();
        if (this.destroyed) return;

        // Build crisp label band from the jar's still image
        try {
          const stillImg = await loadImage(flavour.still);
          if (this.destroyed) return;
          await nextFrame();
          const labelCanvas = buildCrispLabelCanvas(stillImg, maxBodyRadius);
          if (labelCanvas) {
            const labelTex = new THREE.CanvasTexture(labelCanvas);
            labelTex.colorSpace = THREE.SRGBColorSpace;
            labelTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
            labelTex.needsUpdate = true;

            const yTop = 0.5 - 0.33 + 0.01;
            const yBot = 0.5 - 0.804 - 0.01;
            const cylH = yTop - yBot;
            const yCenter = (yTop + yBot) * 0.5;
            const cylR = maxBodyRadius * 1.012;

            const cylGeo = new THREE.CylinderGeometry(cylR, cylR, cylH, 160, 1, true, -Math.PI, Math.PI * 2);
            const labelMat = new THREE.MeshStandardMaterial({
              map: labelTex,
              roughness: 0.86,
              metalness: 0,
            });
            const labelMesh = new THREE.Mesh(cylGeo, labelMat);
            labelMesh.position.y = yCenter;
            spin.add(labelMesh);

            materials.push({ mat: labelMat, baseColor: labelMat.color.clone() });
            textures.push(labelTex);
          }
        } catch {
          // Still fallback: GLB texture remains visible
        }

        if (this.destroyed) return;
        this.scene.add(root);
        this.jars[i] = {
          index: i,
          root,
          spin,
          lidGroup,
          bodyRadius: maxBodyRadius,
          bodyAspect,
          materials,
          textures,
          ready: true,
        };
        this.readyCount++;
        allTextures.push(...textures);
        this.forceRender = true;
        this.onReadyChange();

        await nextFrame();
      } catch {
        // Keep loading remaining jars if one fails
      }
    }

    if (this.destroyed) return;

    // Pre-upload every texture, one per frame
    const seen = new Set<THREE.Texture>();
    for (const tex of allTextures) {
      if (this.destroyed) return;
      if (seen.has(tex)) continue;
      seen.add(tex);
      this.renderer.initTexture(tex);
      await nextFrame();
    }

    // Run compileAsync with every jar briefly visible to eliminate first-use hitches
    if (!this.destroyed && !this.isSoftwareGl) {
      const prevVis = this.jars.map((j) => (j ? j.root.visible : false));
      for (const j of this.jars) {
        if (j) j.root.visible = true;
      }
      try {
        await this.renderer.compileAsync(this.scene, this.camera);
      } catch {
        this.renderer.compile(this.scene, this.camera);
      }
      if (!this.destroyed) {
        for (let i = 0; i < this.jars.length; i++) {
          const j = this.jars[i];
          if (j) j.root.visible = prevVis[i];
        }
        this.forceRender = true;
        this.onReadyChange();
      }
    }
  }

  private setJarBrightness(jar: JarInstance, brightness: number): void {
    for (let i = 0; i < jar.materials.length; i++) {
      const entry = jar.materials[i];
      entry.mat.color.copy(entry.baseColor).multiplyScalar(brightness);
    }
  }

  private applyPose(jar: JarInstance, pose: JarPose, WPP: number, vp: ViewportMetrics): void {
    _tmpVec.set((pose.x - vp.VW / 2) * WPP, (vp.VH / 2 - pose.y) * WPP, 0);
    jar.root.position.copy(_tmpVec);
    jar.root.scale.setScalar(pose.h * WPP);
    jar.root.rotation.set(0, 0, (pose.rz * Math.PI) / 180);
  }

  update(T: number, vp: ViewportMetrics): void {
    const anyActiveWindow = T > 0 && T <= 8.45 && this.readyCount > 0;
    if (!anyActiveWindow) {
      this.canvas.style.visibility = 'hidden';
      this.lastVisibleMask = 0;
      return;
    }

    const resized = vp.VW !== this.lastVW || vp.VH !== this.lastVH;
    if (resized) {
      this.renderer.setSize(vp.VW, vp.VH, false);
      this.camera.aspect = vp.VW / Math.max(1, vp.VH);
      this.camera.updateProjectionMatrix();
    }

    const exitOpacity = 1 - seg(T, 8.25, 8.45);
    this.canvas.style.opacity = String(exitOpacity);

    const WPP = (2 * 10 * Math.tan((9 * Math.PI) / 180)) / Math.max(1, vp.VH);
    const heroPose = this.getHeroPose(vp);
    const orbitPose = this.getOrbitPose(vp);
    const carPose = this.getCarouselPose(vp);

    let visibleMask = 0;

    if (T <= 2) {
      // Only jar 0 is visible
      for (let i = 0; i < this.jars.length; i++) {
        const jar = this.jars[i];
        if (!jar) continue;
        if (i !== 0) {
          jar.root.visible = false;
          continue;
        }
        jar.root.visible = true;
        visibleMask |= 1;

        let pose: JarPose;
        if (T <= 1) {
          pose = heroPose;
          if (T < 0.45) {
            jar.lidGroup.visible = false;
            jar.lidGroup.position.y = 0;
          } else {
            jar.lidGroup.visible = true;
            const lp = seg(T, 0.45, 0.85);
            const lift = (1 - easeOutBack(lp, 1.15)) * ((pose.y + pose.h) / pose.h + 0.2);
            jar.lidGroup.position.y = lift;
          }
        } else {
          const e = easeInOutCubic(seg(T, 1, 1.4));
          pose = {
            x: lerp(heroPose.x, orbitPose.x, e),
            y: lerp(heroPose.y, orbitPose.y, e),
            h: lerp(heroPose.h, orbitPose.h, e),
            rz: lerp(heroPose.rz, orbitPose.rz, e),
          };
          jar.lidGroup.visible = true;
          jar.lidGroup.position.y = 0;
        }

        this.applyPose(jar, pose, WPP, vp);
        jar.spin.rotation.y = 0;
        this.setJarBrightness(jar, 1);
      }
    } else if (T < 3) {
      // 2 < T < 3: centre jar moves orbit -> carousel, jars 1..5 slide in from right spinning
      const slotTable = vp.isMobile ? SLOT_X_MOBILE : SLOT_X_DESKTOP;
      const slotMult = vp.isMobile ? 0.55 * vp.VW : vp.VW;
      const eCenter = easeInOutCubic(seg(T, 2.2, 2.8));

      for (let i = 0; i < this.jars.length; i++) {
        const jar = this.jars[i];
        if (!jar) continue;
        jar.lidGroup.visible = true;
        jar.lidGroup.position.y = 0;

        if (i === 0) {
          jar.root.visible = true;
          visibleMask |= 1;
          const pose: JarPose = {
            x: lerp(orbitPose.x, carPose.x, eCenter),
            y: lerp(orbitPose.y, carPose.y, eCenter),
            h: lerp(orbitPose.h, carPose.h, eCenter),
            rz: lerp(orbitPose.rz, carPose.rz, eCenter),
          };
          this.applyPose(jar, pose, WPP, vp);
          jar.spin.rotation.y = 0;
          this.setJarBrightness(jar, 1);
        } else {
          const rawP = clamp(seg(T, 2.3, 3) * 1.3 - 0.06 * i, 0, 1);
          if (rawP <= 0) {
            jar.root.visible = false;
            continue;
          }
          jar.root.visible = true;
          visibleMask |= 1 << i;

          const e = easeOutQuart(rawP);
          const d = i;
          const absD = Math.abs(d);
          const slotX = sampleTable(slotTable, absD) * slotMult;
          const scale = sampleTable(SLOT_SCALE, absD);
          const x = carPose.x + slotX + (1 - e) * 0.75 * vp.VW;
          const y = carPose.y - (1 - scale) * carPose.h * 0.06;
          const rz = -(12 * Math.min(absD, 1) + 2 * Math.max(absD - 1, 0));
          const bright = Math.max(0.18, lerp(1, 0.3, clamp(absD, 0, 1)) - 0.04 * Math.max(absD - 1, 0));
          const entryTurn = (1 - e) * Math.PI * 2;
          const inward = clamp(d * 0.22, -0.5, 0.5);

          this.applyPose(jar, { x, y, h: carPose.h * scale, rz }, WPP, vp);
          jar.spin.rotation.y = entryTurn - inward;
          this.setJarBrightness(jar, bright);
        }
      }
    } else {
      // T >= 3: Carousel row
      const slotTable = vp.isMobile ? SLOT_X_MOBILE : SLOT_X_DESKTOP;
      const slotMult = vp.isMobile ? 0.55 * vp.VW : vp.VW;

      let frac = 0;
      let pos = 5;
      if (T < 8) {
        const k = Math.min(Math.floor(T - 3), 4);
        frac = T - 3 - k;
        pos = k + easeOutQuart(frac);
      } else {
        frac = 0;
        pos = 5;
      }

      const glideSpin = T < 8 && frac > 0 ? -Math.PI * 2 * (1 - easeOutQuart(frac)) : 0;

      for (let i = 0; i < this.jars.length; i++) {
        const jar = this.jars[i];
        if (!jar) continue;
        jar.root.visible = true;
        visibleMask |= 1 << i;
        jar.lidGroup.visible = true;
        jar.lidGroup.position.y = 0;

        const d = i - pos;
        const absD = Math.abs(d);
        const signD = d === 0 ? 0 : d > 0 ? 1 : -1;

        const slotX = signD * sampleTable(slotTable, absD) * slotMult;
        const scale = sampleTable(SLOT_SCALE, absD);
        const x = carPose.x + slotX;
        const y = carPose.y - (1 - scale) * carPose.h * 0.06;
        let rz = -signD * (12 * Math.min(absD, 1) + 2 * Math.max(absD - 1, 0));
        if (absD < 0.5 && T < 8 && frac > 0) {
          rz += Math.sin(Math.PI * 2 * frac) * (1 - frac) * 5;
        }

        const bright = Math.max(0.18, lerp(1, 0.3, clamp(absD, 0, 1)) - 0.04 * Math.max(absD - 1, 0));
        const inward = clamp(d * 0.22, -0.5, 0.5);

        this.applyPose(jar, { x, y, h: carPose.h * scale, rz }, WPP, vp);
        jar.spin.rotation.y = glideSpin - inward;
        this.setJarBrightness(jar, bright);
      }
    }

    if (visibleMask === 0) {
      this.canvas.style.visibility = 'hidden';
      this.lastVisibleMask = 0;
      return;
    }

    this.canvas.style.visibility = 'visible';

    const needsRender =
      this.forceRender ||
      resized ||
      T !== this.lastT ||
      this.readyCount !== this.lastReadyCount ||
      visibleMask !== this.lastVisibleMask;

    if (needsRender) {
      this.renderer.render(this.scene, this.camera);
      this.lastT = T;
      this.lastVW = vp.VW;
      this.lastVH = vp.VH;
      this.lastReadyCount = this.readyCount;
      this.lastVisibleMask = visibleMask;
      this.forceRender = false;
    }
  }

  dispose(): void {
    this.destroyed = true;
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    for (const jar of this.jars) {
      if (!jar) continue;
      jar.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
        }
      });
      for (const entry of jar.materials) entry.mat.dispose();
      for (const tex of jar.textures) tex.dispose();
    }
    this.envTex.dispose();
    this.renderer.dispose();
  }
}
