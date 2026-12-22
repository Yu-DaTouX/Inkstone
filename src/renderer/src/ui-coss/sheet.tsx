// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）的 sheet。
// 砚的改动：只保留抽屉本身（Root + 弹层），标题、页脚、面板等没用到的部件去掉；导入路径改为本地；
// 弹层可挂到指定容器里（侧栏抽屉挂在 .v3-root 内，盖住标题栏以下、沿用侧栏原有样式）；去掉 Viewport，弹层直接绝对定位；
// 只做左右两侧，整幅滑入（不是 coss 的 8 像素位移），时长跟随“面板动画”设置（--panel-dur）；
// 遮罩用砚的 --scrim，不模糊，从标题栏下方开始（标题栏按钮不变灰，与右栏浮层一致）；阴影交给内容自己画（带内描边的阴影画在外层会被内容盖住）；层级改用 --z-drawer；去掉右上角关闭按钮和 ScrollArea；系统要求减少动态效果时不做过渡。

import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import type React from "react";
import { cn } from "./cn";

export const Sheet: typeof SheetPrimitive.Root = SheetPrimitive.Root;

const sheetDuration = "duration-(--panel-dur,var(--dur-sheet)) ease-(--ease)";

export function SheetPopup({
  className,
  children,
  side = "left",
  container,
  keepMounted,
  backdropClassName,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "left" | "right";
  container?: SheetPrimitive.Portal.Props["container"];
  keepMounted?: boolean;
  backdropClassName?: string;
}): React.ReactElement {
  return (
    <SheetPrimitive.Portal container={container} keepMounted={keepMounted} data-react-aria-top-layer="">
      <SheetPrimitive.Backdrop
        className={cn(
          "absolute inset-x-0 top-(--size-head) bottom-0 z-[calc(var(--z-drawer)-10)] bg-(--scrim) transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none",
          sheetDuration,
          backdropClassName,
        )}
        data-slot="sheet-backdrop"
      />
      <SheetPrimitive.Popup
        className={cn(
          "absolute bottom-0 z-(--z-drawer) flex min-h-0 outline-none transition-[opacity,translate] data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none",
          sheetDuration,
          side === "left" && "left-0 data-ending-style:-translate-x-full data-starting-style:-translate-x-full",
          side === "right" && "right-0 data-ending-style:translate-x-full data-starting-style:translate-x-full",
          className,
        )}
        data-slot="sheet-popup"
        {...props}
      >
        {children}
      </SheetPrimitive.Popup>
    </SheetPrimitive.Portal>
  );
}
