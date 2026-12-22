// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：去掉立体边、小阴影与聚焦光晕（聚焦换 accent 边，外壳另画 --ring-focus 键盘焦点环、强制颜色模式用 Highlight 轮廓，错误态边色用不透明的 destructive；悬停 --line-ctl 边），圆角 --r-ctl；导入路径改为本地。

import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "./cn";
import type * as React from "react";

export type InputProps = Omit<
  InputPrimitive.Props & React.RefAttributes<HTMLInputElement>,
  "size"
> & {
  size?: "sm" | "default" | "lg" | number;
  unstyled?: boolean;
  nativeInput?: boolean;
};

export function Input({
  className,
  size = "default",
  unstyled = false,
  nativeInput = false,
  style,
  ...props
}: InputProps): React.ReactElement {
  const inputClassName = cn(
    "w-full min-w-0 rounded-[inherit] px-[calc(--spacing(3)-1px)] text-foreground outline-none [transition:background-color_5000000s_ease-in-out_0s] placeholder:text-muted-foreground/72 h-[calc(var(--size-ctl-lg)-2px)] leading-[calc(var(--size-ctl-lg)-2px)] autofill:[-webkit-text-fill-color:var(--foreground)]",
    size === "sm" &&
      "px-[calc(--spacing(2.5)-1px)] h-[calc(var(--size-ctl-md)-2px)] leading-[calc(var(--size-ctl-md)-2px)]",
    size === "lg" && "h-[calc(var(--size-ctl-lg)+2px)] leading-[calc(var(--size-ctl-lg)+2px)]",
    props.type === "search" &&
      "[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none [&::-webkit-search-results-button]:appearance-none [&::-webkit-search-results-decoration]:appearance-none",
    props.type === "file" &&
      "text-muted-foreground file:me-3 file:bg-transparent file:font-medium file:text-foreground file:text-sm",
  );

  return (
    <span
      className={
        cn(
          !unstyled &&
            "relative inline-flex w-full rounded-(--r-ctl) border-[length:var(--hair,1px)] border-input bg-background not-dark:bg-clip-padding transition-shadow before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] not-has-disabled:not-has-focus-visible:not-has-aria-invalid:hover:border-(--line-ctl) has-focus-visible:has-aria-invalid:border-destructive has-aria-invalid:border-destructive has-focus-visible:border-ring has-autofill:bg-foreground/4 has-disabled:opacity-64 has-focus-visible:shadow-(--ring-focus) forced-colors:has-focus-visible:outline-2 forced-colors:has-focus-visible:outline-offset-1 forced-colors:has-focus-visible:outline-[Highlight] text-sm dark:bg-input/32 dark:has-autofill:bg-foreground/8",
          className,
        ) || undefined
      }
      data-size={size}
      data-slot="input-control"
    >
      {nativeInput ? (
        <input
          className={inputClassName}
          data-slot="input"
          size={typeof size === "number" ? size : undefined}
          style={typeof style === "function" ? undefined : style}
          {...props}
        />
      ) : (
        <InputPrimitive
          className={inputClassName}
          data-slot="input"
          size={typeof size === "number" ? size : undefined}
          style={style}
          {...props}
        />
      )}
    </span>
  );
}

export { InputPrimitive };
