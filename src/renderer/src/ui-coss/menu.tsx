// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：导入路径改为本地；图标换成 ui/icons；弹层 --r-box、--line2 边、--shadow-pop-drop，项 --r-ctl；行高跟随 --size-menu-row（紧凑/舒适密度）；
// 弹层层级改用 --z-pop，容器带 data-coss 与 data-react-aria-top-layer（旧的 react-aria 弹窗打开时不会把菜单设成 inert）；
// 菜单项沿用砚的写法：图标、说明、右侧取值、快捷键、危险色、禁用原因；id 写进 data-key，调试场景靠它点菜单项；
// 勾选项和单选项默认点完就关，和原来的菜单一致；弹出只做淡入，减少动效时关掉。

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type * as React from "react";
import { Check, ChevronRight } from "../ui/icons";
import { cn } from "./cn";

export const Menu: typeof MenuPrimitive.Root = MenuPrimitive.Root;

export function MenuTrigger({
  className,
  ...props
}: MenuPrimitive.Trigger.Props): React.ReactElement {
  return (
    <MenuPrimitive.Trigger
      className={className}
      data-slot="menu-trigger"
      {...props}
    />
  );
}

export function MenuPopup({
  children,
  className,
  sideOffset = 4,
  align = "start",
  alignOffset,
  side = "bottom",
  anchor,
  testId,
  fullHeight = false,
  ...props
}: MenuPrimitive.Popup.Props & {
  /** 不设 24rem 上限，只受窗口可用高度限制（新建面板这类要一屏看全的菜单） */
  fullHeight?: boolean;
  align?: MenuPrimitive.Positioner.Props["align"];
  sideOffset?: MenuPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: MenuPrimitive.Positioner.Props["alignOffset"];
  side?: MenuPrimitive.Positioner.Props["side"];
  anchor?: MenuPrimitive.Positioner.Props["anchor"];
  testId?: string;
}): React.ReactElement {
  return (
    <MenuPrimitive.Portal data-react-aria-top-layer="">
      <MenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-[calc(var(--z-pop)+10)]"
        data-coss=""
        data-slot="menu-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          className={cn(
            "relative flex max-w-80 not-[class*='w-']:min-w-32 origin-(--transform-origin) rounded-(--r-box) border-[length:var(--hair,1px)] border-(--line2) bg-popover not-dark:bg-clip-padding text-foreground shadow-(--shadow-pop-drop) outline-none transition-[translate,opacity] duration-(--dur-2) ease-linear focus:outline-none data-starting-style:opacity-0 data-ending-style:opacity-0 data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-[side=top]:data-ending-style:translate-y-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=right]:data-ending-style:-translate-x-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=left]:data-ending-style:translate-x-1 motion-reduce:transition-none",
            className,
          )}
          data-slot="menu-popup"
          data-testid={testId}
          {...props}
        >
          <div className={cn(fullHeight ? "max-h-(--available-height)" : "max-h-[min(var(--available-height),24rem)]", "w-full overflow-y-auto p-1 has-data-checkable:**:data-[slot=menu-item]:not-data-checkable:ps-8 has-data-checkable:**:data-[slot=menu-sub-trigger]:ps-8")}>
            {children}
          </div>
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function MenuGroup(
  props: MenuPrimitive.Group.Props,
): React.ReactElement {
  return <MenuPrimitive.Group data-slot="menu-group" {...props} />;
}

const itemClassName =
  "flex min-h-(--size-menu-row) w-full cursor-default select-none items-center gap-2 rounded-(--r-ctl) px-2 py-1 text-sm text-foreground outline-none data-disabled:pointer-events-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-[tone=danger]:text-destructive-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0";

export interface MenuItemSlots {
  /** 写进 data-key，调试场景按它找菜单项 */
  id?: string;
  icon?: React.ReactNode;
  description?: React.ReactNode;
  trailingValue?: React.ReactNode;
  shortcut?: React.ReactNode;
  tone?: "default" | "danger";
  /** 禁用时替换说明，并保持说明清晰可读 */
  disabledReason?: React.ReactNode;
}

