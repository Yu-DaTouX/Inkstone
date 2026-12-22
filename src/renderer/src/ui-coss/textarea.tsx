// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：去掉立体边、小阴影与聚焦光晕（聚焦换 accent 边，外壳另画 --ring-focus 键盘焦点环、强制颜色模式用 Highlight 轮廓，错误态边色用不透明的 destructive；悬停 --line-ctl 边），圆角 --r-ctl；加 textareaClassName，用来给内部 textarea 追加类名；导入路径改为本地。

import { Field as FieldPrimitive } from "@base-ui/react/field";
import { mergeProps } from "@base-ui/react/merge-props";
import { cn } from "./cn";
import type * as React from "react";

export type TextareaProps = React.ComponentPropsWithoutRef<"textarea"> &
  React.RefAttributes<HTMLTextAreaElement> & {
    size?: "sm" | "default" | "lg" | number;
    unstyled?: boolean;
    textareaClassName?: string;
  };

export function Textarea({
  className,
  size = "default",
  unstyled = false,
  textareaClassName,
  ref,
  ...props
}: TextareaProps): React.ReactElement {
  return (
    <span
      className={
        cn(
          !unstyled &&
            "relative inline-grid w-full rounded-(--r-ctl) border-[length:var(--hair,1px)] border-input bg-background not-dark:bg-clip-padding transition-shadow before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] has-focus-visible:has-aria-invalid:border-destructive has-aria-invalid:border-destructive has-focus-visible:border-ring has-disabled:opacity-64 has-focus-visible:shadow-(--ring-focus) forced-colors:has-focus-visible:outline-2 forced-colors:has-focus-visible:outline-offset-1 forced-colors:has-focus-visible:outline-[Highlight] not-has-disabled:not-has-focus-visible:not-has-aria-invalid:hover:border-(--line-ctl) text-sm dark:bg-input/32",
          className,
        ) || undefined
      }
      data-size={size}
      data-slot="textarea-control"
    >
      <FieldPrimitive.Control
        ref={ref}
        value={props.value}
        defaultValue={props.defaultValue}
        disabled={props.disabled}
        id={props.id}
        name={props.name}
        render={(defaultProps: React.ComponentProps<"textarea">) => (
          <textarea
            className={cn(
              "field-sizing-content min-h-17.5 w-full rounded-[inherit] px-[calc(--spacing(3)-1px)] py-[calc(--spacing(1.5)-1px)] text-foreground outline-none placeholder:text-muted-foreground/72",
              size === "sm" &&
                "min-h-16.5 px-[calc(--spacing(2.5)-1px)] py-[calc(--spacing(1)-1px)]",
              size === "lg" &&
                "min-h-18.5 py-[calc(--spacing(2)-1px)]",
              textareaClassName,
            )}
            data-slot="textarea"
            {...mergeProps(defaultProps, props)}
          />
        )}
      />
    </span>
  );
}

/** 旧 TextArea 适配层用：最小高度改读 --ui-textarea-min-h，业务样式可以只改这个变量；不允许拖拽改尺寸。 */
export const textareaAdapterClass =
  "min-h-(--ui-textarea-min-h) resize-none";
