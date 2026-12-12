// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）的 toggle 与 toggle-group。
// 砚的改动：导入路径改为本地；样式沿用砚的 ui-toggle 类，和输入框里还在用的旧切换按钮外观一致，不用 coss 的配色；
// 选中态写成 data-selected（砚的样式里 data-pressed 指按下那一下）；加了砚的尺寸、仅图标、悬停提示；
// 单选组可以设成不许全部取消（disallowEmpty），对应原来的 disallowEmptySelection。

import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import * as React from "react";
import { cn } from "./cn";
import { Tooltip, TooltipHint, TooltipTrigger, type TooltipPlacement } from "../ui/Tooltip";

export type ToggleSize = "micro" | "xs" | "sm" | "md";
export type ToggleVariant = "ghost" | "outline";

const ToggleGroupStyle = React.createContext<{ size?: ToggleSize; variant?: ToggleVariant }>({});

export interface ToggleProps extends Omit<TogglePrimitive.Props, "className" | "render"> {
  className?: string;
  size?: ToggleSize;
  variant?: ToggleVariant;
  /** 只放图标的方形按钮 */
  icon?: boolean;
  tooltip?: React.ReactNode;
  tooltipShortcut?: React.ReactNode;
  tooltipPlacement?: TooltipPlacement;
  "data-testid"?: string;
}

export const Toggle = React.forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
  { size: sizeProp, variant: variantProp, icon, tooltip, tooltipShortcut, tooltipPlacement, className, ...props },
  ref,
) {
  const group = React.useContext(ToggleGroupStyle);
  const size = sizeProp ?? group.size ?? "sm";
  const variant = variantProp ?? group.variant ?? "ghost";
  const button = (
    <TogglePrimitive
      {...props}
      ref={ref}
      data-slot="toggle"
      className={cn("ui-toggle", `ui-toggle--${size}`, `ui-toggle--${variant}`, icon && "ui-toggle--icon", className)}
      render={(buttonProps, state) => (
        <button {...buttonProps} data-pressed={undefined} data-selected={state.pressed ? "" : undefined} />
      )}
    />
  );
  if (tooltip == null || tooltip === false) return button;
  return (
    <TooltipTrigger>
      {button}
      <Tooltip placement={tooltipPlacement}>
        <TooltipHint label={tooltip} shortcut={tooltipShortcut} />
      </Tooltip>
    </TooltipTrigger>
  );
});

export interface ToggleGroupProps<Value extends string = string>
  extends Omit<ToggleGroupPrimitive.Props<Value>, "className" | "render"> {
  className?: string;
  size?: ToggleSize;
  variant?: ToggleVariant | "segmented";
  /** 单选时不许点掉当前项，让组里总有一项选中 */
  disallowEmpty?: boolean;
}

export function ToggleGroup<Value extends string = string>({
  size,
  variant = "ghost",
  disallowEmpty,
  onValueChange,
  className,
  children,
  ...props
}: ToggleGroupProps<Value>): React.ReactElement {
  const itemVariant: ToggleVariant = variant === "outline" ? "outline" : "ghost";
  return (
    <ToggleGroupPrimitive<Value>
      {...props}
      data-slot="toggle-group"
      data-variant={variant}
      className={cn("ui-toggle-group", `ui-toggle-group--${variant}`, className)}
      onValueChange={(next, details) => {
        if (disallowEmpty && next.length === 0) return;
        onValueChange?.(next, details);
      }}
    >
      <ToggleGroupStyle.Provider value={{ size, variant: itemVariant }}>{children}</ToggleGroupStyle.Provider>
    </ToggleGroupPrimitive>
  );
}
