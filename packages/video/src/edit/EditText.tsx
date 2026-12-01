import type { CSSProperties } from "react";
import { AbsoluteFill, Img, interpolate, Sequence, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { asset, type EditCaption, type EditGraphic, type EditTimeline } from "./timeline.js";

const HEAVY = "Montserrat, Inter, sans-serif";
const LIGHT = '"Inter", system-ui, sans-serif';
const DEFAULT_ACCENT = "#ffd400";

const accentOf = (timeline: EditTimeline) => timeline.brand.colors[1] ?? timeline.brand.colors[0] ?? DEFAULT_ACCENT;

function usePop(frames = 7): number {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame, fps, durationInFrames: frames, config: { damping: 14, stiffness: 220 } });
}

/** Film subtitles: plain white words with a soft shadow, no box and no animation. */
function CineCaption({ timeline, caption }: { timeline: EditTimeline; caption: EditCaption }) {
  const landscape = timeline.width > timeline.height;
  return (
    <p
      style={{
        position: "absolute",
        left: timeline.safe.left + 40,
        right: timeline.safe.right + 40,
        top: caption.y * timeline.height,
        transform: "translateY(-50%)",
        margin: 0,
        textAlign: "center",
        fontFamily: LIGHT,
        fontWeight: 500,
        fontSize: landscape ? 44 : 46,
        lineHeight: 1.25,
        color: "#fff",
        textShadow: "0 2px 3px rgba(0,0,0,0.85), 0 0 12px rgba(0,0,0,0.5)",
      }}
    >
      {caption.words.map((word) => word.text).join(" ")}
      {caption.extra ? ` ${caption.extra}` : ""}
    </p>
  );
}

function Caption({ timeline, caption }: { timeline: EditTimeline; caption: EditCaption }) {
  const frame = useCurrentFrame();
  const pop = usePop(6);
  const now = caption.from + frame;
  const accent = accentOf(timeline);
  const landscape = timeline.width > timeline.height;
  const style = timeline.captionStyle;
  const size = landscape ? 58 : 74;
  const box: CSSProperties = {
    position: "absolute",
    left: timeline.safe.left + 24,
    right: timeline.safe.right + 24,
    top: caption.y * timeline.height,
    transform: `translateY(-50%) scale(${style === "clean" ? 1 : 0.86 + 0.14 * pop})`,
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    alignItems: "baseline",
    columnGap: "0.28em",
    rowGap: "0.08em",
    textAlign: "center",
    fontFamily: style === "clean" ? LIGHT : HEAVY,
    fontWeight: style === "clean" ? 600 : 900,
    fontSize: style === "clean" ? size * 0.72 : size,
    lineHeight: 1.08,
    color: "#fff",
    paddingTop: "0.18em",
  };
  return (
    <div style={box}>
      <span style={style === "clean" ? { background: "rgba(0,0,0,0.55)", borderRadius: 14, padding: "0.18em 0.5em", display: "flex", flexWrap: "wrap", justifyContent: "center", columnGap: "0.28em" } : { display: "contents" }}>
        {caption.words.map((word, index) => {
          const spoken = now >= word.from;
          const current = now >= word.from && now < word.to;
          const color = word.emphasis === "highlight" || (style === "karaoke" && current) ? accent : style === "karaoke" && !spoken ? "rgba(255,255,255,0.55)" : "#fff";
          return (
            <span
              key={`${word.text}-${index}`}
              style={{
                color,
                fontSize: word.emphasis === "big" ? "1.32em" : "1em",
                textShadow: style === "clean" ? "none" : "0 4px 0 rgba(0,0,0,0.85), 0 0 18px rgba(0,0,0,0.55)",
                WebkitTextStroke: style === "clean" ? undefined : "2px rgba(0,0,0,0.85)",
                paintOrder: "stroke fill",
              }}
            >
              {word.text}
            </span>
          );
        })}
        {caption.extra && <span style={{ fontSize: "1em" }}>{caption.extra}</span>}
      </span>
    </div>
  );
}

