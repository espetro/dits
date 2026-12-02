import { useRef } from "react";
import { useMountEffect } from "../lib/use-mount-effect";

export type OrbState = "idle" | "listening" | "speaking" | "thinking" | "muted" | "dim" | "warn";

/** Map the xstate voice phase onto the orb palette. */
export function orbStateForPhase(phase: string): OrbState {
  if (phase === "agent_speaking" || phase === "speaking") return "speaking";
  if (phase === "thinking") return "thinking";
  if (phase === "user_speaking" || phase === "listening") return "listening";
  return "idle";
}

interface OrbProps {
  state?: OrbState;
  size?: number | "responsive";
  className?: string;
  onClick?: () => void;
  ariaLabel?: string;
}

interface OrbPalette {
  core: string;
  edge: string;
  glow: string;
  alpha: number;
  energy: number;
}

const PALETTES: Record<OrbState, OrbPalette> = {
  idle: { core: "#ffc2bb", edge: "#e04b4b", glow: "#ff6b6b", alpha: 0.9, energy: 0.28 },
  listening: { core: "#ffc2bb", edge: "#e04b4b", glow: "#ff6b6b", alpha: 1, energy: 0.55 },
  speaking: { core: "#ffd0ca", edge: "#ff6b6b", glow: "#ff8585", alpha: 1, energy: 0.82 },
  thinking: { core: "#ffe3e0", edge: "#a33434", glow: "#ff6b6b", alpha: 0.96, energy: 0.42 },
  muted: { core: "#d8d5ce", edge: "#8f8a82", glow: "#8f8a82", alpha: 0.66, energy: 0.12 },
  dim: { core: "#ece9e3", edge: "#b5b0a7", glow: "#cfcbc3", alpha: 0.55, energy: 0.1 },
  warn: { core: "#ffd0ca", edge: "#e04b4b", glow: "#ff6b6b", alpha: 0.86, energy: 0.2 },
};

/** Dependency-free canvas orb from the Revision 3 prototype: organic morphing blob. */
export function Orb({ state = "idle", size = 260, className = "", onClick, ariaLabel }: OrbProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useMountEffect(function startOrbRenderLoop() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let width = 0;
    let height = 0;
    let radius = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      width = Math.max(1, Math.floor(rect.width * ratio));
      height = Math.max(1, Math.floor(rect.height * ratio));
      canvas.width = width;
      canvas.height = height;
      radius = Math.min(width, height) * 0.31;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const draw = (time: number) => {
      const palette = PALETTES[(canvas.dataset.state as OrbState) || state];
      context.clearRect(0, 0, width, height);
      const cx = width / 2;
      const cy = height / 2;
      const t = reduced ? 0 : time / 1000;
      const energy = palette.energy;

      context.save();
      context.globalAlpha = palette.alpha;
      context.beginPath();
      const points = 72;
      for (let i = 0; i <= points; i++) {
        const angle = (i / points) * Math.PI * 2;
        const wobble =
          Math.sin(angle * 3 + t * 1.35) * 0.09 +
          Math.sin(angle * 5 - t * 0.9) * 0.055 +
          Math.sin(angle * 8 + t * 0.55) * 0.025;
        const breathe = reduced ? 0 : Math.sin(t * 1.7) * 0.025 * (0.5 + energy);
        const r = radius * (1 + wobble * energy + breathe);
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r * 0.96;
        if (i === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.closePath();
      const gradient = context.createRadialGradient(
        cx - radius * 0.34,
        cy - radius * 0.38,
        radius * 0.08,
        cx,
        cy,
        radius * 1.35,
      );
      gradient.addColorStop(0, palette.core);
      gradient.addColorStop(0.48, palette.glow);
      gradient.addColorStop(1, palette.edge);
      context.fillStyle = gradient;
      context.fill();

      context.globalAlpha =
        palette.alpha * ((canvas.dataset.state as OrbState) === "listening" ? 0.34 : 0.18);
      context.strokeStyle = palette.glow;
      context.lineWidth = Math.max(1, width / 220);
      context.beginPath();
      const ring = radius * (1.28 + (reduced ? 0 : Math.sin(t * 2.1) * 0.035));
      context.arc(cx, cy, ring, 0, Math.PI * 2);
      context.stroke();
      context.restore();
      frame = requestAnimationFrame(draw);
    };

    frame = requestAnimationFrame(draw);

    return function stopOrbRenderLoop() {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  });

  return (
    <canvas
      ref={canvasRef}
      data-state={state}
      role={onClick ? "button" : "img"}
      aria-label={ariaLabel ?? `voice orb ${state}`}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={(event) => {
        if (!onClick) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      className={`block aspect-square ${className}`}
      style={size === "responsive" ? undefined : { width: size, height: size }}
    />
  );
}
