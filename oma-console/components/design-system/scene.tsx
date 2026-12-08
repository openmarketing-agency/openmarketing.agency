/** A full-bleed background: the scene's picture once it's exported, its gradient stand-in until then. */

import type { ComponentProps, CSSProperties } from "react";

import { cn } from "@/lib/utils";

import { scenes, type SceneName } from "./art";

type SceneProps = ComponentProps<"div"> & { scene: SceneName };

export function Scene({ scene, className, style, ...props }: SceneProps) {
  const image = scenes[scene].src;
  return (
    <div data-scene={scene} className={cn("ds-scene", className)}
      style={image ? { "--scene-image": `url(${image})`, ...style } as CSSProperties : style} {...props} />
  );
}
