// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：只留 default/outline/ghost/destructive-outline 四种样式和 default/sm/xs/2xs/icon-sm/icon-xs/icon-2xs 七种尺寸（xs、2xs 四种给主界面工具栏，高度跟随 --size-btn / --size-btn-sm，随界面密度变化，圆角与主界面按钮一致）；ghost 在 aria-pressed 时保持底色；去掉手形光标；去掉立体边与小阴影，圆角用 --r-ctl、边线用 --hair；悬停底色与文字色和阴影一起走 100ms 匀速过渡；导入路径改为本地。

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { Spinner } from "./spinner";
import { cn } from "./cn";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

export const buttonVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-(--r-ctl) border-[length:var(--hair,1px)] font-medium outline-none transition-[color,background-color,border-color,box-shadow] motion-reduce:transition-none before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 data-loading:select-none data-loading:text-transparent text-sm [&_svg:not([class*='opacity-'])]:opacity-80 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        default: "h-(--size-ctl-lg) px-[calc(--spacing(3)-1px)]",
        "icon-sm": "size-(--size-ctl-md)",
        "icon-xs":
          "size-(--size-btn) rounded-(--r-ctl) before:rounded-[inherit] [&_svg:not([class*='size-'])]:size-3.5",
        "icon-2xs":
          "size-(--size-btn-sm) rounded-(--r-ctl) before:rounded-[inherit] [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-(--size-ctl-md) gap-1.5 px-[calc(--spacing(2.5)-1px)]",
        xs: "h-(--size-btn) gap-1 rounded-(--r-ctl) px-2 before:rounded-[inherit] text-xs [&_svg:not([class*='size-'])]:size-3.5",
        "2xs": "h-(--size-btn-sm) gap-1 rounded-(--r-ctl) px-1.5 before:rounded-[inherit] text-xs [&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        default:
          " border-primary bg-primary text-primary-foreground hover:bg-primary/90 data-pressed:bg-primary/90 *:data-[slot=button-loading-indicator]:text-primary-foreground [:active,[data-pressed]]: [:disabled,:active,[data-pressed]]:shadow-none",
        "destructive-outline":
          "border-input bg-popover not-dark:bg-clip-padding text-destructive-foreground hover:border-destructive/32 hover:bg-destructive/4 data-pressed:border-destructive/32 data-pressed:bg-destructive/4 *:data-[slot=button-loading-indicator]:text-foreground dark:bg-input/32 [:disabled,:active,[data-pressed]]:shadow-none",
        ghost:
          "border-transparent text-foreground hover:bg-accent aria-pressed:bg-accent data-pressed:bg-accent *:data-[slot=button-loading-indicator]:text-foreground",
        outline:
          "border-input bg-popover not-dark:bg-clip-padding text-foreground hover:bg-accent/50 data-pressed:bg-accent/50 *:data-[slot=button-loading-indicator]:text-foreground dark:bg-input/32 dark:data-pressed:bg-input/64 dark:hover:bg-input/64 [:disabled,:active,[data-pressed]]:shadow-none",
      },
    },
  },
);

export interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: VariantProps<typeof buttonVariants>["variant"];
  size?: VariantProps<typeof buttonVariants>["size"];
  loading?: boolean;
}

export function Button({
  className,
  variant,
  size,
  render,
  children,
  loading = false,
  disabled: disabledProp,
  ...props
}: ButtonProps): React.ReactElement {
  const isDisabled: boolean = Boolean(loading || disabledProp);
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] =
    render ? undefined : "button";

  const defaultProps = {
    children: (
      <>
        {children}
        {loading && (
          <Spinner
            className="pointer-events-none absolute"
            data-slot="button-loading-indicator"
          />
        )}
      </>
    ),
    className: cn(buttonVariants({ className, size, variant })),
    "aria-disabled": loading || undefined,
    "data-loading": loading ? "" : undefined,
    "data-slot": "button",
    disabled: isDisabled,
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
