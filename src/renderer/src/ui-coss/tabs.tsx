// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：去掉手形光标；导入路径改为本地；指示条尺寸一次到位，滑动只用 transform（indicator-flip）；下划线指示条用前景色（和砚原来的墨线一致）并改圆头；标签列表会裁切外溢内容，焦点环画在内侧。
// 另加 ui/Tabs 用的紧凑尺寸类名（须写在本目录，Tailwind 才会扫到）。

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import * as React from "react";
import { cn } from "./cn";
import { createIndicatorFlip } from "./indicator-flip";
import {
  type SegmentedControlSize,
  segmentedControlIndicatorSurfaceClassName,
  segmentedControlItemLayoutClassName,
  segmentedControlItemSizeClassNames,
} from "./segmented-control";

type TabsVariant = "default" | "underline";
type TabsSize = SegmentedControlSize;

const TabsListContext: React.Context<TabsSize> =
  React.createContext<TabsSize>("default");

export function Tabs({
  className,
  ...props
}: TabsPrimitive.Root.Props): React.ReactElement {
  return (
    <TabsPrimitive.Root
      className={cn(
        "flex flex-col gap-2 data-[orientation=vertical]:flex-row",
        className,
      )}
      data-slot="tabs"
      {...props}
    />
  );
}

export function TabsList({
  variant = "default",
  size = "default",
  className,
  children,
  ...props
}: TabsPrimitive.List.Props & {
  size?: TabsSize;
  variant?: TabsVariant;
}): React.ReactElement {
  return (
    <TabsPrimitive.List
      className={cn(
        "relative z-0 flex w-fit items-center justify-center gap-x-0.5 text-muted-foreground",
        "data-[orientation=vertical]:flex-col",
        variant === "default"
          ? "rounded-lg bg-muted p-0.5 text-muted-foreground/72"
          : "data-[orientation=vertical]:px-1 data-[orientation=horizontal]:py-1 *:data-[slot=tabs-tab]:hover:bg-accent",
        className,
      )}
      data-size={size}
      data-slot="tabs-list"
      {...props}
    >
      <TabsListContext.Provider value={size}>
        {children}
      </TabsListContext.Provider>
      <TabsIndicator
        className={cn(
          "absolute bottom-0 left-0 h-(--active-tab-height) w-(--active-tab-width) translate-x-(--active-tab-left) -translate-y-(--active-tab-bottom)",
          variant === "underline"
            ? "z-10 rounded-full bg-foreground data-[orientation=horizontal]:h-0.5 data-[orientation=vertical]:w-0.5 data-[orientation=vertical]:-translate-x-px data-[orientation=horizontal]:translate-y-px"
            : cn("-z-1", segmentedControlIndicatorSurfaceClassName),
        )}
        data-slot="tab-indicator"
      />
    </TabsPrimitive.List>
  );
}

// Base UI 直接改指示条的 style（几何变量），在那之后、绘制之前补位移动画
function TabsIndicator(
  props: TabsPrimitive.Indicator.Props,
): React.ReactElement {
  const attach = React.useCallback((el: HTMLSpanElement | null) => {
    if (!el) return undefined;
    const flip = createIndicatorFlip();
    flip.place(el);
    const observer = new MutationObserver(() => flip.update(el));
    observer.observe(el, { attributeFilter: ["style", "hidden"], attributes: true });
    return () => {
      observer.disconnect();
      flip.dispose();
    };
  }, []);
  return <TabsPrimitive.Indicator ref={attach} {...props} />;
}

export function TabsTab({
  className,
  size,
  ...props
}: TabsPrimitive.Tab.Props & {
  size?: TabsSize;
}): React.ReactElement {
  const contextSize: TabsSize = React.useContext(TabsListContext);
  const resolvedSize: TabsSize = size ?? contextSize;

  return (
    <TabsPrimitive.Tab
      className={cn(
        "relative flex shrink-0 grow items-center justify-center whitespace-nowrap rounded-md border border-transparent font-medium outline-none transition-[color,background-color,box-shadow] hover:text-muted-foreground focus-visible:shadow-(--ring-focus-inset) forced-colors:focus-visible:outline-2 forced-colors:focus-visible:-outline-offset-2 forced-colors:focus-visible:outline-[Highlight] data-disabled:pointer-events-none data-[orientation=vertical]:w-full data-[orientation=vertical]:justify-start data-active:text-foreground data-disabled:opacity-64 text-sm",
        segmentedControlItemLayoutClassName,
        segmentedControlItemSizeClassNames[resolvedSize],
        className,
      )}
      data-size={resolvedSize}
      data-slot="tabs-tab"
      {...props}
    />
  );
}

export function TabsPanel({
  className,
  ...props
}: TabsPrimitive.Panel.Props): React.ReactElement {
  return (
    <TabsPrimitive.Panel
      className={cn("flex-1 outline-none", className)}
      data-slot="tabs-content"
      {...props}
    />
  );
}

export {
  TabsPrimitive,
  TabsTab as TabsTrigger,
  TabsPanel as TabsContent,
  type TabsSize,
  type TabsVariant,
};


// 工具栏用的紧凑下划线标签：行高跟砚的按钮一样，底部一条细线，正文字号，未选中常规字重。
export const tabsCompactRootClassName = "min-w-0 gap-3";
export const tabsCompactListClassName =
  "w-auto max-w-full min-w-0 justify-start gap-x-0.5 overflow-x-auto [scrollbar-width:none] data-[orientation=horizontal]:border-b data-[orientation=horizontal]:border-border data-[orientation=horizontal]:py-0 data-[orientation=vertical]:border-e data-[orientation=vertical]:border-border data-[orientation=vertical]:px-0";
export const tabsCompactTabClassName =
  "grow-0 rounded-b-none px-2 font-normal text-muted-foreground data-active:font-medium h-(--size-btn) text-[length:var(--t-body)] [&_svg:not([class*='size-'])]:size-3.5";
