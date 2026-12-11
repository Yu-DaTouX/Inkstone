// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：导入路径改为本地；加了 data-slot 和旧接口用的字段类名。

import { CheckboxGroup as CheckboxGroupPrimitive } from "@base-ui/react/checkbox-group";
import { cn } from "./cn";
import type React from "react";

export function CheckboxGroup({
  className,
  ...props
}: CheckboxGroupPrimitive.Props): React.ReactElement {
  return (
    <CheckboxGroupPrimitive
      className={cn("flex flex-col items-start gap-3", className)}
      data-slot="checkbox-group"
      {...props}
    />
  );
}

// 砚的表单字段：撑满整行、间距收紧，供 ui/Checkbox 的旧接口使用（类名写在这里才会被 Tailwind 扫到）。
export const checkboxGroupFieldClass = "items-stretch gap-2";

export { CheckboxGroupPrimitive };
