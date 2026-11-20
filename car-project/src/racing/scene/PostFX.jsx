import { useEffect } from "react";
import * as THREE from "three";
import { useThree } from "@react-three/fiber";
import { EffectComposer, N8AO, Bloom, SMAA, ToneMapping, Vignette, HueSaturation, BrightnessContrast } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { useGame } from "../store";

// Low graphics: no post-processing at all (every pass is a full-screen draw). The renderer
// does the same ACES tone mapping itself instead, so the colours stay close.
function DirectToneMapping() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const { gl } = get();
    gl.toneMapping = THREE.ACESFilmicToneMapping;
    return () => {
      gl.toneMapping = THREE.NoToneMapping;
    };
  }, [get]);
  return null;
}

export default function PostFX() {
  const quality = useGame((s) => s.quality);
  if (quality === "low") return <DirectToneMapping />;
  return (
    <EffectComposer multisampling={0} enableNormalPass={false} key={quality}>
      {quality === "high" || quality === "medium" ? (
        <N8AO
          aoRadius={2.2}
          distanceFalloff={0.8}
          intensity={2.4}
          // halfRes is avoided: it breaks render-target setup on three r187.
          quality={quality === "high" ? "medium" : "performance"}
        />
      ) : (
        <></>
      )}
      <Bloom mipmapBlur luminanceThreshold={1.1} luminanceSmoothing={0.2} intensity={0.55} radius={0.72} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      <HueSaturation saturation={0.04} />
      <BrightnessContrast contrast={0.06} />
      <SMAA />
      <Vignette offset={0.32} darkness={0.42} />
    </EffectComposer>
  );
}
