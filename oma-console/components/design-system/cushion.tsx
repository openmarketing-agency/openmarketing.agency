/** The design system's button: a clay cushion in one of the palette's tones. Pass `asChild` to give a link the same look. */

import { Slot } from "@radix-ui/react-slot";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export type CushionTone = "white" | "navy" | "peach" | "mint" | "sky" | "lemon" | "lilac" | "idle";
/** xs 34px and control 40px for page and dialog actions; sm 42px and md 46px for flows; round for icon buttons. */
export type CushionSize = "xs" | "control" | "sm" | "md" | "round";

type CushionProps = ComponentProps<"button"> & { tone?: CushionTone; size?: CushionSize; asChild?: boolean };

export function Cushion({ tone = "white", size = "md", asChild = false, className, ...props }: CushionProps) {
  const Component = asChild ? Slot : "button";
  return <Component data-tone={tone} data-size={size} className={cn("ds-cushion", className)} {...props} />;
}