export function Captions({ timeline }: { timeline: EditTimeline }) {
  return (
    <>
      {timeline.captions.map((caption, index) => (
        <Sequence key={`caption-${index}`} from={caption.from} durationInFrames={Math.max(1, caption.to - caption.from)} layout="none">
          {timeline.captionStyle === "cine" ? <CineCaption timeline={timeline} caption={caption} /> : <Caption timeline={timeline} caption={caption} />}
        </Sequence>
      ))}
    </>
  );
}

const text = (graphic: EditGraphic, key: "text" | "detail") => (typeof graphic.props[key] === "string" ? (graphic.props[key] as string) : "");
const items = (graphic: EditGraphic) => (Array.isArray(graphic.props.items) ? graphic.props.items.filter((item): item is string => typeof item === "string") : []);

/** How each family looks: heavy and colorful, thin and quiet, or soft and rounded. */
function familyStyle(timeline: EditTimeline, family: string) {
  const accent = accentOf(timeline);
  if (family === "premium")
    return { font: LIGHT, weight: 500, title: 64, spacing: "0.04em", upper: true, panel: { background: "rgba(10,10,12,0.62)", border: "1px solid rgba(255,255,255,0.22)", borderRadius: 4 }, accent, ink: "#fff" };
  if (family === "organico")
    return { font: LIGHT, weight: 700, title: 66, spacing: "0", upper: false, panel: { background: "rgba(255,255,255,0.94)", border: "none", borderRadius: 999 }, accent, ink: "#16161a" };
  return { font: HEAVY, weight: 900, title: 82, spacing: "-0.01em", upper: true, panel: { background: accent, border: "none", borderRadius: 18 }, accent, ink: "#0b0b0f" };
}

