// 改编自 coss ui（https://github.com/cosscom/coss，commit 30e2d2bc，MIT 许可，见同目录 LICENSE）
// 去掉了切换触发器时的视口尺寸动画；加了 card 版式（悬停卡片）和 testId。
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type React from "react";
import { cn } from "./cn";

export const TooltipProvider: typeof TooltipPrimitive.Provider =
  TooltipPrimitive.Provider;

export const Tooltip: typeof TooltipPrimitive.Root = TooltipPrimitive.Root;

export function TooltipTrigger(
  props: TooltipPrimitive.Trigger.Props,
): React.ReactElement {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

const variantClass = {
  /** 一行提示：小字、紧凑内边距 */
  hint: "max-w-80 px-2 py-1 text-xs",
  /** 悬停卡片：正文字号、宽一些的内边距 */
  card: "max-w-80 px-2.5 py-2 text-left text-sm",
} as const;

export function TooltipPopup({
  className,
  align = "center",
  sideOffset = 6,
  alignOffset = 0,
  side = "top",
  anchor,
  variant = "hint",
  testId,
  children,
  ...props
}: TooltipPrimitive.Popup.Props & {
  align?: TooltipPrimitive.Positioner.Props["align"];
  side?: TooltipPrimitive.Positioner.Props["side"];
  sideOffset?: TooltipPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: TooltipPrimitive.Positioner.Props["alignOffset"];
  anchor?: TooltipPrimitive.Positioner.Props["anchor"];
  variant?: keyof typeof variantClass;
  testId?: string;
}): React.ReactElement {
  return (
    <TooltipPrimitive.Portal data-react-aria-top-layer="">
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-[var(--z-modal)] max-w-(--available-width)"
        data-coss=""
        data-slot="tooltip-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <TooltipPrimitive.Popup
          className={cn(
            "relative origin-(--transform-origin) text-balance rounded-md border bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-md/5 transition-[scale,opacity] duration-100 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-md)-1px)] before:shadow-(--shadow-bevel) data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 data-instant:duration-0 motion-reduce:transition-none",
            variantClass[variant],
            className,
          )}
          data-slot="tooltip-popup"
          data-testid={testId}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}
