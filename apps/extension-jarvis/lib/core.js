export const palette = {
  cyan: [70, 227, 255],
  lightCyan: [143, 239, 255],
  blue: [43, 92, 255],
  amber: [245, 184, 65],
  dim: [96, 128, 170],
};

export const coreStyles = {
  offline: { speed: 0.04, color: palette.dim, accentRing: -1, glow: 0.08, breathe: 0, sweep: false, source: "none" },
  idle: { speed: 0.3, color: palette.cyan, accentRing: -1, glow: 0.3, breathe: 0.05, sweep: false, source: "none" },
  listening: { speed: 0.5, color: palette.lightCyan, accentRing: -1, glow: 0.4, breathe: 0.02, sweep: false, source: "input" },
  transcribing: { speed: 1.0, color: palette.cyan, accentRing: -1, glow: 0.4, breathe: 0.02, sweep: true, source: "none" },
  thinking: { speed: 1.7, color: palette.blue, accentRing: -1, glow: 0.45, breathe: 0.03, sweep: true, source: "none" },
  using_tool: { speed: 1.4, color: palette.cyan, accentRing: 2, glow: 0.45, breathe: 0.03, sweep: true, source: "none" },
  speaking: { speed: 0.6, color: palette.cyan, accentRing: -1, glow: 0.5, breathe: 0.02, sweep: false, source: "output" },
  error: { speed: 0.02, color: palette.amber, accentRing: 0, glow: 0.22, breathe: 0, sweep: false, source: "none" },
};

const ATTACK_MS = 60;
const RELEASE_MS = 220;
const COLOR_MS = 350;
const TAU = Math.PI * 2;

export function targetLevel(style, levels) {
  if (style.source === "input") return levels.input;
  if (style.source === "output") return levels.output;
  return 0;
}

export function smoothLevel(current, target, dtMs) {
  const constant = target > current ? ATTACK_MS : RELEASE_MS;
  return current + (target - current) * (1 - Math.exp(-dtMs / constant));
}

export function mixColor(from, to, amount) {
  return [0, 1, 2].map((i) => from[i] + (to[i] - from[i]) * amount);
}

export class CoreAnimator {
  constructor() {
    this.angles = [0.4, 1.9, 3.1, 5.2];
    this.level = 0;
    this.glow = 0.3;
    this.color = palette.dim;
    this.sweepAngle = 0;
    this.orbit = 0;
    this.clock = 0;
  }

  step(dtMs, style, levels, reducedMotion) {
    this.clock += dtMs / 1000;
    this.level = smoothLevel(this.level, targetLevel(style, levels), dtMs);
    const follow = 1 - Math.exp(-dtMs / COLOR_MS);
    this.color = mixColor(this.color, style.color, follow);
    this.glow += (style.glow - this.glow) * follow;
    if (reducedMotion) return;
    const advance = (dtMs / 1000) * style.speed;
    this.angles.forEach((angle, i) => {
      const direction = i % 2 === 0 ? 1 : -1;
      this.angles[i] = (angle + direction * advance * (0.9 - i * 0.18)) % TAU;
    });
    this.sweepAngle = (this.sweepAngle + advance * 3.2) % TAU;
    this.orbit = (this.orbit + advance * 1.6) % (Math.PI * 200);
  }
}

const RINGS = [
  { radius: 0.4, width: 0.02, segments: 3, fill: 0.62 },
  { radius: 0.55, width: 0.012, segments: 8, fill: 0.55 },
  { radius: 0.7, width: 0.024, segments: 5, fill: 0.7 },
  { radius: 0.86, width: 0.011, segments: 24, fill: 0.5 },
];

