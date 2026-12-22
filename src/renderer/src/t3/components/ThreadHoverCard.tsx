import { createContext, type ReactNode } from "react";

import { Tooltip } from "../../ui";
import "./ThreadHoverCard.css";

/** A row detail is a big card: it waits longer than a button hint so passing over rows does not raise one. */
export const THREAD_HOVER_OPEN_DELAY_MS = 700;

/** 窄窗抽屉右侧放不下详情卡，卡片会翻到列表上盖住下面的行，抽屉里干脆不弹 */
export const ThreadHoverCardOff = createContext(false);

export function ThreadHoverCardPopup({ children }: { children: ReactNode }) {
  return (
    <Tooltip placement="right top" offset={4} variant="card" className="t3-hover-card-tooltip">
      {children}
    </Tooltip>
  );
}

export function ThreadHoverCard({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="t3-hover-card">
      <div className="t3-hover-card__title">
        {title}
      </div>
      <div className="t3-hover-card__body">{children}</div>
      {footer}
    </div>
  );
}
