import { Canvas, useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { usePrefs } from "../lib/prefs";

/** Seeded RNG so the network is identical on every load. */
function rng(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

function buildNetwork(count: number) {
  const r = rng(42);
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < count; i++) {
    // points on a few concentric shells → "layers of law"
    const shell = [1.6, 2.3, 3.0][i % 3];
    const u = r() * 2 - 1;
    const t = r() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const jitter = 0.85 + r() * 0.3;
    pts.push(new THREE.Vector3(s * Math.cos(t), u * 0.78, s * Math.sin(t)).multiplyScalar(shell * jitter));
  }
  const edges: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const near = pts
      .map((p, j) => [j, p.distanceToSquared(pts[i])] as const)
      .filter(([j]) => j !== i)
      .sort((a, b) => a[1] - b[1])
      .slice(0, 3);
    for (const [j, d] of near) if (d < 1.4 && i < j) edges.push([i, j]);
  }
  return { pts, edges };
}

function Network({ animate }: { animate: boolean }) {
  const group = useRef<THREE.Group>(null!);
  const pulseRef = useRef<THREE.Points>(null!);
  const { pts, edges } = useMemo(() => buildNetwork(220), []);

  const nodeGeo = useMemo(() => {
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const sizes = new Float32Array(pts.length).map((_, i) => (i % 11 === 0 ? 2.2 : 1));
    g.setAttribute("size", new THREE.BufferAttribute(sizes, 1));
    return g;
  }, [pts]);

  const lineGeo = useMemo(() => {
    const arr = new Float32Array(edges.length * 6);
    edges.forEach(([a, b], k) => {
      arr.set([pts[a].x, pts[a].y, pts[a].z, pts[b].x, pts[b].y, pts[b].z], k * 6);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(arr, 3));
    return g;
  }, [pts, edges]);

  // travelling pulses = retrieval signals moving across the graph
  const PULSES = 40;
  const pulseState = useMemo(() => Array.from({ length: PULSES }, (_, i) => ({ e: (i * 7) % edges.length, t: (i * 0.137) % 1, v: 0.25 + ((i * 31) % 10) / 20 })), [edges.length]);
  const pulseGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(PULSES * 3), 3));
    return g;
  }, []);

  const nodeMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uColor: { value: new THREE.Color("#e3c893") }, uPx: { value: Math.min(window.devicePixelRatio, 2) } },
        vertexShader: `attribute float size; uniform float uPx; varying float vDepth;
          void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vDepth = clamp(1.0 - (-mv.z - 3.0)/9.0, 0.15, 1.0);
          gl_PointSize = size * 9.0 * uPx * (4.0 / -mv.z); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `uniform vec3 uColor; varying float vDepth;
          void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d); a = pow(a, 1.6);
          gl_FragColor = vec4(uColor, a * vDepth); }`,
      }),
    [],
  );

  useFrame((state, dt) => {
    if (!animate) return;
    const t = state.clock.elapsedTime;
    group.current.rotation.y += dt * 0.045;
    group.current.rotation.x = Math.sin(t * 0.15) * 0.08 + state.pointer.y * 0.12;
    group.current.rotation.z = state.pointer.x * 0.05;
    const pos = pulseGeo.attributes.position as THREE.BufferAttribute;
    pulseState.forEach((p, i) => {
      p.t += dt * p.v;
      if (p.t > 1) {
        p.t = 0;
        p.e = (p.e + 17 + i) % edges.length;
      }
      const [a, b] = edges[p.e];
      const v = pts[a].clone().lerp(pts[b], p.t);
      pos.setXYZ(i, v.x, v.y, v.z);
    });
    pos.needsUpdate = true;
  });

  return (
    <group ref={group}>
      <points geometry={nodeGeo} material={nodeMat} />
      <lineSegments geometry={lineGeo}>
        <lineBasicMaterial color="#c9a96e" transparent opacity={0.14} depthWrite={false} blending={THREE.AdditiveBlending} />
      </lineSegments>
      <points ref={pulseRef} geometry={pulseGeo}>
        <pointsMaterial color="#fff1cf" size={0.07} transparent opacity={0.95} depthWrite={false} blending={THREE.AdditiveBlending} />
      </points>
      <Core animate={animate} />
    </group>
  );
}

function Core({ animate }: { animate: boolean }) {
  const ref = useRef<THREE.Group>(null!);
  useFrame((_, dt) => {
    if (!animate) return;
    ref.current.rotation.y -= dt * 0.2;
    ref.current.rotation.x += dt * 0.07;
  });
  return (
    <group ref={ref}>
      <mesh>
        <icosahedronGeometry args={[0.72, 1]} />
        <meshBasicMaterial color="#d4b77c" wireframe transparent opacity={0.35} />
      </mesh>
      <mesh>
        <icosahedronGeometry args={[0.42, 0]} />
        <meshStandardMaterial color="#2a2418" emissive="#d4b77c" emissiveIntensity={0.55} metalness={0.9} roughness={0.25} />
      </mesh>
      {[1.05, 1.25].map((r, i) => (
        <mesh key={r} rotation={[Math.PI / 2 + i * 0.5, i * 0.7, 0]}>
          <torusGeometry args={[r, 0.004, 8, 160]} />
          <meshBasicMaterial color="#e9d6ab" transparent opacity={0.35} />
        </mesh>
      ))}
    </group>
  );
}

export function StaticNetworkFallback() {
  return (
    <svg viewBox="0 0 600 600" className="h-full w-full opacity-70" aria-hidden>
      <defs>
        <radialGradient id="g" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#d4b77c" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#d4b77c" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="300" cy="300" r="200" fill="url(#g)" />
      {[120, 180, 240].map((r) => (
        <ellipse key={r} cx="300" cy="300" rx={r} ry={r * 0.75} fill="none" stroke="#c9a96e" strokeOpacity="0.25" />
      ))}
      {Array.from({ length: 48 }, (_, i) => {
        const a = (i / 48) * Math.PI * 2;
        const r = [120, 180, 240][i % 3];
        return <circle key={i} cx={300 + Math.cos(a) * r} cy={300 + Math.sin(a) * r * 0.75} r={i % 7 === 0 ? 3.5 : 1.8} fill="#e3c893" />;
      })}
    </svg>
  );
}

export default function KnowledgeNetwork() {
  const { allow3d, reducedMotion } = usePrefs();
  if (!allow3d) return <StaticNetworkFallback />;
  return (
    <Canvas camera={{ position: [0, 0.3, 7.2], fov: 45 }} dpr={[1, 1.75]} gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      frameloop={reducedMotion ? "demand" : "always"}>
      <ambientLight intensity={0.3} />
      <pointLight position={[3, 3, 4]} intensity={30} color="#f2dcae" />
      <Network animate={!reducedMotion} />
    </Canvas>
  );
}
