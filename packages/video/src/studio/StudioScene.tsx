import type { Layer, Scene, StudioPalette, Transition } from "@jarvis/contracts";
import { useEffect, useState } from "react";
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame } from "remotion";
import { captionGroups, groupAt } from "./captions.js";
import { DeviceView } from "./devices.js";
import { loadStudioFonts } from "./fonts.js";
import { MediaView, PathView, ShapeView, TextView, type Stage } from "./layers.js";
import { Product3d } from "./Product3d.js";
import { ease, evalTrack, hash01, resolveColor } from "./track.js";
import type { StudioSceneProps } from "./types.js";

function Backdrop({ scene, palette, width, height, tMs }: { scene: Scene; palette: StudioPalette; width: number; height: number; tMs: number }) {
  const { background } = scene;
  const colors = background.colors.map((color) => resolveColor(color, palette));
  const first = colors[0]!;
  const paint =
    background.kind === "solid" || colors.length === 1
      ? first
      : background.kind === "linear"
        ? `linear-gradient(${background.angle}deg, ${colors.join(", ")})`
        : `radial-gradient(ellipse at 50% 45%, ${colors.join(", ")})`;
  const stars = Array.from({ length: background.stars }, (_, i) => {
    const x = hash01(i * 3 + 1) * width;
    const y = hash01(i * 3 + 2) * height;
    const size = 0.6 + hash01(i * 3 + 3) * 2.1;
    const twinkle = 0.55 + 0.45 * Math.sin(tMs / 700 + i * 1.7);
    return <circle key={i} cx={x} cy={y} r={size} fill="#fff" opacity={(0.25 + hash01(i * 7) * 0.65) * twinkle} />;
  });
  return (
    <AbsoluteFill style={{ background: paint }}>
      {stars.length > 0 ? (
        <svg width={width} height={height} style={{ position: "absolute", left: 0, top: 0 }}>
          {stars}
        </svg>
      ) : null}
      {background.grain > 0 ? (
        <svg width={width} height={height} style={{ position: "absolute", left: 0, top: 0, opacity: background.grain * 0.5, mixBlendMode: "overlay" }}>
          <filter id="grain">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="3" />
          </filter>
          <rect width={width} height={height} filter="url(#grain)" />
        </svg>
      ) : null}
    </AbsoluteFill>
  );
}

function cover(transition: Transition, p: number, palette: StudioPalette, width: number, height: number, entering: boolean) {
  const color = resolveColor(transition.color, palette);
  const e = ease("inout", p);
  const full = { position: "absolute" as const, left: 0, top: 0, width, height };
  switch (transition.kind) {
    case "cut":
      return null;
    case "fade":
      return <div style={{ ...full, background: color, opacity: entering ? 1 - e : e }} />;
    case "flash":
      return <div style={{ ...full, background: color, opacity: entering ? (1 - p) ** 2 : p ** 2 }} />;
    case "wipe-left":
    case "wipe-right":
    case "wipe-up": {
      const along = transition.kind === "wipe-up" ? height : width;
      const sign = transition.kind === "wipe-right" ? -1 : 1;
      const shift = entering ? -sign * e * along : sign * (1 - e) * along;
      return <div style={{ ...full, background: color, transform: transition.kind === "wipe-up" ? `translateY(${shift}px)` : `translateX(${shift}px)` }} />;
    }
    case "iris": {
      const reach = Math.hypot(Math.max(transition.x, 1 - transition.x) * width, Math.max(transition.y, 1 - transition.y) * height);
      const radius = reach * (entering ? 1 - e : e);
      return (
        <svg width={width} height={height} style={{ position: "absolute", left: 0, top: 0 }}>
          <circle cx={transition.x * width} cy={transition.y * height} r={radius} fill={color} />
        </svg>
      );
    }
  }
}

function Transitions({ scene, palette, width, height, tMs, durationMs }: { scene: Scene; palette: StudioPalette; width: number; height: number; tMs: number; durationMs: number }) {
  const into = scene.transitionIn;
  const out = scene.transitionOut;
  return (
    <>
      {into && tMs < into.ms ? cover(into, tMs / into.ms, palette, width, height, true) : null}
      {out && tMs > durationMs - out.ms ? cover(out, (tMs - (durationMs - out.ms)) / out.ms, palette, width, height, false) : null}
    </>
  );
}

