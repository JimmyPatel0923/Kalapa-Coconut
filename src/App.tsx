import { useEffect, useRef, useState } from 'react';
import {
  ASSETS,
  CALLOUTS,
  CHUNKS,
  COLORS,
  FLAVOURS,
  SEG_DURATIONS,
  clamp,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  easeOutQuart,
  getViewportMetrics,
  lerp,
  mixHex,
  seg,
  type ViewportMetrics,
} from './constants';
import { HeroVideoPipeline } from './heroVideo';
import { Jars3DStage } from './jars3d';

type Lang = 'EN' | 'ID';

interface BasketItem {
  key: string;
  qty: number;
}

class PixelDissolveCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cols = 0;
  private rows = 0;
  private cs = 12;
  private rand = new Float32Array(0);
  private gridVW = 0;
  private gridVH = 0;

  private lastP = -1;
  private lastColor = '';
  private lastCx = -1;
  private lastCy = -1;
  private lastVW = 0;
  private lastVH = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable for dissolve canvas');
    this.ctx = ctx;
  }

  private ensureGrid(VW: number, VH: number): void {
    if (VW === this.gridVW && VH === this.gridVH) return;
    this.gridVW = VW;
    this.gridVH = VH;
    this.cs = Math.max(9, Math.round(0.012 * VW));
    this.cols = Math.ceil(VW / this.cs);
    this.rows = Math.ceil(VH / this.cs);
    this.rand = new Float32Array(this.cols * this.rows);

    // Park-Miller generator seeded with 7
    let seed = 7;
    for (let i = 0; i < this.rand.length; i++) {
      seed = (seed * 16807) % 2147483647;
      this.rand[i] = (seed - 1) / 2147483646;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.round(VW * dpr));
    this.canvas.height = Math.max(1, Math.round(VH * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw(pRaw: number, color: string, cx: number, cy: number, VW: number, VH: number, reducedMotion: boolean): void {
    const p = reducedMotion ? (pRaw >= 0.5 ? 1 : 0) : clamp(pRaw, 0, 1);

    if (p <= 0) {
      if (this.lastP !== 0) {
        this.canvas.style.visibility = 'hidden';
        this.lastP = 0;
      }
      return;
    }

    const rcx = Math.round(cx);
    const rcy = Math.round(cy);
    if (
      p === this.lastP &&
      color === this.lastColor &&
      rcx === this.lastCx &&
      rcy === this.lastCy &&
      VW === this.lastVW &&
      VH === this.lastVH
    ) {
      return;
    }

    this.ensureGrid(VW, VH);
    this.canvas.style.visibility = 'visible';

    const ctx = this.ctx;
    ctx.clearRect(0, 0, VW, VH);
    ctx.fillStyle = color;

    if (p >= 1) {
      ctx.fillRect(0, 0, VW, VH);
    } else {
      const cs = this.cs;
      const half = cs * 0.5;
      const maxDist = Math.max(
        Math.hypot(cx, cy),
        Math.hypot(VW - cx, cy),
        Math.hypot(cx, VH - cy),
        Math.hypot(VW - cx, VH - cy),
        1
      );
      const invMax = 0.6 / maxDist;
      const cols = this.cols;
      const rows = this.rows;
      const rand = this.rand;

      for (let r = 0; r < rows; r++) {
        const y = r * cs;
        const dy = y + half - cy;
        const dy2 = dy * dy;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const x = c * cs;
          const dx = x + half - cx;
          const threshold = Math.sqrt(dx * dx + dy2) * invMax + 0.4 * rand[rowOff + c];
          if (threshold < p) {
            ctx.fillRect(x, y, cs + 1, cs + 1);
          }
        }
      }
    }

    this.lastP = p;
    this.lastColor = color;
    this.lastCx = rcx;
    this.lastCy = rcy;
    this.lastVW = VW;
    this.lastVH = VH;
  }
}

export default function App() {
  const [lang, setLang] = useState<Lang>('EN');
  const [menuOpen, setMenuOpen] = useState(false);
  const [basketOpen, setBasketOpen] = useState(false);
  const [basket, setBasket] = useState<BasketItem[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const langRef = useRef<Lang>('EN');
  const overlayOpenRef = useRef(false);
  const activeFlavourIdxRef = useRef(0);
  const jumpToStateRef = useRef<(targetT: number, heroVal?: number) => void>(() => {});
  const carouselStepRef = useRef<(dir: 1 | -1) => void>(() => {});

  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  useEffect(() => {
    overlayOpenRef.current = menuOpen || basketOpen;
  }, [menuOpen, basketOpen]);

  // DOM refs for the 15-layer stack
  const stageRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const heroImgRef = useRef<HTMLImageElement>(null);
  const heroCvRef = useRef<HTMLCanvasElement>(null);
  const storyLayerRef = useRef<HTMLDivElement>(null);
  const storyVidRef = useRef<HTMLVideoElement>(null);
  const dissARef = useRef<HTMLCanvasElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const orbitBackRef = useRef<HTMLDivElement>(null);
  const orbitRingRef = useRef<SVGSVGElement>(null);
  const orbitCircleRef = useRef<SVGCircleElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const orbitRef = useRef<HTMLDivElement>(null);
  const orbitTitleRef = useRef<HTMLHeadingElement>(null);
  const orbitSubRef = useRef<HTMLParagraphElement>(null);
  const calloutRefs = useRef<Array<HTMLDivElement | null>>([]);
  const chunksLayerRef = useRef<HTMLDivElement>(null);
  const chunkRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dissBRef = useRef<HTMLCanvasElement>(null);
  const carRef = useRef<HTMLDivElement>(null);
  const carTitleRef = useRef<HTMLHeadingElement>(null);
  const carSubRef = useRef<HTMLParagraphElement>(null);
  const carNameRef = useRef<HTMLParagraphElement>(null);
  const carDescRef = useRef<HTMLParagraphElement>(null);
  const carControlsRef = useRef<HTMLDivElement>(null);
  const carPrevRef = useRef<HTMLButtonElement>(null);
  const carNextRef = useRef<HTMLButtonElement>(null);
  const storyUIRef = useRef<HTMLDivElement>(null);
  const storyTitleRef = useRef<HTMLHeadingElement>(null);
  const storyItemRefs = useRef<Array<HTMLElement | null>>([]);
  const navRef = useRef<HTMLElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);

  const addFlavourToBasket = (flavourIndex: number) => {
    const fl = FLAVOURS[clamp(flavourIndex, 0, FLAVOURS.length - 1)];
    setBasket((prev) => {
      const existing = prev.find((item) => item.key === fl.key);
      if (existing) {
        return prev.map((item) => (item.key === fl.key ? { ...item, qty: item.qty + 1 } : item));
      }
      return [...prev, { key: fl.key, qty: 1 }];
    });
    setToast(`${fl.name} Kaya added to basket`);
  };

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    const stage = stageRef.current;
    const bg = bgRef.current;
    const heroImg = heroImgRef.current;
    const heroCv = heroCvRef.current;
    const storyLayer = storyLayerRef.current;
    const storyVid = storyVidRef.current;
    const dissACv = dissARef.current;
    const glowEl = glowRef.current;
    const orbitBack = orbitBackRef.current;
    const orbitRing = orbitRingRef.current;
    const orbitCircle = orbitCircleRef.current;
    const glCv = glRef.current;
    const orbitEl = orbitRef.current;
    const orbitTitle = orbitTitleRef.current;
    const orbitSub = orbitSubRef.current;
    const chunksLayer = chunksLayerRef.current;
    const dissBCv = dissBRef.current;
    const carEl = carRef.current;
    const carTitle = carTitleRef.current;
    const carSub = carSubRef.current;
    const carName = carNameRef.current;
    const carDesc = carDescRef.current;
    const carControls = carControlsRef.current;
    const carPrev = carPrevRef.current;
    const carNext = carNextRef.current;
    const storyUI = storyUIRef.current;
    const storyTitle = storyTitleRef.current;
    const navEl = navRef.current;
    const hintEl = hintRef.current;

    if (
      !stage ||
      !bg ||
      !heroImg ||
      !heroCv ||
      !storyLayer ||
      !storyVid ||
      !dissACv ||
      !glowEl ||
      !orbitBack ||
      !orbitRing ||
      !orbitCircle ||
      !glCv ||
      !orbitEl ||
      !orbitTitle ||
      !orbitSub ||
      !chunksLayer ||
      !dissBCv ||
      !carEl ||
      !carTitle ||
      !carSub ||
      !carName ||
      !carDesc ||
      !carControls ||
      !carPrev ||
      !carNext ||
      !storyUI ||
      !storyTitle ||
      !navEl ||
      !hintEl
    ) {
      return;
    }

    // Reduced motion listener
    const rmQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = rmQuery.matches;
    const onRmChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    rmQuery.addEventListener('change', onRmChange);

    // State machine variables
    let heroP = 0;
    let heroTarget = 0;
    let T = 0;
    let Tt = 0;
    let vp: ViewportMetrics = getViewportMetrics();
    let dirtyLayout = true;

    // Gesture & momentum state
    let lastWheelTime = 0;
    let recentPeak = 0;
    let lastStepTime = -9999;
    let lastStepWasCarousel = false;
    let queuedDir: -1 | 0 | 1 = 0;
    let queuedAt = 0;
    let heroLockUntilGestureEnd = false;

    // Touch state
    let touchActive = false;
    let touchLastY = 0;
    let touchAccumY = 0;
    let touchSteppedThisGesture = false;

    // Story lazy load state
    let storyLoaded = false;
    let storyPlaying = false;
    let lastSwappedFlavour = -1;
    let lastLangRendered: Lang = langRef.current;

    // Subsystems
    let frameDirty = true;
    const markDirty = () => {
      frameDirty = true;
    };

    const heroVideo = new HeroVideoPipeline(heroCv, heroImg, markDirty);
    const jars3D = new Jars3DStage(glCv, markDirty);
    const dissA = new PixelDissolveCanvas(dissACv);
    const dissB = new PixelDissolveCanvas(dissBCv);

    heroVideo.syncPosterLayout(vp);
    heroVideo.start();
    jars3D.loadAll();

    const syncStageClass = () => {
      stage.classList.toggle('is-mobile', vp.isMobile);
    };
    syncStageClass();

    const getCooldownMs = (currentT: number, dir: number): number => {
      const cur = Math.round(currentT);
      const next = clamp(cur + dir, 0, 9);
      const isCarouselMove = cur >= 3 && cur <= 8 && next >= 3 && next <= 8;
      return isCarouselMove || lastStepWasCarousel ? 1100 : 350;
    };

    const executeStep = (dir: 1 | -1, now: number) => {
      const cur = Math.round(T);
      const next = clamp(cur + dir, 0, 9);
      if (next === cur) return;
      if (cur === 1 && next === 0) {
        heroTarget = 0.97;
      }
      Tt = next;
      lastStepTime = now;
      lastStepWasCarousel = cur >= 3 && cur <= 8 && next >= 3 && next <= 8;
      frameDirty = true;
    };

    const requestStep = (dir: 1 | -1, now: number) => {
      const cooldown = getCooldownMs(T, dir);
      if (T === Tt && now - lastStepTime >= cooldown) {
        queuedDir = 0;
        executeStep(dir, now);
      } else {
        // Queue 1 deep, never dropped
        queuedDir = dir;
        queuedAt = now;
      }
    };

    jumpToStateRef.current = (targetT: number, heroVal?: number) => {
      const clamped = clamp(Math.round(targetT), 0, 9);
      queuedDir = 0;
      if (clamped === 0) {
        T = 0;
        Tt = 0;
        heroP = heroVal ?? 0;
        heroTarget = heroVal ?? 0;
      } else {
        heroP = 1;
        heroTarget = 1;
        T = clamped;
        Tt = clamped;
      }
      lastStepTime = performance.now();
      lastStepWasCarousel = clamped >= 3 && clamped <= 8;
      frameDirty = true;
    };

    carouselStepRef.current = (dir: 1 | -1) => {
      if (T !== Tt) return;
      const cur = Math.round(T);
      if (cur < 3 || cur > 8) return;
      const next = clamp(cur + dir, 3, 8);
      if (next === cur) return;
      Tt = next;
      lastStepTime = performance.now();
      lastStepWasCarousel = true;
      queuedDir = 0;
      frameDirty = true;
    };

    const onWheel = (e: WheelEvent) => {
      if (overlayOpenRef.current) return;
      e.preventDefault();

      const now = performance.now();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 40;
      else if (e.deltaMode === 2) dy *= vp.VH;
      if (dy === 0) return;

      const absDy = Math.abs(dy);
      const dtWheel = now - lastWheelTime;
      lastWheelTime = now;

      // Hero scrub while T = Tt = 0
      if (T === 0 && Tt === 0) {
        heroLockUntilGestureEnd = false;
        heroTarget = clamp(heroTarget + dy / 2400, 0, 1);
        recentPeak = Math.max(recentPeak * 0.9, absDy);

        if (heroTarget >= 1 && heroP > 0.985 && dy > 0) {
          Tt = 1;
          lastStepTime = now;
          lastStepWasCarousel = false;
          queuedDir = 0;
          heroLockUntilGestureEnd = true;
        }
        frameDirty = true;
        return;
      }

      // Prevent hero momentum tail from stepping past the lid
      const isIdleGap = dtWheel > 180;
      const isSpike = absDy > Math.max(14, 1.8 * recentPeak);
      const isSustained = absDy > 8 && now - lastStepTime > 1500;
      recentPeak = Math.max(recentPeak * 0.9, absDy);

      if (heroLockUntilGestureEnd) {
        if (isIdleGap || isSpike) {
          heroLockUntilGestureEnd = false;
        } else {
          return;
        }
      }

      if (isIdleGap || isSpike || isSustained) {
        const dir: 1 | -1 = dy > 0 ? 1 : -1;
        requestStep(dir, now);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (overlayOpenRef.current) return;
      if (e.touches.length !== 1) return;
      touchActive = true;
      touchLastY = e.touches[0].clientY;
      touchAccumY = 0;
      touchSteppedThisGesture = false;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (overlayOpenRef.current || !touchActive || e.touches.length !== 1) return;
      e.preventDefault();
      const now = performance.now();
      const y = e.touches[0].clientY;
      const delta = touchLastY - y; // positive = scroll down
      touchLastY = y;

      if (T === 0 && Tt === 0) {
        heroTarget = clamp(heroTarget + (delta * 2.4) / 2400, 0, 1);
        if (heroTarget >= 1 && heroP > 0.985 && delta > 0) {
          Tt = 1;
          lastStepTime = now;
          lastStepWasCarousel = false;
          touchSteppedThisGesture = true;
          queuedDir = 0;
        }
        frameDirty = true;
      } else if (!touchSteppedThisGesture) {
        touchAccumY += delta;
        if (Math.abs(touchAccumY) >= 70) {
          const dir: 1 | -1 = touchAccumY > 0 ? 1 : -1;
          touchSteppedThisGesture = true;
          requestStep(dir, now);
        }
      }
    };

    const onTouchEnd = () => {
      touchActive = false;
      touchAccumY = 0;
      touchSteppedThisGesture = false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setBasketOpen(false);
        return;
      }
      if (overlayOpenRef.current) return;

      const forwardKeys = e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ';
      const backKeys = e.key === 'ArrowUp' || e.key === 'PageUp';
      const carRight = e.key === 'ArrowRight';
      const carLeft = e.key === 'ArrowLeft';

      if (!forwardKeys && !backKeys && !carRight && !carLeft) return;
      e.preventDefault();

      const now = performance.now();

      if ((carRight || carLeft) && T >= 3 && T <= 8) {
        carouselStepRef.current(carRight ? 1 : -1);
        return;
      }

      if (T === 0 && Tt === 0) {
        if (forwardKeys) {
          if (heroTarget >= 1 && heroP > 0.985) {
            Tt = 1;
            lastStepTime = now;
            lastStepWasCarousel = false;
            queuedDir = 0;
          } else {
            heroTarget = clamp(heroTarget + 0.16, 0, 1);
          }
        } else if (backKeys) {
          heroTarget = clamp(heroTarget - 0.16, 0, 1);
        }
        frameDirty = true;
        return;
      }

      if (forwardKeys) requestStep(1, now);
      else if (backKeys) requestStep(-1, now);
    };

    const onResize = () => {
      vp = getViewportMetrics();
      syncStageClass();
      dirtyLayout = true;
      frameDirty = true;
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);

    // Helper: reveal(el, p, dy, blur, mult, centerX)
    const reveal = (
      el: HTMLElement,
      p: number,
      dy: number,
      blur: number,
      mult = 1,
      centerX = false
    ) => {
      const e = easeOutCubic(clamp(p, 0, 1));
      el.style.opacity = String(e * mult);
      const ty = (1 - e) * dy * Math.max(vp.U, 0.6);
      if (centerX) {
        el.style.transform = ty > 0.05 ? `translateX(-50%) translateY(${ty.toFixed(2)}px)` : 'translateX(-50%)';
      } else {
        el.style.transform = ty > 0.05 ? `translateY(${ty.toFixed(2)}px)` : 'none';
      }
      if (blur > 0) {
        const b = (1 - e) * blur;
        el.style.filter = b > 0.05 ? `blur(${b.toFixed(2)}px)` : 'none';
      } else if (el.style.filter) {
        el.style.filter = 'none';
      }
    };

    const layoutOrbitStatic = () => {
      const orbitPose = jars3D.getOrbitPose(vp);
      const r = orbitPose.h * (vp.isMobile ? 0.66 : 0.64);
      const svgSize = Math.round(2 * r + 4);

      orbitRing.setAttribute('width', String(svgSize));
      orbitRing.setAttribute('height', String(svgSize));
      orbitRing.setAttribute('viewBox', `0 0 ${svgSize} ${svgSize}`);
      orbitRing.style.left = `${orbitPose.x}px`;
      orbitRing.style.top = `${orbitPose.y}px`;

      const cPos = (r + 2).toFixed(2);
      orbitCircle.setAttribute('cx', cPos);
      orbitCircle.setAttribute('cy', cPos);
      orbitCircle.setAttribute('r', r.toFixed(2));

      // Orbit title & subtitle vertical placement
      const titleTop = orbitPose.y + r + (vp.isMobile ? 0.78 * r : 58 * vp.U);
      orbitTitle.style.top = `${titleTop}px`;
      const titleH = orbitTitle.offsetHeight || Math.max(20, 36 * vp.U);
      orbitSub.style.top = `${titleTop + titleH + 10 * Math.max(vp.U, 0.6)}px`;

      // Callouts placement
      for (let i = 0; i < CALLOUTS.length; i++) {
        const el = calloutRefs.current[i];
        if (!el) continue;
        const spec = CALLOUTS[i];
        if (vp.isMobile) {
          el.style.fontSize = `${15 * vp.uM}px`;
          const ax = orbitPose.x + spec.mobilePos[0] * r;
          const ay = orbitPose.y + spec.mobilePos[1] * r;
          const halfW = (el.offsetWidth || 100) * 0.5;
          const clampedX = clamp(ax, 8 + halfW, vp.VW - 8 - halfW);
          el.style.left = `${clampedX}px`;
          el.style.top = `${ay}px`;
          el.style.transform = 'translate(-50%, -50%)';
        } else {
          el.style.fontSize = '';
          const ax = orbitPose.x + spec.desktopPos[0] * r;
          const ay = orbitPose.y + spec.desktopPos[1] * r;
          el.style.left = `${ax}px`;
          el.style.top = `${ay}px`;
          el.style.transform = spec.dotAfter ? 'translate(-100%, -50%)' : 'translate(0, -50%)';
        }
      }

      // Chunks static sizing and background crop
      const chunkW = vp.isMobile ? 54 * vp.uM : 78 * vp.U;
      for (let i = 0; i < CHUNKS.length; i++) {
        const el = chunkRefs.current[i];
        if (!el) continue;
        const [cx, cy, cw, ch] = CHUNKS[i].crop;
        const dh = chunkW * (ch / cw);
        const sc = chunkW / cw;
        el.style.width = `${chunkW}px`;
        el.style.height = `${dh}px`;
        el.style.backgroundImage = `url("${ASSETS.chunkSheet}")`;
        el.style.backgroundSize = `${2048 * sc}px ${2048 * sc}px`;
        el.style.backgroundPosition = `${-cx * sc}px ${-cy * sc}px`;
        el.style.left = `${orbitPose.x + CHUNKS[i].pos[0] * r}px`;
        el.style.top = `${orbitPose.y + CHUNKS[i].pos[1] * r}px`;
      }
    };

    const layoutCarouselStatic = () => {
      const carPose = jars3D.getCarouselPose(vp);
      const titleTop = (vp.isMobile ? 0.08 : 0.075) * vp.VH;
      carTitle.style.top = `${titleTop}px`;
      const titleH = carTitle.offsetHeight || Math.max(20, 36 * vp.U);
      carSub.style.top = `${titleTop + titleH + 12 * Math.max(vp.U, 0.6)}px`;

      const jarBottom = carPose.y + carPose.h * 0.5;
      const nameTop = jarBottom + (vp.isMobile ? 34 : 46 * Math.max(vp.U, 0.55));
      carName.style.top = `${nameTop}px`;
      const nameH = carName.offsetHeight || Math.max(24, 38 * vp.U);
      const descTop = nameTop + nameH + 10 * Math.max(vp.U, 0.6);
      carDesc.style.top = `${descTop}px`;
      const descH = carDesc.offsetHeight || Math.max(16, 20 * vp.U);
      carControls.style.top = `${descTop + descH + 22 * Math.max(vp.U, 0.6)}px`;

      // Glow pool geometry
      glowEl.style.width = `${1.25 * carPose.h}px`;
      glowEl.style.height = `${0.3 * carPose.h}px`;
      glowEl.style.left = `${carPose.x}px`;
      glowEl.style.top = `${carPose.y + 0.47 * carPose.h}px`;
    };

    const renderFrame = (now: number, dt: number) => {
      const curLang = langRef.current;
      if (curLang !== lastLangRendered) {
        lastLangRendered = curLang;
        dirtyLayout = true;
        lastSwappedFlavour = -1;
        frameDirty = true;
      }

      // 1. Advance state machine
      if (T === 0 && Tt === 0) {
        const diff = heroTarget - heroP;
        if (Math.abs(diff) > 1e-5) {
          heroP += diff * (1 - Math.exp(-7 * dt));
          frameDirty = true;
        } else if (heroP !== heroTarget) {
          heroP = heroTarget;
          frameDirty = true;
        }
      } else if (T !== Tt) {
        const dir = Tt > T ? 1 : -1;
        const segIdx = dir > 0 ? Math.min(Math.floor(T), 8) : Math.max(0, Math.ceil(T) - 1);
        const dur = reducedMotion ? 0.25 : SEG_DURATIONS[segIdx];
        const deltaT = (dt / dur) * dir;
        if (dir > 0) {
          const nextInt = Math.min(Tt, Math.floor(T) + 1);
          T = Math.min(nextInt, T + deltaT);
        } else {
          const prevInt = Math.max(Tt, Math.ceil(T) - 1);
          T = Math.max(prevInt, T + deltaT);
        }
        if (Math.abs(Tt - T) < 1e-6) T = Tt;
        frameDirty = true;
      }

      // Process 1-deep queued gesture
      if (queuedDir !== 0) {
        if (now - queuedAt > 1600) {
          queuedDir = 0;
        } else if (T === Tt) {
          const cooldown = getCooldownMs(T, queuedDir);
          if (now - lastStepTime >= cooldown) {
            const d = queuedDir;
            queuedDir = 0;
            executeStep(d, now);
          }
        }
      }

      const orbitActive = T > 1 && T < 2.35;
      if (!frameDirty && !dirtyLayout && !orbitActive) {
        return;
      }

      if (dirtyLayout) {
        layoutOrbitStatic();
        layoutCarouselStatic();
        dirtyLayout = false;
      }

      // 2. Stage background colour by T
      if (T <= 0.45) {
        bg.style.backgroundColor = COLORS.hero;
      } else if (T <= 1) {
        bg.style.backgroundColor = COLORS.white;
      } else if (T <= 2.35) {
        bg.style.backgroundColor = mixHex(COLORS.white, COLORS.orbit, easeOutCubic(seg(T, 1, 1.15)));
      } else if (T <= 8.45) {
        bg.style.backgroundColor = COLORS.dark;
      } else {
        bg.style.backgroundColor = COLORS.story;
      }

      // 3. Hero video canvas & K1 poster
      heroVideo.update(heroP, heroTarget, T, vp);

      // 4. Pixel dissolves (#dissA under 3D jar, #dissB over 3D jar)
      const heroPose = jars3D.getHeroPose(vp);
      const orbitPose = jars3D.getOrbitPose(vp);
      const carPose = jars3D.getCarouselPose(vp);

      if (T > 0 && T < 0.45) {
        const p = easeInOutCubic(seg(T, 0, 0.45));
        dissA.draw(p, COLORS.white, heroPose.x, heroPose.y, vp.VW, vp.VH, reducedMotion);
      } else if (T > 2 && T < 2.35) {
        const p = easeInOutCubic(seg(T, 2, 2.35));
        dissA.draw(p, COLORS.dark, orbitPose.x, orbitPose.y, vp.VW, vp.VH, reducedMotion);
      } else {
        dissA.draw(0, COLORS.white, heroPose.x, heroPose.y, vp.VW, vp.VH, reducedMotion);
      }

      if (T > 8 && T < 8.45) {
        const p = easeInOutCubic(seg(T, 8, 8.45));
        dissB.draw(p, COLORS.story, carPose.x, carPose.y, vp.VW, vp.VH, reducedMotion);
      } else {
        dissB.draw(0, COLORS.story, carPose.x, carPose.y, vp.VW, vp.VH, reducedMotion);
      }

      // 5. 3D Jars (renders only when T, viewport, or visible/ready jars change)
      jars3D.update(T, vp);

      // 6. Orbit layer (1 < T < 2.35)
      if (orbitActive) {
        orbitBack.style.visibility = 'visible';
        orbitEl.style.visibility = 'visible';
        chunksLayer.style.visibility = 'visible';

        const orbitFade = 1 - seg(T, 2, 2.2);
        orbitRing.style.opacity = String(easeOutCubic(seg(T, 1.1, 1.4)) * orbitFade);

        reveal(orbitTitle, seg(T, 1.05, 1.5), 0, 10, orbitFade, true);
        reveal(orbitSub, seg(T, 1.12, 1.55), 0, 8, orbitFade, true);

        for (let i = 0; i < CALLOUTS.length; i++) {
          const el = calloutRefs.current[i];
          if (!el) continue;
          const p = seg(T, 1.22 + 0.12 * i, 1.48 + 0.12 * i);
          const e = easeOutCubic(p);
          el.style.opacity = String(e * orbitFade);
          const b = (1 - e) * 6;
          el.style.filter = b > 0.05 ? `blur(${b.toFixed(2)}px)` : 'none';
        }

        // Chunks pop-in + continuous wall-clock idle bob
        const tSec = now * 0.001;
        const bobScale = Math.max(vp.U, 0.6);
        for (let i = 0; i < CHUNKS.length; i++) {
          const el = chunkRefs.current[i];
          if (!el) continue;
          const p = seg(T, 1.12 + 0.05 * i, 1.35 + 0.05 * i);
          const popScale = lerp(0.6, 1, easeOutBack(p, 1.6));
          const op = easeOutCubic(p) * orbitFade;
          const bobY = reducedMotion ? 0 : Math.sin(2.1 * tSec + 1.7 * i) * 4 * bobScale;
          const rot = CHUNKS[i].rot + (reducedMotion ? 0 : Math.sin(1.6 * tSec + i) * 4);
          el.style.opacity = String(op);
          el.style.transform = `translate(-50%, -50%) translateY(${bobY.toFixed(2)}px) rotate(${rot.toFixed(2)}deg) scale(${popScale.toFixed(4)})`;
        }
      } else {
        orbitBack.style.visibility = 'hidden';
        orbitEl.style.visibility = 'hidden';
        chunksLayer.style.visibility = 'hidden';
      }

      // 7. Carousel UI & Glow (2.3 < T < 8.5)
      const carActive = T > 2.3 && T < 8.5;
      if (carActive) {
        carEl.style.visibility = 'visible';
        glowEl.style.visibility = 'visible';

        let frac = 0;
        let pos = 0;
        if (T >= 8) {
          frac = 0;
          pos = 5;
        } else if (T >= 3) {
          const k = Math.min(Math.floor(T - 3), 4);
          frac = T - 3 - k;
          pos = k + easeOutQuart(frac);
        }

        const carOut = 1 - seg(T, 8, 8.25);
        reveal(carTitle, seg(T, 2.55, 2.95) * carOut, 14, 6, 1, true);
        reveal(carSub, seg(T, 2.6, 3) * carOut, 14, 0, 1, true);

        const activeIdx = clamp(Math.round(pos), 0, FLAVOURS.length - 1);
        activeFlavourIdxRef.current = activeIdx;
        if (activeIdx !== lastSwappedFlavour) {
          lastSwappedFlavour = activeIdx;
          const fl = FLAVOURS[activeIdx];
          carName.textContent = fl.name;
          carName.style.color = fl.ink;
          carDesc.textContent = curLang === 'ID' ? fl.descriptionId : fl.description;
          carPrev.disabled = activeIdx === 0;
          carNext.disabled = activeIdx === FLAVOURS.length - 1;
          // Re-measure vertical stack after text change (especially mobile wrapping)
          layoutCarouselStatic();
        }

        const nameOp = seg(T, 2.65, 3) * carOut * (1 - Math.sin(Math.PI * frac));
        const nameDy = (1 - nameOp) * 10;
        carName.style.opacity = String(nameOp);
        carName.style.transform = `translateX(-50%) translateY(${nameDy.toFixed(2)}px)`;
        carDesc.style.opacity = String(nameOp);
        carDesc.style.transform = `translateX(-50%) translateY(${nameDy.toFixed(2)}px)`;

        reveal(carControls, seg(T, 2.7, 3.05) * carOut, 14, 0, 1, true);
        carControls.style.pointerEvents = T >= 3 && T <= 8 ? 'auto' : 'none';

        // Glow colour lerp between floor(pos) and ceil(pos)
        const f0 = Math.floor(pos);
        const f1 = Math.min(FLAVOURS.length - 1, Math.ceil(pos));
        const glowColor = mixHex(FLAVOURS[f0].glow, FLAVOURS[f1].glow, pos - f0);
        const glowOp = seg(T, 2.5, 3) * (1 - seg(T, 8, 8.3));
        glowEl.style.background = `radial-gradient(closest-side, ${glowColor}, transparent)`;
        glowEl.style.opacity = String(glowOp);
      } else {
        carEl.style.visibility = 'hidden';
        glowEl.style.visibility = 'hidden';
        carControls.style.pointerEvents = 'none';
      }

      // 8. Story layer (T > 8.4)
      const storyActive = T > 8.4;
      if (storyActive) {
        storyLayer.style.visibility = 'visible';
        storyUI.style.visibility = 'visible';

        if (!storyLoaded) {
          storyLoaded = true;
          storyVid.poster = ASSETS.storyPoster;
          storyVid.src = ASSETS.storyVideo;
          storyVid.load();
        }
        if (!storyPlaying) {
          storyPlaying = true;
          storyVid.play().catch(() => {});
        }

        storyVid.style.opacity = String(easeOutCubic(seg(T, 8.45, 8.7)));
        reveal(storyTitle, seg(T, 8.55, 8.8), 0, 10, 1, false);

        for (let i = 0; i < 7; i++) {
          const el = storyItemRefs.current[i];
          if (!el) continue;
          const p = seg(T, 8.6 + 0.035 * i, 8.8 + 0.03 * i);
          reveal(el, p, 16, 0, 1, false);
        }

        const ctaWrap = storyItemRefs.current[6];
        if (ctaWrap) {
          ctaWrap.style.pointerEvents = T > 8.85 ? 'auto' : 'none';
        }
      } else {
        storyLayer.style.visibility = 'hidden';
        storyUI.style.visibility = 'hidden';
        const ctaWrap = storyItemRefs.current[6];
        if (ctaWrap) ctaWrap.style.pointerEvents = 'none';
        if (storyPlaying) {
          storyPlaying = false;
          storyVid.pause();
        }
      }

      // 9. Nav & Hint
      const navOp = 1 - seg(T, 0, 0.3);
      navEl.style.opacity = String(navOp);
      navEl.style.visibility = navOp > 0.001 ? 'visible' : 'hidden';
      navEl.style.pointerEvents = navOp > 0.05 ? 'auto' : 'none';

      const hintOp = T > 0 ? 0 : 0.6 * (1 - seg(heroP, 0, 0.06));
      hintEl.style.opacity = String(hintOp);
      hintEl.style.visibility = hintOp > 0.001 ? 'visible' : 'hidden';

      frameDirty = false;
    };

    // Main RAF loop
    let rafId = 0;
    let lastTime = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.1);
      lastTime = now;
      renderFrame(now, dt);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    // Ensure layout updates once fonts finish loading
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        dirtyLayout = true;
        frameDirty = true;
      });
    }

    return () => {
      cancelAnimationFrame(rafId);
      rmQuery.removeEventListener('change', onRmChange);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      heroVideo.dispose();
      jars3D.dispose();
    };
  }, []);

  const basketCount = basket.reduce((sum, item) => sum + item.qty, 0);
  const basketTotal = basket.reduce((sum, item) => {
    const fl = FLAVOURS.find((f) => f.key === item.key);
    return sum + (fl ? fl.price * item.qty : 0);
  }, 0);

  const updateBasketQty = (key: string, delta: number) => {
    setBasket((prev) =>
      prev
        .map((item) => (item.key === key ? { ...item, qty: item.qty + delta } : item))
        .filter((item) => item.qty > 0)
    );
  };

  return (
    <div id="stage" ref={stageRef}>
      {/* Layer 1: Solid stage background */}
      <div id="bg" className="layer" ref={bgRef} />

      {/* Layer 2: Hero poster K1 */}
      <img
        id="heroImg"
        className="layer"
        ref={heroImgRef}
        src={ASSETS.heroPoster}
        alt="Whole floating coconut before splitting for KALAPA Coconut Kaya"
        referrerPolicy="no-referrer"
      />

      {/* Layer 3: Hero cached video canvas */}
      <canvas id="heroCv" className="layer" ref={heroCvRef} />

      {/* Layer 4: Story looping video */}
      <div id="story" className="layer" ref={storyLayerRef}>
        <video
          id="storyVid"
          ref={storyVidRef}
          muted
          loop
          playsInline
          crossOrigin="anonymous"
        />
      </div>

      {/* Layer 5: Pixel dissolve under 3D jar (white and dark) */}
      <canvas id="dissA" className="layer" ref={dissARef} />

      {/* Layer 6: Coloured glow pool under centre carousel jar */}
      <div id="glow" ref={glowRef} />

      {/* Layer 7: SVG dotted ring */}
      <div id="orbitBack" className="layer" ref={orbitBackRef}>
        <svg id="orbitRing" ref={orbitRingRef} aria-hidden="true">
          <circle
            ref={orbitCircleRef}
            fill="none"
            stroke="#51372B"
            strokeOpacity="0.38"
            strokeWidth="1.3"
            strokeDasharray="1.2 6.5"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* Layer 8: Three.js WebGL canvas */}
      <canvas id="gl" className="layer" ref={glRef} />

      {/* Layer 9: Orbit title, subtitle, and 5 callouts */}
      <div id="orbit" className="layer" ref={orbitRef}>
        <h2 id="orbitTitle" className="serif" ref={orbitTitleRef}>
          COCONUT KAYA
        </h2>
        <p id="orbitSub" className="script" ref={orbitSubRef}>
          {lang === 'ID' ? 'diaduk perlahan selama empat jam' : 'stirred for four slow hours'}
        </p>
        {CALLOUTS.map((c, i) => (
          <div
            key={c.text}
            className="callout script"
            ref={(el) => {
              calloutRefs.current[i] = el;
            }}
          >
            {c.dotAfter ? (
              <>
                <span>{lang === 'ID' ? c.textId : c.text}</span>
                <b aria-hidden="true" />
              </>
            ) : (
              <>
                <b aria-hidden="true" />
                <span>{lang === 'ID' ? c.textId : c.text}</span>
              </>
            )}
          </div>
        ))}
      </div>

      {/* Layer 10: 5 coconut chunk divs */}
      <div id="chunks" className="layer" ref={chunksLayerRef}>
        {CHUNKS.map((_, i) => (
          <div
            key={i}
            className="chunk"
            ref={(el) => {
              chunkRefs.current[i] = el;
            }}
          />
        ))}
      </div>

      {/* Layer 11: Pixel dissolve over 3D jars (cream exit) */}
      <canvas id="dissB" className="layer" ref={dissBRef} />

      {/* Layer 12: Carousel text and controls */}
      <div id="car" className="layer" ref={carRef}>
        <h2 id="carTitle" className="serif" ref={carTitleRef}>
          MADE BY THE SPOON
        </h2>
        <p id="carSub" className="script" ref={carSubRef}>
          {lang === 'ID' ? 'satu periuk tanah liat setiap saat' : 'one clay pot at a time'}
        </p>
        <p id="carName" className="script" ref={carNameRef}>
          {FLAVOURS[0].name}
        </p>
        <p id="carDesc" ref={carDescRef}>
          {FLAVOURS[0].description}
        </p>
        <div id="carControls" ref={carControlsRef}>
          <button
            type="button"
            className="car-arrow"
            ref={carPrevRef}
            aria-label="Previous flavour"
            onClick={() => carouselStepRef.current(-1)}
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M10 3 5 8l5 5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className="kalapa-pill"
            onClick={() => {
              addFlavourToBasket(activeFlavourIdxRef.current);
              setBasketOpen(true);
            }}
          >
            {lang === 'ID' ? 'Tambah ke keranjang' : 'Add to basket'}
          </button>
          <button
            type="button"
            className="car-arrow"
            ref={carNextRef}
            aria-label="Next flavour"
            onClick={() => carouselStepRef.current(1)}
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="m6 3 5 5-5 5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* Layer 13: Story text column */}
      <div id="storyUI" className="layer" ref={storyUIRef}>
        <div id="storyText">
          <h2 id="storyTitle" className="serif" ref={storyTitleRef}>
            FROM A HAWKER
            <br />
            STALL
          </h2>
          <p
            id="storySub"
            className="script"
            ref={(el) => {
              storyItemRefs.current[0] = el;
            }}
          >
            {lang === 'ID' ? 'ke meja akhir pekan Anda' : 'to your weekend table'}
          </p>
          <p
            id="storyPara"
            ref={(el) => {
              storyItemRefs.current[1] = el;
            }}
          >
            {lang === 'ID'
              ? 'Resep tradisional yang diwariskan lintas generasi. Dibuat dari bahan alami sederhana, demi cita rasa lembut dan kaya yang menyatukan semua.'
              : 'A traditional recipe, passed down through generations. Made with simple, natural ingredients, for a rich, creamy taste that brings people together.'}
          </p>
          <div
            id="storyRule"
            ref={(el) => {
              storyItemRefs.current[2] = el;
            }}
          />
          <div id="storyStats">
            <div
              className="story-stat"
              ref={(el) => {
                storyItemRefs.current[3] = el;
              }}
            >
              <div className="story-stat-num">5</div>
              <div className="story-stat-lbl">{lang === 'ID' ? 'bahan' : 'ingredients'}</div>
            </div>
            <div
              className="story-stat"
              ref={(el) => {
                storyItemRefs.current[4] = el;
              }}
            >
              <div className="story-stat-num">30</div>
              <div className="story-stat-lbl">{lang === 'ID' ? 'toples per batch' : 'jars a batch'}</div>
            </div>
            <div
              className="story-stat"
              ref={(el) => {
                storyItemRefs.current[5] = el;
              }}
            >
              <div className="story-stat-num">250g</div>
              <div className="story-stat-lbl">{lang === 'ID' ? 'setiap toples' : 'every jar'}</div>
            </div>
          </div>
          <div
            id="storyCtaWrap"
            ref={(el) => {
              storyItemRefs.current[6] = el;
            }}
          >
            <button
              type="button"
              className="kalapa-pill kalapa-pill-dark"
              onClick={() => setBasketOpen(true)}
            >
              {lang === 'ID' ? 'Belanja sekarang' : 'Shop now'}
            </button>
          </div>
        </div>
      </div>

      {/* Layer 14: Top navigation */}
      <header id="nav" ref={navRef}>
        <button
          id="navLang"
          type="button"
          onClick={() => setLang((prev) => (prev === 'EN' ? 'ID' : 'EN'))}
          aria-label="Toggle language between English and Indonesian"
        >
          <span style={{ opacity: lang === 'EN' ? 1 : 0.48 }}>EN</span>
          {' / '}
          <span style={{ opacity: lang === 'ID' ? 1 : 0.48 }}>ID</span>
        </button>

        <button
          id="navBrand"
          type="button"
          onClick={() => jumpToStateRef.current(0, 0)}
          aria-label="KALAPA Home"
        >
          <svg
            id="navEmblem"
            viewBox="0 0 40 30"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 27 C14 21 22 13 33 4" />
            <path d="M12.5 22 Q9 16 11 11" />
            <path d="M12.5 22 Q18 22 22 20" />
            <path d="M18 17 Q14 11 16 6" />
            <path d="M18 17 Q24 17 28 15" />
            <path d="M23.5 12 Q20 7 22 3" />
            <path d="M23.5 12 Q29 12 33 10" />
            <path d="M28.5 7.8 Q26 4 28 2" />
            <path d="M28.5 7.8 Q33 8 36 6.5" />
          </svg>
          <span id="navWordmark" className="serif">
            KALAPA
          </span>
        </button>

        <button
          id="navMenu"
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label="Open menu"
        >
          <span>MENU</span>
          <i aria-hidden="true" />
        </button>
      </header>

      {/* Layer 15: Scroll hint */}
      <div id="hint" ref={hintRef}>
        SCROLL
      </div>

      {/* Interactive Menu Drawer */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-[#17130A]/45"
          style={{ pointerEvents: 'auto' }}
          onClick={() => setMenuOpen(false)}
        >
          <nav
            className="flex h-full w-full max-w-sm flex-col justify-between bg-[#F6F3EE] px-8 py-9 text-[#51372B] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <div className="flex items-center justify-between border-b border-[#51372B]/15 pb-5">
                <span className="serif text-lg">KALAPA</span>
                <button
                  type="button"
                  onClick={() => setMenuOpen(false)}
                  className="cursor-pointer bg-transparent text-xs font-medium tracking-[0.18em] text-[#51372B] uppercase"
                >
                  CLOSE
                </button>
              </div>
              <ul className="mt-8 space-y-6">
                {[
                  { label: '01. The Pour', sub: 'Coconut split & kaya pour', target: 0 },
                  { label: '02. Coconut Kaya', sub: 'Four slow hours', target: 2 },
                  { label: '03. Six Flavours', sub: 'Made by the spoon', target: 3 },
                  { label: '04. Our Story', sub: 'From a hawker stall', target: 9 },
                ].map((item) => (
                  <li key={item.label}>
                    <button
                      type="button"
                      onClick={() => {
                        jumpToStateRef.current(item.target, item.target === 0 ? 0 : 1);
                        setMenuOpen(false);
                      }}
                      className="group block w-full cursor-pointer text-left"
                    >
                      <div className="serif pl-0 text-xl tracking-[0.14em] transition-opacity group-hover:opacity-65">
                        {item.label}
                      </div>
                      <div className="script mt-0.5 text-xl text-[#6a4f42]">{item.sub}</div>
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="border-t border-[#51372B]/15 pt-5">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setBasketOpen(true);
                }}
                className="kalapa-pill kalapa-pill-dark w-full justify-center"
              >
                Basket ({basketCount})
              </button>
            </div>
          </nav>
        </div>
      )}

      {/* Interactive Basket & Shop Drawer */}
      {basketOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-[#17130A]/50"
          style={{ pointerEvents: 'auto' }}
          onClick={() => setBasketOpen(false)}
        >
          <aside
            className="flex h-full w-full max-w-md flex-col bg-[#F6F3EE] px-7 py-8 text-[#51372B] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#51372B]/15 pb-4">
              <div>
                <h3 className="serif pl-0 text-lg tracking-[0.16em]">YOUR BASKET</h3>
                <p className="script text-xl text-[#6a4f42]">small-batch 250g jars</p>
              </div>
              <button
                type="button"
                onClick={() => setBasketOpen(false)}
                className="cursor-pointer bg-transparent text-xs font-medium tracking-[0.18em] text-[#51372B] uppercase"
              >
                CLOSE
              </button>
            </div>

            <div className="mt-5 flex-1 overflow-y-auto pr-1" style={{ touchAction: 'pan-y' }}>
              {basket.length > 0 && (
                <div className="mb-6 space-y-3 border-b border-[#51372B]/15 pb-5">
                  {basket.map((item) => {
                    const fl = FLAVOURS.find((f) => f.key === item.key);
                    if (!fl) return null;
                    return (
                      <div key={item.key} className="flex items-center justify-between gap-3">
                        <div>
                          <div className="font-medium text-[#51372B]">{fl.name} Kaya</div>
                          <div className="text-xs text-[#6a4f42]">250g jar · ${fl.price}</div>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => updateBasketQty(fl.key, -1)}
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[#51372B]/30 text-sm"
                          >
                            −
                          </button>
                          <span className="w-5 text-center text-sm font-medium tabular-nums">
                            {item.qty}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateBasketQty(fl.key, 1)}
                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[#51372B]/30 text-sm"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="mb-2 text-xs font-medium tracking-[0.16em] text-[#6a4f42] uppercase">
                All Six Flavours
              </div>
              <div className="space-y-3">
                {FLAVOURS.map((fl, idx) => (
                  <div
                    key={fl.key}
                    className="flex items-center justify-between gap-3 border-b border-[#51372B]/10 pb-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-baseline gap-2">
                        <span className="script text-2xl leading-none text-[#51372B]">
                          {fl.name}
                        </span>
                        <span className="text-xs text-[#6a4f42] tabular-nums">${fl.price}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#6a4f42]">{fl.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => addFlavourToBasket(idx)}
                      className="shrink-0 cursor-pointer rounded-full border border-[#51372B]/35 px-3.5 py-1.5 text-xs font-semibold text-[#51372B] transition-colors hover:bg-[#51372B] hover:text-[#F3EEE6]"
                    >
                      Add
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-4 border-t border-[#51372B]/15 pt-4">
              <div className="mb-3 flex items-center justify-between text-sm">
                <span className="text-[#6a4f42]">Subtotal ({basketCount} jars)</span>
                <span className="font-semibold tabular-nums">${basketTotal}</span>
              </div>
              <button
                type="button"
                disabled={basketCount === 0}
                onClick={() => {
                  setBasket([]);
                  setBasketOpen(false);
                  setToast('Thank you — your small-batch order is reserved');
                }}
                className="kalapa-pill kalapa-pill-dark w-full justify-center disabled:cursor-not-allowed disabled:opacity-40"
              >
                Reserve Batch Order
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Subtle confirmation toast */}
      {toast && (
        <div
          className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#17130A]/90 px-5 py-2.5 text-xs font-medium tracking-wide text-[#F3EEE6] shadow-lg"
          role="status"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
