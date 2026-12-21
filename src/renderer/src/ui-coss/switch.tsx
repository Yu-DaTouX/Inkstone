// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：导入路径改为本地；滑块和底色的过渡改用砚的时长与缓动令牌，滑块移动更明显；滑块改用不透明的浮起底色（砚的 --bg 半透明，浅色下关着时看不清）；深色下关着时滑块改用次要文字色，免得和底色混在一起。

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "./cn";
import type React from "react";

export function Switch({
  className,
  ...props
}: SwitchPrimitive.Root.Props): React.ReactElement {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "inline-flex h-[calc(var(--thumb-size)+2px)] w-[calc(var(--thumb-size)*2-2px)] shrink-0 items-center rounded-full p-px outline-none transition-[background-color,box-shadow] duration-(--dur-1) ease-linear focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background data-disabled:cursor-not-allowed data-checked:bg-primary data-unchecked:bg-input data-disabled:opacity-64 [--thumb-size:--spacing(4)]",
        className,
      )}
      data-slot="switch"
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block aspect-square h-full rounded-(--thumb-size) bg-popover shadow-sm/10 dark:data-unchecked:bg-muted-foreground [transition:translate_var(--dur-2)_linear] data-checked:translate-x-[calc(var(--thumb-size)-4px)] rtl:data-checked:-translate-x-[calc(var(--thumb-size)-4px)]",
        )}
        data-slot="switch-thumb"
      />
    </SwitchPrimitive.Root>
  );
}

export { SwitchPrimitive };
