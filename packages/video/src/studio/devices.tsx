import type { Layer } from "@jarvis/contracts";
import { OffthreadVideo, Img } from "remotion";
import { frameOf, statusBar, TONES } from "./device-frames.js";
import { boxStyle, frame, px, type Stage } from "./layers.js";
import { ease, evalTrack } from "./track.js";

type DeviceLayer = Extract<Layer, { type: "device" }>;

function Notifications({ layer, tMs, width }: { layer: DeviceLayer; tMs: number; width: number }) {
  return (
    <>
      {layer.notifications.map((item, index) => {
        if (tMs < item.fromMs || tMs > item.toMs) return null;
        const inP = ease("out", Math.min(1, (tMs - item.fromMs) / 380));
        const outP = ease("in", Math.min(1, Math.max(0, (tMs - (item.toMs - 300)) / 300)));
        const slide = (1 - inP) * -1.4 + outP * -1.4;
        const unit = width / 390;
        return (
          <div key={index} style={{ position: "absolute", left: width * 0.04, right: width * 0.04, top: width * 0.09 + slide * width * 0.2, background: "rgba(250,247,242,0.96)", borderRadius: 18 * unit, padding: `${10 * unit}px ${14 * unit}px`, boxShadow: `0 ${8 * unit}px ${24 * unit}px rgba(0,0,0,0.25)`, fontFamily: "Inter, sans-serif", opacity: 1 - outP * 0.6 }}>
            <div style={{ fontSize: 11 * unit, color: "#6b6b6b", textTransform: "uppercase", letterSpacing: 0.6 * unit }}>{item.app}</div>
            <div style={{ fontSize: 15 * unit, fontWeight: 700, color: "#1c1c1c", marginTop: 2 * unit }}>{item.title}</div>
            {item.body ? <div style={{ fontSize: 13 * unit, color: "#3a3a3a", marginTop: 1 * unit }}>{item.body}</div> : null}
          </div>
        );
      })}
    </>
  );
}

/** A phone, tablet, laptop, monitor or browser window with a recording or a photo on its screen, and a camera that moves inside it. */
export function DeviceView({ layer, stage, tMs }: { layer: DeviceLayer; stage: Stage; tMs: number }) {
  const geometry = frameOf(layer.device);
  const tone = TONES[layer.tone];
  const width = px(stage, layer.w);
  const scale = width / geometry.width;
  const height = geometry.height * scale;
  const f = frame(stage, layer, tMs);
  const { screen } = geometry;
  const asset = layer.screen ? stage.assets[layer.screen] : undefined;
  const zoom = Math.max(1, evalTrack(layer.zoom, tMs, 1));
  const half = 0.5 / zoom;
  const focusX = Math.min(1 - half, Math.max(half, evalTrack(layer.focusX, tMs, 0.5)));
  const focusY = Math.min(1 - half, Math.max(half, evalTrack(layer.focusY, tMs, 0.5)));
  const sw = screen.width * scale;
  const sh = screen.height * scale;
  const content = { width: "100%", height: "100%", objectFit: "cover" as const };
  const src = asset ? `${stage.assetBase}/${asset.file}` : undefined;
  const phone = layer.device === "iphone" || layer.device === "android";
  const shadow = layer.shadow ? "drop-shadow(0 38px 48px rgba(0,0,0,0.34))" : "none";
  return (
    <div style={{ ...boxStyle(f), width, height, filter: shadow }}>
      <svg width={width} height={height} viewBox={`0 0 ${geometry.width} ${geometry.height}`} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }} dangerouslySetInnerHTML={{ __html: geometry.draw(tone) }} />
      <div style={{ position: "absolute", left: screen.x * scale, top: screen.y * scale, width: sw, height: sh, borderRadius: screen.radius * scale, overflow: "hidden", background: "#ffffff" }}>
        <div style={{ width: "100%", height: "100%", transformOrigin: `${focusX * 100}% ${focusY * 100}%`, transform: `translate(${(0.5 - focusX) * sw}px, ${(0.5 - focusY) * sh}px) scale(${zoom})` }}>
          {src && asset?.kind === "video" ? <OffthreadVideo src={src} muted startFrom={Math.round(((layer.startFromMs / 1000) * stage.fps))} style={content} /> : null}
          {src && asset?.kind === "image" ? <Img src={src} style={content} /> : null}
        </div>
        {layer.statusBar && phone ? <svg width={sw} height={sh} viewBox={`0 0 ${screen.width} ${screen.height}`} style={{ position: "absolute", left: 0, top: 0 }} dangerouslySetInnerHTML={{ __html: statusBar(screen.width, "#1c1c1c", 0) }} /> : null}
        <Notifications layer={layer} tMs={tMs} width={sw} />
      </div>
      <svg width={width} height={height} viewBox={`0 0 ${geometry.width} ${geometry.height}`} style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }} dangerouslySetInnerHTML={{ __html: geometry.chrome(tone) }} />
    </div>
  );
}