function GraphicView({ timeline, graphic }: { timeline: EditTimeline; graphic: EditGraphic }) {
  const frame = useCurrentFrame();
  const duration = graphic.to - graphic.from;
  const pop = usePop(8);
  const out = interpolate(frame, [duration - 6, duration], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const look = familyStyle(timeline, graphic.family);
  const premium = graphic.family === "premium";
  const enter = premium ? interpolate(frame, [0, 12], [0, 1], { extrapolateRight: "clamp" }) : pop;
  const center: CSSProperties = { position: "absolute", left: timeline.safe.left + 24, right: timeline.safe.right + 24, top: graphic.y * timeline.height, transform: `translateY(-50%)`, display: "flex", flexDirection: "column", alignItems: "center", gap: 18, opacity: out };
  const word = (size: number, color = "#fff", weight = look.weight): CSSProperties => ({
    fontFamily: look.font,
    fontWeight: weight,
    fontSize: size,
    letterSpacing: look.spacing,
    textTransform: look.upper ? "uppercase" : "none",
    color,
    lineHeight: 1.05,
    textAlign: "center",
    margin: 0,
    textShadow: color === "#fff" ? "0 4px 18px rgba(0,0,0,0.55)" : "none",
  });
  const scale = `scale(${premium ? 1 : 0.7 + 0.3 * enter})`;
  switch (graphic.kind) {
    case "titulo":
      return (
        <div style={{ ...center, transform: `translateY(-50%) ${scale}`, opacity: out * enter }}>
          <p style={{ ...word(look.title, look.ink), ...look.panel, padding: "0.22em 0.5em" }}>{text(graphic, "text")}</p>
          {text(graphic, "detail") && <p style={word(look.title * 0.45, "#fff", 600)}>{text(graphic, "detail")}</p>}
        </div>
      );
    case "dato":
      return (
        <div style={{ ...center, transform: `translateY(-50%) ${scale}`, opacity: out * enter }}>
          <p style={{ ...word(look.title * 1.9, look.accent, 900), textShadow: "0 6px 0 rgba(0,0,0,0.55), 0 0 28px rgba(0,0,0,0.5)" }}>{text(graphic, "text")}</p>
          {text(graphic, "detail") && <p style={{ ...word(look.title * 0.5, look.ink, 700), ...look.panel, padding: "0.25em 0.7em" }}>{text(graphic, "detail")}</p>}
        </div>
      );
    case "lower-third": {
      const slide = interpolate(enter, [0, 1], [-60, 0]);
      return (
        <div style={{ position: "absolute", left: timeline.safe.left + 24, top: graphic.y * timeline.height, transform: `translate(${slide}px, -50%)`, opacity: out * enter, display: "flex", flexDirection: "column", gap: 8 }}>
          <p style={{ ...word(look.title * 0.78, look.ink, 800), ...look.panel, padding: "0.2em 0.55em", textAlign: "left" }}>{text(graphic, "text")}</p>
          {text(graphic, "detail") && <p style={{ ...word(look.title * 0.5, "#fff", 600), textAlign: "left", background: "rgba(0,0,0,0.6)", padding: "0.25em 0.7em", borderRadius: 8 }}>{text(graphic, "detail")}</p>}
        </div>
      );
    }
    case "lista": {
      const list = items(graphic);
      const step = Math.max(4, Math.floor((duration - 10) / Math.max(1, list.length)));
      return (
        <div style={{ ...center, alignItems: "stretch", gap: 14 }}>
          {text(graphic, "text") && <p style={word(look.title * 0.7, "#fff", 800)}>{text(graphic, "text")}</p>}
          {list.map((item, index) => {
            const show = interpolate(frame, [index * step, index * step + 6], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
            return (
              <p key={item} style={{ ...word(look.title * 0.5, look.ink, 700), ...look.panel, padding: "0.35em 0.7em", textAlign: "left", opacity: show, transform: `translateX(${(1 - show) * 40}px)` }}>
                {item}
              </p>
            );
          })}
        </div>
      );
    }
    case "cta": {
      const bounce = 1 + 0.04 * Math.sin((frame / 6) * Math.PI);
      return (
        <div style={{ ...center, transform: `translateY(-50%) ${scale} scale(${bounce})`, opacity: out * enter }}>
          <p style={{ ...word(look.title * 0.62, look.ink, 800), ...look.panel, background: look.accent, color: "#0b0b0f", borderRadius: 999, padding: "0.35em 0.9em" }}>{`${text(graphic, "text")} →`}</p>
        </div>
      );
    }
    case "emoji": {
      const tilt = interpolate(enter, [0, 1], [-18, 0]);
      return (
        <div style={{ ...center, transform: `translateY(-50%) scale(${0.4 + 0.6 * enter}) rotate(${tilt}deg)`, opacity: out }}>
          <p style={{ margin: 0, fontSize: 190, lineHeight: 1 }}>{text(graphic, "text")}</p>
        </div>
      );
    }
    case "logo":
      return timeline.brand.logo ? (
        <Img src={asset(timeline, timeline.brand.logo)} style={{ position: "absolute", right: timeline.safe.right + 24, top: graphic.y * timeline.height, height: timeline.height * 0.06, transform: "translateY(-50%)", objectFit: "contain", opacity: out * enter }} />
      ) : null;
    default:
      return (
        <div style={{ ...center, transform: `translateY(-50%) ${scale}`, opacity: out * enter }}>
          <p style={{ ...word(look.title * 0.6, look.ink, 800), ...look.panel, padding: "0.3em 0.7em" }}>{text(graphic, "text")}</p>
          {text(graphic, "detail") && <p style={word(look.title * 0.42, "#fff", 600)}>{text(graphic, "detail")}</p>}
        </div>
      );
  }
}

export function Graphics({ timeline }: { timeline: EditTimeline }) {
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      {timeline.graphics.map((graphic, index) => (
        <Sequence key={`graphic-${index}`} from={graphic.from} durationInFrames={Math.max(1, graphic.to - graphic.from)} layout="none">
          <GraphicView timeline={timeline} graphic={graphic} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