const rgba = ([r, g, b], alpha) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${alpha.toFixed(3)})`;

function drawHalo(ctx, radius, animator) {
  const reach = radius * (0.78 + animator.level * 0.2);
  const gradient = ctx.createRadialGradient(0, 0, radius * 0.1, 0, 0, reach);
  gradient.addColorStop(0, rgba(animator.color, 0.1 + animator.glow * 0.3 + animator.level * 0.35));
  gradient.addColorStop(0.55, rgba(animator.color, 0.03 + animator.glow * 0.08));
  gradient.addColorStop(1, rgba(animator.color, 0));
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(0, 0, reach, 0, TAU);
  ctx.fill();
}

function drawRing(ctx, radius, index, animator, style) {
  const spec = RINGS[index];
  const segments = Math.ceil(spec.segments / 2);
  const step = TAU / segments;
  const accent = index === style.accentRing;
  const color = accent ? palette.amber : animator.color;
  ctx.lineCap = "round";
  ctx.lineWidth = spec.width * radius * 2;
  for (let k = 0; k < segments; k++) {
    const start = animator.angles[index] + k * step;
    ctx.strokeStyle = rgba(color, (accent ? 0.9 : 0.34 + index * 0.08) + animator.level * 0.35);
    ctx.beginPath();
    ctx.arc(0, 0, radius * spec.radius, start, start + step * spec.fill);
    ctx.stroke();
  }
}

function drawSweep(ctx, radius, animator) {
  const pieces = 14;
  ctx.lineCap = "round";
  ctx.lineWidth = radius * 0.03;
  for (let i = 0; i < pieces; i++) {
    const fade = 1 - i / pieces;
    const end = animator.sweepAngle - i * 0.07;
    ctx.strokeStyle = rgba(palette.lightCyan, 0.85 * fade * fade);
    ctx.beginPath();
    ctx.arc(0, 0, radius * RINGS[1].radius, end - 0.07, end);
    ctx.stroke();
  }
}

function drawEqualizer(ctx, radius, animator) {
  const energy = Math.max(animator.level, animator.glow * 0.12);
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(1.2, radius * 0.02);
  const inner = radius * 0.27;
  const bars = 32;
  for (let i = 0; i < bars; i++) {
    const angle = (i / bars) * TAU + animator.orbit * 0.25;
    const wave = 0.5 + 0.5 * Math.sin(i * 2.3 + animator.clock * 9) * Math.sin(i * 0.7 - animator.clock * 5);
    const length = radius * (0.015 + energy * 0.22 * wave);
    ctx.strokeStyle = rgba(palette.lightCyan, 0.25 + energy * 0.7);
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
    ctx.lineTo(Math.cos(angle) * (inner + length), Math.sin(angle) * (inner + length));
    ctx.stroke();
  }
}

function drawDisc(ctx, radius, animator, style) {
  const breathing = style.breathe * Math.sin(animator.clock * 1.6);
  const size = radius * (0.2 + animator.level * 0.05 + breathing * 0.2);
  const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, size);
  gradient.addColorStop(0, rgba(palette.lightCyan, 0.95));
  gradient.addColorStop(0.45, rgba(animator.color, 0.75));
  gradient.addColorStop(1, rgba(animator.color, 0));
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(0, 0, size, 0, TAU);
  ctx.fill();
}

export function drawCore(ctx, size, animator, style) {
  const radius = size / 2;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(radius, radius);
  drawHalo(ctx, radius, animator);
  drawRing(ctx, radius, 0, animator, style);
  drawRing(ctx, radius, 2, animator, style);
  drawRing(ctx, radius, 3, animator, style);
  if (style.sweep) drawSweep(ctx, radius, animator);
  drawEqualizer(ctx, radius, animator);
  drawDisc(ctx, radius, animator, style);
  ctx.restore();
}

export function startCore(canvas, readState, readLevels) {
  const ctx = canvas.getContext("2d");
  const animator = new CoreAnimator();
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let size = 0;
  const fit = () => {
    const shown = canvas.clientWidth || 88;
    if (shown === size) return;
    const dpr = Math.min(devicePixelRatio || 1, 3);
    size = shown;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  let frame = 0;
  let last = 0;
  const tick = (now) => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(last === 0 ? 16 : now - last, 100);
    last = now;
    const style = coreStyles[readState()] ?? coreStyles.idle;
    animator.step(dt, style, readLevels(), motion.matches);
    fit();
    drawCore(ctx, size, animator, style);
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}
