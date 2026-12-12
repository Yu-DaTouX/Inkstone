// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：只保留就地列表要用的部分（输入框、列表、项、分组、空状态），不带弹层；
// 输入框换成砚的输入组，左侧固定放搜索图标；列表不包 ScrollArea，滚动交给调用方的容器；导入路径改为本地。

import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import type * as React from "react";
import { Search } from "../ui/icons";
import { cn } from "./cn";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group";

export const Autocomplete: typeof AutocompletePrimitive.Root =
  AutocompletePrimitive.Root;

export function AutocompleteInput({
  className,
  inputClassName,
  ...props
}: Omit<AutocompletePrimitive.Input.Props, "size" | "className"> & {
  className?: string;
  inputClassName?: string;
}): React.ReactElement {
  return (
    <InputGroup className={className} data-slot="autocomplete-input-group">
      <InputGroupAddon className="shrink-0">
        <Search size={15} aria-hidden="true" />
      </InputGroupAddon>
      <AutocompletePrimitive.Input
        data-slot="autocomplete-input"
        render={<InputGroupInput nativeInput size="sm" type="search" className={inputClassName} />}
        {...props}
      />
    </InputGroup>
  );
}

export function AutocompleteList({
  className,
  ...props
}: AutocompletePrimitive.List.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.List
      className={cn("not-empty:scroll-py-1", className)}
      data-slot="autocomplete-list"
      {...props}
    />
  );
}

export function AutocompleteItem({
  children,
  ...props
}: AutocompletePrimitive.Item.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Item
      data-slot="autocomplete-item"
      // 砚的列表样式认 data-focused，这里把高亮状态同步过去
      render={(itemProps, state) => (
        <div {...itemProps} data-focused={state.highlighted ? "" : undefined} />
      )}
      {...props}
    >
      {children}
    </AutocompletePrimitive.Item>
  );
}

export function AutocompleteGroup({
  className,
  ...props
}: AutocompletePrimitive.Group.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Group
      className={className}
      data-slot="autocomplete-group"
      {...props}
    />
  );
}

export function AutocompleteGroupLabel({
  className,
  ...props
}: AutocompletePrimitive.GroupLabel.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.GroupLabel
      className={className}
      data-slot="autocomplete-group-label"
      render={<header />}
      {...props}
    />
  );
}

export function AutocompleteEmpty({
  className,
  ...props
}: AutocompletePrimitive.Empty.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Empty
      className={className}
      data-slot="autocomplete-empty"
      {...props}
    />
  );
}

export { AutocompletePrimitive };
