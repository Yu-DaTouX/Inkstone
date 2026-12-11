// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可，Copyright (c) 2025 coss.com and Origin UI）。
// 砚的改动：图标换成 ui/icons；导入路径改为本地。
import { cn } from "./cn";
import { LoaderCircle } from "../ui/icons";
import type React from "react";

export function Spinner({
  className,
  ...props
}: React.ComponentProps<typeof LoaderCircle>): React.ReactElement {
  return (
    <LoaderCircle
      aria-label="Loading"
      className={cn("animate-spin", className)}
      role="status"
      {...props}
    />
  );
}