function Captions({ props, tMs, stage }: { props: StudioSceneProps; tMs: number; stage: Stage }) {
  if (!props.captions.enabled || props.scene.captions === false || props.words.length === 0) return null;
  const vertical = props.height > props.width;
  const groups = captionGroups(props.words, vertical ? 20 : 34, vertical ? 4 : 6);
  const group = groupAt(groups, tMs);
  if (!group) return null;
  const size = (vertical ? 5.6 : 5.2) * (stage.vmin / 100);
  const y = props.captions.position === "bottom" ? (vertical ? 0.74 : 0.84) : props.captions.position === "top" ? 0.16 : 0.5;
  const active = group.words.findIndex((word) => tMs >= word.fromMs && tMs < word.toMs);
  const rise = ease("out", Math.min(1, (tMs - group.fromMs + 40) / 160));
  const clean = props.captions.style === "clean";
  return (
    <div
      style={{
        position: "absolute",
        left: props.width * 0.5,
        top: props.height * y,
        width: props.width * 0.86,
        transform: `translate(-50%, -50%) translateY(${(1 - rise) * size * 0.4}px)`,
        opacity: rise,
        textAlign: "center",
        fontFamily: `"${props.style.fonts.display}", sans-serif`,
        fontWeight: clean ? 600 : 800,
        fontSize: size,
        lineHeight: 1.12,
        color: "#fff",
        ...(clean ? { background: "rgba(0,0,0,0.58)", borderRadius: size * 0.4, padding: `${size * 0.28}px ${size * 0.5}px`, width: "fit-content", maxWidth: props.width * 0.9, left: "50%" } : { textShadow: `0 ${size * 0.05}px ${size * 0.3}px rgba(0,0,0,0.85), 0 0 ${size * 0.08}px rgba(0,0,0,0.9)`, WebkitTextStroke: `${Math.max(1.5, size * 0.035)}px rgba(0,0,0,0.55)`, paintOrder: "stroke fill" }),
      }}
    >
      {group.words.map((word, i) => (
        <span key={`${word.fromMs}-${i}`} style={{ color: props.captions.style !== "clean" && i === active ? resolveColor("accent", props.style.palette) : "#fff", ...(props.captions.style === "karaoke" ? { opacity: tMs >= word.fromMs - 20 ? 1 : 0.45 } : {}) }}>
          {word.text}
          {i < group.words.length - 1 ? " " : ""}
        </span>
      ))}
    </div>
  );
}

function renderLayer(layer: Layer, stage: Stage, tMs: number, durationMs: number) {
  const from = layer.fromMs ?? 0;
  const to = layer.toMs ?? durationMs;
  if (tMs < from || tMs >= to) return null;
  switch (layer.type) {
    case "text":
      return <TextView key={layer.id} layer={layer} stage={stage} tMs={tMs} />;
    case "shape":
      return <ShapeView key={layer.id} layer={layer} stage={stage} tMs={tMs} />;
    case "path":
      return <PathView key={layer.id} layer={layer} stage={stage} tMs={tMs} />;
    case "image":
    case "clip":
      return <MediaView key={layer.id} layer={layer} stage={stage} tMs={tMs} />;
    case "device":
      return <DeviceView key={layer.id} layer={layer} stage={stage} tMs={tMs} />;
  }
}

/** One scene of a studio video: background, 3D product, layers, camera, transitions and captions at the current frame. */
export function StudioScene(props: StudioSceneProps) {
  const frame = useCurrentFrame();
  const { scene, style, width, height, fps } = props;
  const [handle] = useState(() => delayRender("studio fonts"));
  useEffect(() => {
    loadStudioFonts([style.fonts.display, style.fonts.body]).then(() => continueRender(handle), (error: unknown) => cancelRender(error));
  }, [handle, style.fonts.display, style.fonts.body]);
  const tMs = (frame / fps) * 1000;
  const durationMs = (props.durationInFrames / fps) * 1000;
  const stage: Stage = { width, height, vmin: Math.min(width, height), style, assetBase: props.assetBase, assets: props.assets, fps };
  const cam = scene.camera;
  const zoom = evalTrack(cam?.zoom, tMs, 1);
  const panX = evalTrack(cam?.panX, tMs, 0) * width;
  const panY = evalTrack(cam?.panY, tMs, 0) * height;
  const rotate = evalTrack(cam?.rotate, tMs, 0);
  return (
    <AbsoluteFill style={{ overflow: "hidden", background: resolveColor("bg", style.palette) }}>
      <Backdrop scene={scene} palette={style.palette} width={width} height={height} tMs={tMs} />
      <AbsoluteFill style={{ transform: `translate(${panX}px, ${panY}px) rotate(${rotate}deg) scale(${zoom})`, transformOrigin: "50% 50%" }}>
        {scene.product3d ? <Product3d product={scene.product3d} style={style} tMs={tMs} width={width} height={height} /> : null}
        {scene.layers.map((layer) => renderLayer(layer, stage, tMs, durationMs))}
      </AbsoluteFill>
      <Captions props={props} tMs={tMs} stage={stage} />
      <Transitions scene={scene} palette={style.palette} width={width} height={height} tMs={tMs} durationMs={durationMs} />
    </AbsoluteFill>
  );
}
