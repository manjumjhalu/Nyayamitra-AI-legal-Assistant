import { OrbitControls } from "@react-three/drei";
import { LabelLayer, SafeHtml } from "./LabelLayer";
import { Canvas } from "@react-three/fiber";
import { useMemo, useState } from "react";
import * as THREE from "three";
import { usePrefs } from "../lib/prefs";

export interface GNode { id: string; type: "document" | "statute" | "precedent" | "court" | "case" | "party" | "advocate" | "judge" | "provision" | "evidence" | "issue"; label: string; repo?: string; weight?: number }
export interface GLink { source: string; target: string; kind: string }

const COLORS: Record<GNode["type"], string> = { document: "#f3eee3", statute: "#d4b77c", precedent: "#8fb8a8", court: "#b79ad6", case: "#e9d6ab", party: "#d9a35a", advocate: "#c98f6b", judge: "#b79ad6", provision: "#d4b77c", evidence: "#d27a6c", issue: "#7fb59a" };

/** Small deterministic 3D force layout (no external lib): repulsion + springs + centering. */
function layout(nodes: GNode[], links: GLink[]) {
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const P = nodes.map((_, i) => {
    const a = i * 2.399963; // golden angle
    const y = 1 - (i / Math.max(1, nodes.length - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(4);
  });
  const L = links.map((l) => [idx.get(l.source), idx.get(l.target)]).filter(([a, b]) => a !== undefined && b !== undefined) as [number, number][];
  const v = new THREE.Vector3();
  for (let it = 0; it < 220; it++) {
    const F = P.map(() => new THREE.Vector3());
    for (let i = 0; i < P.length; i++)
      for (let j = i + 1; j < P.length; j++) {
        v.subVectors(P[i], P[j]);
        const d2 = Math.max(0.05, v.lengthSq());
        v.multiplyScalar(1.6 / d2);
        F[i].add(v);
        F[j].sub(v);
      }
    for (const [a, b] of L) {
      v.subVectors(P[b], P[a]);
      const d = v.length();
      v.multiplyScalar((d - 1.6) * 0.06);
      F[a].add(v);
      F[b].sub(v);
    }
    const cool = 1 - it / 240;
    P.forEach((p, i) => {
      F[i].addScaledVector(p, -0.02);
      F[i].clampLength(0, 0.5);
      p.addScaledVector(F[i], cool);
    });
  }
  // fit the finished layout inside the camera's view: sparse graphs (few links) otherwise drift out of frame
  const centre = P.reduce((acc, p) => acc.add(p), new THREE.Vector3()).multiplyScalar(1 / Math.max(1, P.length));
  P.forEach((p) => p.sub(centre));
  const maxR = Math.max(1e-6, ...P.map((p) => p.length()));
  if (maxR > 4.2 || maxR < 1.5) P.forEach((p) => p.multiplyScalar(4.2 / maxR));
  return { P, L };
}

function GraphScene({ nodes, links, onSelect, selected }: { nodes: GNode[]; links: GLink[]; onSelect: (n: GNode | null) => void; selected: GNode | null }) {
  const { P, L } = useMemo(() => layout(nodes, links), [nodes, links]);
  const [hover, setHover] = useState<number | null>(null);
  const lineGeo = useMemo(() => {
    const arr = new Float32Array(L.length * 6);
    L.forEach(([a, b], k) => arr.set([P[a].x, P[a].y, P[a].z, P[b].x, P[b].y, P[b].z], k * 6));
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(arr, 3));
    return g;
  }, [P, L]);
  return (
    <>
      <ambientLight intensity={0.5} />
      <pointLight position={[6, 6, 6]} intensity={60} color="#fff0d2" />
      <lineSegments geometry={lineGeo}>
        <lineBasicMaterial color="#c9a96e" transparent opacity={0.22} />
      </lineSegments>
      {nodes.map((n, i) => {
        const r = n.type === "document" || n.type === "case" ? 0.24 : 0.12 + Math.min(0.22, (n.weight ?? 1) * 0.05);
        const active = hover === i || selected?.id === n.id;
        return (
          <group key={n.id} position={P[i]}>
            <mesh onPointerOver={(e) => { e.stopPropagation(); setHover(i); document.body.style.cursor = "pointer"; }}
              onPointerOut={() => { setHover(null); document.body.style.cursor = ""; }}
              onClick={(e) => { e.stopPropagation(); onSelect(n); }}>
              {n.type === "statute" || n.type === "provision" ? <octahedronGeometry args={[r * 1.3, 0]} /> : <sphereGeometry args={[r, 24, 24]} />}
              <meshStandardMaterial color={COLORS[n.type]} emissive={COLORS[n.type]} emissiveIntensity={active ? 0.9 : 0.25} metalness={0.5} roughness={0.35} />
            </mesh>
            {(active || n.type === "document" || n.type === "case" || (n.weight ?? 0) >= 2) && (
              <SafeHtml distanceFactor={9} position={[0, r + 0.18, 0]} center style={{ pointerEvents: "none" }}>
                <div style={{ font: "500 11px Manrope", color: "#f3eee3", background: "rgba(12,12,14,.85)", border: "1px solid rgba(212,183,124,.3)", padding: "3px 8px", borderRadius: 6, whiteSpace: "nowrap", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {n.type === "document" && !active ? n.label.replace(/ on \d{1,2} \w+, \d{4}$/, "").slice(0, 34) : n.label}
                </div>
              </SafeHtml>
            )}
          </group>
        );
      })}
      <OrbitControls enablePan={false} autoRotate={!selected} autoRotateSpeed={0.35} minDistance={3} maxDistance={24} />
    </>
  );
}

export default function Graph3D({ nodes, links, height = 520, onSelect, selected }: { nodes: GNode[]; links: GLink[]; height?: number; onSelect: (n: GNode | null) => void; selected: GNode | null }) {
  const { allow3d } = usePrefs();
  if (!nodes.length) return <div className="grid place-items-center text-sm text-mist" style={{ height }}>No processed documents to graph yet.</div>;
  if (!allow3d) {
    return (
      <div className="scroll-thin grid gap-2 overflow-auto p-4 sm:grid-cols-2" style={{ height }}>
        {nodes.filter((n) => n.type !== "document").map((n) => (
          <button key={n.id} onClick={() => onSelect(n)} className="glass rounded-lg px-3 py-2 text-left text-sm">
            <span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: COLORS[n.type] }} />{n.label}
            <span className="ml-2 text-mist">×{n.weight ?? 1}</span>
          </button>
        ))}
      </div>
    );
  }
  return (
    <LabelLayer height={height}>
      <Canvas camera={{ position: [0, 0, 11], fov: 50 }} dpr={[1, 1.5]} onPointerMissed={() => onSelect(null)}>
        <GraphScene nodes={nodes} links={links} onSelect={onSelect} selected={selected} />
      </Canvas>
    </LabelLayer>
  );
}

export const GRAPH_COLORS = COLORS;
