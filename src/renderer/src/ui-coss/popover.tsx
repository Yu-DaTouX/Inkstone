// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：导入路径改为本地；弹层 --r-box、--line2 边、--shadow-pop-drop；弹层层级改用 --z-pop，容器带 data-coss 与
// data-react-aria-top-layer（旧的 react-aria 弹窗打开时不会把它设成 inert）；去掉 Viewport（砚不在多个触发器间切换内容），
// 滚动放在内层，边框不跟着滚；内边距用 padding 选（面板 12px、紧凑 6px、无）；弹出只做淡入，减少动效时关掉。

import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type * as React from "react";
import { useCallback, useRef, useState } from "react";
import { cn } from "./cn";

export const Popover: typeof PopoverPrimitive.Root = PopoverPrimitive.Root;

export function PopoverTrigger({
  className,
  ...props
}: PopoverPrimitive.Trigger.Props): React.ReactElement {
  return (
    <PopoverPrimitive.Trigger
      className={className}
      data-slot="popover-trigger"
      {...props}
    />
  );
}

const paddingClass = {
  default: "p-3",
  compact: "p-1.5",
  none: "p-0",
} as const;

/** 没有 Base UI 触发器时，关闭后把焦点还给定位用的按钮（否则内容里的输入框一卸载焦点就丢到 body） */
function anchorFocus(
  anchor: PopoverPrimitive.Positioner.Props["anchor"],
): React.RefObject<HTMLElement | null> | undefined {
  if (anchor && typeof anchor === "object" && "current" in anchor) {
    return anchor as React.RefObject<HTMLElement | null>;
  }
  return undefined;
}

export function PopoverPopup({
  children,
  className,
  side = "bottom",
  align = "center",
  sideOffset = 4,
  alignOffset = 0,
  anchor,
  padding = "default",
  testId,
  initialFocus,
  finalFocus,
  ...props
}: PopoverPrimitive.Popup.Props & {
  side?: PopoverPrimitive.Positioner.Props["side"];
  align?: PopoverPrimitive.Positioner.Props["align"];
  sideOffset?: PopoverPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: PopoverPrimitive.Positioner.Props["alignOffset"];
  anchor?: PopoverPrimitive.Positioner.Props["anchor"];
  /** 内边距：default 12px（面板），compact 6px（列表），none 由内容自己排 */
  padding?: keyof typeof paddingClass;
  testId?: string;
}): React.ReactElement {
  const popupRef = useRef<HTMLDivElement | null>(null);
  // 打开时：内容里已经自动聚焦的输入框保持不动；键盘打开聚焦第一个可操作项；鼠标打开只聚焦弹层本身，不在按钮上冒出焦点环
  const defaultInitialFocus = useCallback((openType: string) => {
    const popup = popupRef.current;
    if (popup?.contains(document.activeElement)) return false;
    return openType === "keyboard" ? true : popup;
  }, []);
  return (
    <PopoverPrimitive.Portal data-react-aria-top-layer="">
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-[calc(var(--z-pop)+10)] max-w-(--available-width)"
        data-coss=""
        data-slot="popover-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <PopoverPrimitive.Popup
          className={cn(
            "relative flex max-w-[calc(100vw-1rem)] origin-(--transform-origin) rounded-(--r-box) border-[length:var(--hair,1px)] border-(--line2) bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-(--shadow-pop-drop) outline-none transition-[translate,opacity] duration-(--dur-2) ease-linear focus:outline-none data-starting-style:opacity-0 data-ending-style:opacity-0 data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-[side=top]:data-ending-style:translate-y-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=right]:data-ending-style:-translate-x-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=left]:data-ending-style:translate-x-1 motion-reduce:transition-none",
            className,
          )}
          data-slot="popover-popup"
          data-testid={testId}
          finalFocus={finalFocus ?? anchorFocus(anchor)}
          initialFocus={initialFocus ?? defaultInitialFocus}
          ref={popupRef}
          {...props}
        >
          <div
            className={cn(
              "relative max-h-(--available-height) w-full min-w-0 overflow-y-auto",
              paddingClass[padding],
            )}
            data-slot="popover-viewport"
          >
            {children}
          </div>
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

/** Popover 和 Menu 的 onOpenChange 第二个参数都满足这个形状，所以这个状态也能给 coss 菜单用 */
interface AnchoredChangeDetails {
  reason: string;
  event: Event;
  cancel: () => void;
}

/**
 * 关闭是因为点了（或焦点移到）定位按钮时取消这次关闭并返回 true，交给按钮自己切换开关。
 * 开关状态由外部管理（受控 open）时直接在 onOpenChange 里先调它。
 */
export function keepOpenForAnchor(
  anchorRef: React.RefObject<Element | null>,
  next: boolean,
  details: AnchoredChangeDetails,
): boolean {
  if (next || (details.reason !== "outside-press" && details.reason !== "focus-out")) return false;
  // 焦点移到触发按钮上（关闭原因是 focus-out）也算点了按钮
  const related = details.event instanceof FocusEvent ? details.event.relatedTarget : null;
  const target = related ?? details.event.target;
  if (target instanceof Node && anchorRef.current?.contains(target)) {
    details.cancel();
    return true;
  }
  return false;
}

/**
 * 由砚自己的按钮（react-aria Button）开关、用 anchor 定位的弹出层状态。
 * 点触发按钮时 Base UI 会先当成点在外面（或焦点移出）关掉，按钮再把它打开；这里把这次关闭取消，按钮按下就能正常收起。
 */
export function useAnchoredPopover<T extends HTMLElement = HTMLButtonElement>(
  options: { defaultOpen?: boolean; onOpenChange?: (open: boolean) => void } = {},
) {
  const anchorRef = useRef<T | null>(null);
  const [open, setOpenState] = useState(options.defaultOpen ?? false);
  const openRef = useRef(open);
  const notifyRef = useRef(options.onOpenChange);
  notifyRef.current = options.onOpenChange;
  const setOpen = useCallback((next: boolean) => {
    if (openRef.current === next) return;
    openRef.current = next;
    setOpenState(next);
    notifyRef.current?.(next);
  }, []);
  const onOpenChange = useCallback(
    (next: boolean, details: AnchoredChangeDetails) => {
      if (keepOpenForAnchor(anchorRef, next, details)) return;
      setOpen(next);
    },
    [setOpen],
  );
  const toggle = useCallback(() => setOpen(!openRef.current), [setOpen]);
  return { anchorRef, open, setOpen, toggle, onOpenChange };
}

export function PopoverClose({
  ...props
}: PopoverPrimitive.Close.Props): React.ReactElement {
  return <PopoverPrimitive.Close data-slot="popover-close" {...props} />;
}

export function PopoverTitle({
  className,
  ...props
}: PopoverPrimitive.Title.Props): React.ReactElement {
  return (
    <PopoverPrimitive.Title
      className={cn("font-semibold text-sm leading-none", className)}
      data-slot="popover-title"
      {...props}
    />
  );
}

export function PopoverDescription({
  className,
  ...props
}: PopoverPrimitive.Description.Props): React.ReactElement {
  return (
    <PopoverPrimitive.Description
      className={cn("text-muted-foreground text-xs", className)}
      data-slot="popover-description"
      {...props}
    />
  );
}
