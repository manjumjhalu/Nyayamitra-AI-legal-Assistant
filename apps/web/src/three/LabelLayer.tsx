import { Html } from "@react-three/drei";
import { createContext, useContext, useRef, type ComponentProps, type ReactNode, type RefObject } from "react";

/**
 * drei's <Html> appends its label elements directly to the canvas container, outside React's control. When a page
 * with a 3D scene is removed during a route transition, React then finds that container changed and throws
 * "removeChild: the node to be removed is not a child of this node", which can unmount the whole app (blank page).
 * Labels are therefore rendered into a dedicated overlay element that React owns but never renders into, so it is
 * removed together with the page in one step.
 */
const LabelLayerContext = createContext<RefObject<HTMLDivElement | null> | null>(null);

export function LabelLayer({ height, children }: { height: number; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  return (
    <LabelLayerContext.Provider value={layer}>
      <div style={{ height, position: "relative" }}>
        {children}
        <div ref={layer} aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }} />
      </div>
    </LabelLayerContext.Provider>
  );
}

export function SafeHtml(props: ComponentProps<typeof Html>) {
  const layer = useContext(LabelLayerContext);
  return <Html {...props} portal={(layer ?? undefined) as any} />;
}
