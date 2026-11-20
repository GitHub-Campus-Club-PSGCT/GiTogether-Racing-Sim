// Lobby finale: a small name tag over another car, in the HUD's language (dark graphite glass, Titillium Web).
// It faces the camera, is fully there within FULL_M, fades out by GONE_M, and steps aside when you're right on top of
// the car (you'd drive through the label). update(visible, distance) is called every frame by the scene.
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import * as THREE from "three";

const FULL_M = 55;
const GONE_M = 130;
const TOO_CLOSE_M = 6;
const HEIGHT = 1.85; // metres above the car's origin
const W = 512;
const H = 112;

function drawTag(canvas, name) {
  const g = canvas.getContext("2d");
  g.clearRect(0, 0, W, H);
  g.font = "600 52px 'Titillium Web', system-ui, sans-serif";
  let text = name || "";
  while (g.measureText(text).width > W - 72 && text.length > 3) text = text.slice(0, -2);
  if (text !== name) text = `${text.trimEnd()}…`;
  const tw = g.measureText(text).width;
  const pw = Math.min(W - 8, tw + 56);
  const x = (W - pw) / 2;
  const r = 22;
  // Pill: graphite glass with an even hairline (the HUD's --glass-hud / --glass-edge).
  g.beginPath();
  g.roundRect(x, 12, pw, H - 24, r);
  g.fillStyle = "rgba(12, 16, 22, 0.72)";
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = "rgba(255, 255, 255, 0.16)";
  g.stroke();
  g.fillStyle = "#ededed";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, W / 2, H / 2 + 2);
}

const NameTag = forwardRef(function NameTag({ name }, ref) {
  const spriteRef = useRef();
  const { texture, material } = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    drawTag(canvas, name);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    // Redraw once the game font has loaded (the first draw may use the fallback).
    document.fonts?.load("600 52px 'Titillium Web'").then(() => {
      drawTag(canvas, name);
      tex.needsUpdate = true;
    });
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0 });
    return { texture: tex, material: mat };
  }, [name]);
  useEffect(() => () => { texture.dispose(); material.dispose(); }, [texture, material]);

  useImperativeHandle(
    ref,
    () => ({
      update(visible, distance) {
        const sprite = spriteRef.current;
        if (!sprite) return;
        let o = 0;
        if (visible && distance > TOO_CLOSE_M) {
          o = distance <= FULL_M ? 1 : Math.max(0, 1 - (distance - FULL_M) / (GONE_M - FULL_M));
          if (distance < TOO_CLOSE_M + 6) o *= (distance - TOO_CLOSE_M) / 6;
        }
        // Eased toward the target, so a tag never pops in or out.
        material.opacity += (o - material.opacity) * 0.18;
        sprite.visible = material.opacity > 0.01;
      },
    }),
    [material],
  );

  return <sprite ref={spriteRef} material={material} position={[0, HEIGHT, 0]} scale={[2.3, 2.3 * (H / W), 1]} />;
});

export default NameTag;