function ItemBody({
  icon,
  description,
  trailingValue,
  shortcut,
  disabled,
  disabledReason,
  children,
}: MenuItemSlots & {
  disabled?: boolean;
  children?: React.ReactNode;
}): React.ReactElement {
  const desc = disabled && disabledReason != null ? disabledReason : description;
  const dim = disabled ? "opacity-64" : undefined;
  return (
    <>
      {icon != null ? (
        <span
          aria-hidden="true"
          className={cn(
            "inline-flex h-5 w-4 flex-none items-center justify-center text-muted-foreground in-data-[tone=danger]:text-current [&_svg:not([class*='size-'])]:size-4",
            dim,
          )}
        >
          {icon}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate", dim)}>{children}</span>
        {desc != null ? (
          <span className="whitespace-normal text-muted-foreground text-xs [overflow-wrap:anywhere]">
            {desc}
          </span>
        ) : null}
      </span>
      {trailingValue != null ? (
        <span
          className={cn(
            "ms-auto flex-none ps-3 text-muted-foreground text-xs tabular-nums",
            dim,
          )}
        >
          {trailingValue}
        </span>
      ) : null}
      {shortcut != null ? <MenuShortcut className={dim}>{shortcut}</MenuShortcut> : null}
    </>
  );
}

export function MenuItem({
  className,
  id,
  icon,
  description,
  trailingValue,
  shortcut,
  tone = "default",
  disabledReason,
  disabled,
  children,
  ...props
}: Omit<MenuPrimitive.Item.Props, "id"> & MenuItemSlots): React.ReactElement {
  return (
    <MenuPrimitive.Item
      className={cn(
        itemClassName,
        description != null || (disabled && disabledReason != null)
          ? "items-start"
          : undefined,
        disabledReason == null && "data-disabled:opacity-64",
        className,
      )}
      data-key={id}
      data-slot="menu-item"
      data-tone={tone === "danger" ? "danger" : undefined}
      disabled={disabled}
      {...props}
    >
      <ItemBody
        description={description}
        disabled={disabled}
        disabledReason={disabledReason}
        icon={icon}
        shortcut={shortcut}
        trailingValue={trailingValue}
      >
        {children as React.ReactNode}
      </ItemBody>
    </MenuPrimitive.Item>
  );
}

function CheckMark(): React.ReactElement {
  return <Check className="size-3.5" />;
}

export function MenuCheckboxItem({
  className,
  id,
  icon,
  description,
  trailingValue,
  shortcut,
  disabledReason,
  disabled,
  closeOnClick = true,
  children,
  ...props
}: Omit<MenuPrimitive.CheckboxItem.Props, "id"> &
  Omit<MenuItemSlots, "tone">): React.ReactElement {
  return (
    <MenuPrimitive.CheckboxItem
      className={cn(
        itemClassName,
        disabledReason == null && "data-disabled:opacity-64",
        className,
      )}
      closeOnClick={closeOnClick}
      data-checkable=""
      data-key={id}
      data-slot="menu-item"
      disabled={disabled}
      {...props}
    >
      <span aria-hidden="true" className="inline-flex h-5 w-4 flex-none items-center justify-center">
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckMark />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      <ItemBody
        description={description}
        disabled={disabled}
        disabledReason={disabledReason}
        icon={icon}
        shortcut={shortcut}
        trailingValue={trailingValue}
      >
        {children as React.ReactNode}
      </ItemBody>
    </MenuPrimitive.CheckboxItem>
  );
}

export function MenuRadioGroup(
  props: MenuPrimitive.RadioGroup.Props,
): React.ReactElement {
  return <MenuPrimitive.RadioGroup data-slot="menu-radio-group" {...props} />;
}

export function MenuRadioItem({
  className,
  id,
  icon,
  description,
  trailingValue,
  shortcut,
  disabledReason,
  disabled,
  closeOnClick = true,
  children,
  ...props
}: Omit<MenuPrimitive.RadioItem.Props, "id"> &
  Omit<MenuItemSlots, "tone">): React.ReactElement {
  return (
    <MenuPrimitive.RadioItem
      className={cn(
        itemClassName,
        disabledReason == null && "data-disabled:opacity-64",
        className,
      )}
      closeOnClick={closeOnClick}
      data-checkable=""
      data-key={id}
      data-slot="menu-item"
      disabled={disabled}
      {...props}
    >
      <span aria-hidden="true" className="inline-flex h-5 w-4 flex-none items-center justify-center">
        <MenuPrimitive.RadioItemIndicator>
          <CheckMark />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      <ItemBody
        description={description}
        disabled={disabled}
        disabledReason={disabledReason}
        icon={icon}
        shortcut={shortcut}
        trailingValue={trailingValue}
      >
        {children as React.ReactNode}
      </ItemBody>
    </MenuPrimitive.RadioItem>
  );
}

export function MenuGroupLabel({
  className,
  ...props
}: MenuPrimitive.GroupLabel.Props): React.ReactElement {
  return (
    <MenuPrimitive.GroupLabel
      className={cn(
        "px-2 pt-1.5 pb-0.5 font-medium text-muted-foreground text-xs",
        className,
      )}
      data-slot="menu-label"
      {...props}
    />
  );
}

export function MenuSeparator({
  className,
  ...props
}: MenuPrimitive.Separator.Props): React.ReactElement {
  return (
    <MenuPrimitive.Separator
      className={cn("mx-2 my-1 h-px bg-border", className)}
      data-slot="menu-separator"
      {...props}
    />
  );
}

export function MenuShortcut({
  className,
  ...props
}: React.ComponentProps<"kbd">): React.ReactElement {
  return (
    <kbd
      className={cn(
        "ms-auto flex-none ps-3 font-medium font-sans text-muted-foreground/72 text-xs tracking-widest",
        className,
      )}
      data-slot="menu-shortcut"
      {...props}
    />
  );
}

export const MenuSub: typeof MenuPrimitive.SubmenuRoot =
  MenuPrimitive.SubmenuRoot;

export function MenuSubTrigger({
  className,
  id,
  icon,
  description,
  trailingValue,
  disabled,
  disabledReason,
  children,
  ...props
}: Omit<MenuPrimitive.SubmenuTrigger.Props, "id"> &
  Omit<MenuItemSlots, "tone" | "shortcut">): React.ReactElement {
  return (
    <MenuPrimitive.SubmenuTrigger
      className={cn(
        itemClassName,
        "data-popup-open:bg-accent data-popup-open:text-accent-foreground",
        disabledReason == null && "data-disabled:opacity-64",
        className,
      )}
      data-key={id}
      data-slot="menu-sub-trigger"
      disabled={disabled}
      {...props}
    >
      <ItemBody
        description={description}
        disabled={disabled}
        disabledReason={disabledReason}
        icon={icon}
        trailingValue={trailingValue}
      >
        {children as React.ReactNode}
      </ItemBody>
      <ChevronRight
        aria-hidden="true"
        className="-me-0.5 size-3.5 flex-none text-muted-foreground rtl:rotate-180"
      />
    </MenuPrimitive.SubmenuTrigger>
  );
}

export function MenuSubPopup({
  sideOffset = 0,
  alignOffset = -5,
  align = "start",
  ...props
}: React.ComponentProps<typeof MenuPopup>): React.ReactElement {
  return (
    <MenuPopup
      align={align}
      alignOffset={alignOffset}
      side="inline-end"
      sideOffset={sideOffset}
      {...props}
    />
  );
}
