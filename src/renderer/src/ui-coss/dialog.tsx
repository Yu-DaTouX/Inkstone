// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）的 dialog 与 alert-dialog。
// 砚的改动：两种对话框合在一个文件里，共用外框和遮罩样式；导入路径改为本地；层级改用 --z-modal，盖过设置弹窗；
// 弹层容器带 data-react-aria-top-layer，旧的 react-aria 弹窗（设置窗口）打开时才不会把它设成 inert、抢回焦点或当成点在外面；
// 打开时登记到 modalLayer，全局快捷键暂停、下层设置窗口变模糊；遮罩默认透明（设置窗口自己会变模糊），可用 backdropClassName 换掉；
// 垂直居中（和旧对话框一致）；另加遮罩和引导窗口尺寸两个类名（Tailwind 只扫本目录）；过渡改用砚的时长与缓动令牌；外框 --r-box、--line2 细边、--shadow-pop-drop；去掉移动端贴底样式、右上角关闭按钮和 ScrollArea（Panel 改成普通滚动区）；
// 两种说明都用 text-balance：text-pretty 在中文里只挪一个字，末行仍会只剩两三个字。

import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useEffect, useRef } from "react";
import type React from "react";
import { popModal, pushModal } from "../lib/modalLayer";
import { cn } from "./cn";

const backdropClass =
  "fixed inset-0 z-[calc(var(--z-modal)+100)] transition-opacity duration-(--dur-3) ease-linear data-ending-style:opacity-0 data-starting-style:opacity-0";
const viewportClass =
  "fixed inset-0 z-[calc(var(--z-modal)+100)] grid grid-rows-[1fr_auto_1fr] justify-items-center p-6";
const popupClass =
  "relative row-start-2 flex max-h-full min-h-0 w-full min-w-0 max-w-md origin-center flex-col rounded-(--r-box) border-[length:var(--hair,1px)] border-(--line2) bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-(--shadow-pop-drop) outline-none transition-[translate,opacity] duration-(--dur-3) ease-linear data-ending-style:opacity-0 data-starting-style:opacity-0 data-ending-style:translate-y-1 data-starting-style:translate-y-1";

/** 压暗并轻微模糊的遮罩（和旧对话框一致） */
export const dialogScrimClassName = "bg-(--scrim) backdrop-blur-[2px]";
/** 引导窗口用的大尺寸：宽 880、高 640，窗口小时跟着缩 */
export const dialogWizardClassName = "h-[min(640px,calc(100vh-48px))] max-w-[880px] overflow-hidden";

function ModalLayer(): null {
  const token = useRef(Symbol("coss-dialog")).current;
  useEffect(() => {
    pushModal(token);
    return () => popModal(token);
  }, [token]);
  return null;
}

interface PopupExtras {
  backdropClassName?: string;
}

export const Dialog: typeof DialogPrimitive.Root = DialogPrimitive.Root;

export function DialogPopup({
  className,
  backdropClassName,
  children,
  ...props
}: DialogPrimitive.Popup.Props & PopupExtras): React.ReactElement {
  return (
    <DialogPrimitive.Portal data-react-aria-top-layer="">
      <DialogPrimitive.Backdrop
        className={cn(backdropClass, backdropClassName)}
        data-coss=""
        data-slot="dialog-backdrop"
      />
      <DialogPrimitive.Viewport className={viewportClass} data-coss="" data-slot="dialog-viewport">
        <DialogPrimitive.Popup className={cn(popupClass, className)} data-slot="dialog-popup" {...props}>
          <ModalLayer />
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </DialogPrimitive.Portal>
  );
}

export function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props): React.ReactElement {
  return (
    <DialogPrimitive.Title
      className={cn("m-0 font-semibold text-lg leading-tight text-balance", className)}
      data-slot="dialog-title"
      {...props}
    />
  );
}

export function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props): React.ReactElement {
  return (
    <DialogPrimitive.Description
      className={cn("m-0 text-muted-foreground text-sm text-balance", className)}
      data-slot="dialog-description"
      {...props}
    />
  );
}

export const AlertDialog: typeof AlertDialogPrimitive.Root = AlertDialogPrimitive.Root;

export function AlertDialogPopup({
  className,
  backdropClassName,
  children,
  ...props
}: AlertDialogPrimitive.Popup.Props & PopupExtras): React.ReactElement {
  return (
    <AlertDialogPrimitive.Portal data-react-aria-top-layer="">
      <AlertDialogPrimitive.Backdrop
        className={cn(backdropClass, backdropClassName)}
        data-coss=""
        data-slot="alert-dialog-backdrop"
      />
      <AlertDialogPrimitive.Viewport className={viewportClass} data-coss="" data-slot="alert-dialog-viewport">
        <AlertDialogPrimitive.Popup className={cn(popupClass, className)} data-slot="alert-dialog-popup" {...props}>
          <ModalLayer />
          {children}
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Viewport>
    </AlertDialogPrimitive.Portal>
  );
}

export function AlertDialogTitle({ className, ...props }: AlertDialogPrimitive.Title.Props): React.ReactElement {
  return (
    <AlertDialogPrimitive.Title
      className={cn("m-0 font-semibold text-lg leading-tight text-balance", className)}
      data-slot="alert-dialog-title"
      {...props}
    />
  );
}

export function AlertDialogDescription({ className, ...props }: AlertDialogPrimitive.Description.Props): React.ReactElement {
  return (
    <AlertDialogPrimitive.Description
      className={cn("m-0 whitespace-pre-line text-muted-foreground text-sm text-balance", className)}
      data-slot="alert-dialog-description"
      {...props}
    />
  );
}

/** 对话框正文：标题和说明下面的内容，太长时自己滚动 */
export function DialogBody({ className, ...props }: React.ComponentProps<"div">): React.ReactElement {
  return <div className={cn("flex min-h-0 flex-col gap-3 overflow-auto px-6 pb-2", className)} data-slot="dialog-body" {...props} />;
}

/** 对话框底部：按钮靠右，取消在左、确认在右 */
export function DialogFooter({ className, ...props }: React.ComponentProps<"div">): React.ReactElement {
  return <div className={cn("flex flex-wrap-reverse items-center justify-end gap-2 px-6 pt-4 pb-6", className)} data-slot="dialog-footer" {...props} />;
}

/** 对话框顶部：标题和一句说明 */
export function DialogHeader({ className, ...props }: React.ComponentProps<"div">): React.ReactElement {
  return <div className={cn("flex flex-col gap-2 p-6 pb-3", className)} data-slot="dialog-header" {...props} />;
}
