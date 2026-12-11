// 源自 coss ui（https://github.com/cosscom/ui，提交 30e2d2bc，MIT 许可）。
import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
