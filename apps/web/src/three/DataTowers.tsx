import { OrbitControls, RoundedBox } from "@react-three/drei";
import { LabelLayer, SafeHtml } from "./LabelLayer";
import { Canvas, useFrame } from "@react-three/fiber";
import { useRef, useState } from "react";
import * as THREE from "three";
import { usePrefs } from "../lib/prefs";

export interface Tower {
  label: string;
  value: number;
}

function Bar({ x, h, label, value, delay, animate }: { x: number; h: number; label: string; value: number; delay: number; animate: boolean }) {
  const ref = useRef<THREE.Group>(null!);
  const [hover, setHover] = useState(false);
  const grown = useRef(animate ? 0 : 1);
  useFrame((state, dt) => {
    if (state.clock.elapsedTime > delay) grown.current = Math.min(1, grown.current + dt * 1.4);
    const k = 1 - Math.pow(1 - grown.current, 3);
    ref.current.scale.y = Math.max(0.001, k);
  });
  return (
    <group position={[x, 0, 0]}>
      <group ref={ref}>
        <RoundedBox args={[0.62, h, 0.62]} radius={0.05} position={[0, h / 2, 0]}
          onPointerOver={(e) => { e.stopPropagation(); setHover(true); }} onPointerOut={() => setHover(false)}>
          <meshPhysicalMaterial color={hover ? "#f0d9a6" : "#c9a96e"} metalness={0.85} roughness={0.28} clearcoat={0.6}
            emissive="#4a3b1f" emissiveIntensity={hover ? 0.6 : 0.25} />
        </RoundedBox>
      </group>
      <SafeHtml position={[0, h + 0.35, 0]} center distanceFactor={7} style={{ pointerEvents: "none" }}>
        <div style={{ font: "500 13px Manrope", color: "#f3eee3", textAlign: "center", whiteSpace: "nowrap" }}>{value}</div>
      </SafeHtml>
      <SafeHtml position={[0, -0.32, 0.4]} center distanceFactor={7} style={{ pointerEvents: "none" }}>
        <div style={{ font: "500 10px JetBrains Mono", letterSpacing: "0.12em", textTransform: "uppercase", color: "#a39d91", whiteSpace: "nowrap" }}>{label}</div>
      </SafeHtml>
    </group>
  );
}

function Scene({ data, animate }: { data: Tower[]; animate: boolean }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const gap = 1.05;
  const off = ((data.length - 1) * gap) / 2;
  return (
    <>
      <ambientLight intensity={0.35} />
      <directionalLight position={[4, 6, 5]} intensity={2.2} color="#fff0d2" />
      <pointLight position={[-4, 2, -2]} intensity={12} color="#d4b77c" />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.001, 0]}>
        <circleGeometry args={[Math.max(4, off + 2), 64]} />
        <meshStandardMaterial color="#121214" metalness={0.6} roughness={0.5} />
      </mesh>
      <gridHelper args={[12, 24, "#3a3326", "#1d1c1a"]} position={[0, 0.002, 0]} />
      {data.map((d, i) => (
        <Bar key={d.label} x={i * gap - off} h={0.25 + (d.value / max) * 2.6} label={d.label} value={d.value} delay={0.15 * i} animate={animate} />
      ))}
      <OrbitControls enablePan={false} enableZoom={false} minPolarAngle={0.7} maxPolarAngle={1.35} autoRotate={animate} autoRotateSpeed={0.5} />
    </>
  );
}

export default function DataTowers({ data, height = 300 }: { data: Tower[]; height?: number }) {
  const { allow3d, reducedMotion } = usePrefs();
  if (!data.length) return <div className="grid place-items-center text-sm text-mist" style={{ height }}>No processed documents yet.</div>;
  if (!allow3d) {
    const max = Math.max(1, ...data.map((d) => d.value));
    return (
      <div className="flex items-end gap-4 px-4" style={{ height }}>
        {data.map((d) => (
          <div key={d.label} className="flex flex-1 flex-col items-center gap-2">
            <span className="text-sm">{d.value}</span>
            <div className="w-full rounded-t-md bg-gradient-to-t from-gold-deep to-gold" style={{ height: `${(d.value / max) * (height - 70)}px` }} />
            <span className="eyebrow !text-[0.6rem] !text-mist">{d.label}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <LabelLayer height={height}>
      <Canvas camera={{ position: [0, 3.2, 6.4], fov: 40 }} dpr={[1, 1.5]} frameloop={reducedMotion ? "demand" : "always"}>
        <Scene data={data} animate={!reducedMotion} />
      </Canvas>
    </LabelLayer>
  );
}
