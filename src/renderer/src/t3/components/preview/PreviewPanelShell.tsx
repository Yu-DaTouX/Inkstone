import {
  type CSSProperties,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { RESIZABLE_WIDTH_PROPERTY, syncRightPanelChrome } from "../../hooks/useResizableWidth";
import {
  type PreviewPanelInlineSize,
  usePreviewPanelInlineSize,
} from "../../hooks/usePreviewPanelInlineSize";
import { cx } from "../../../ui/cx";
import { markRightPanelSliding } from "../../../lib/panel-slide";
import { RightPanelResizeHandle } from "./RightPanelResizeHandle";
import "./PreviewPanelShell.css";

export type PreviewPanelMode = "inline" | "sheet";

export interface PreviewPanelShellProps {
  mode: PreviewPanelMode;
  maximized?: boolean;
  open?: boolean;
  width: number;
  room?: number;
  dock?: number;
  span?: number;
  minWidth?: number;
  onWidth: (width: number) => void;
  label?: string;
  testId?: string;
  toggleSelector?: string;
  inlineSize?: PreviewPanelInlineSize;
  /** 面板贴着窗口右边：宽度变化时把窗口顶部的按钮一起推开 */
  windowChrome?: boolean;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  children: ReactNode;
}

const DEFAULT_TOGGLE_SELECTOR = '[data-testid="v3-head-panel-toggle"], [data-testid="rp-hide"]';
const KEYBOARD_STEP = 16;

export function PreviewPanelShell(props: PreviewPanelShellProps) {
  if (props.inlineSize) return <PreviewPanelShellFrame {...props} inlineSize={props.inlineSize} />;
  return <ResizablePreviewPanelShell {...props} />;
}

function ResizablePreviewPanelShell(props: PreviewPanelShellProps) {
  const [overlayChosen, setOverlayChosen] = useState(false);
  const dock = props.dock;
  const minWidth = props.minWidth ?? 360;
  const shownWidth =
    dock === undefined || overlayChosen ? props.width : Math.min(props.width, Math.max(minWidth, dock));
  const { onWidth: storeWidth } = props;
  const onWidth = useCallback(
    (next: number) => {
      setOverlayChosen(dock !== undefined && next > dock);
      storeWidth(next);
    },
    [dock, storeWidth],
  );
  const inlineSize = usePreviewPanelInlineSize({
    enabled: props.mode === "inline" && !props.maximized,
    width: shownWidth,
    room: props.room,
    siblingMinWidth: dock !== undefined ? 0 : undefined,
    minWidth: props.minWidth,
    windowChrome: props.windowChrome,
    onWidth,
  });
  return <PreviewPanelShellFrame {...props} onWidth={onWidth} inlineSize={inlineSize} />;
}

function PreviewPanelShellFrame(props: PreviewPanelShellProps & { inlineSize: PreviewPanelInlineSize }) {
  const isInline = props.mode === "inline";
  const collapsible = isInline && props.open !== undefined;
  const open = props.open ?? true;
  const maximized = props.maximized ?? false;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const returnedFocus = useRef(false);
  const { width, handlers, observeRow } = props.inlineSize;
  const attachHost = useCallback(
    (host: HTMLDivElement | null) => {
      if (!host) {
        hostRef.current = null;
        return;
      }
      hostRef.current = host;
      const stopObservingRow = observeRow(host);
      return () => {
        hostRef.current = null;
        stopObservingRow();
      };
    },
    [observeRow],
  );
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !collapsible) return;
    return () => {
      if (!host.contains(host.ownerDocument.activeElement) && !returnedFocus.current) return;
      queueMicrotask(() => {
        if (host.ownerDocument.activeElement === host.ownerDocument.body) {
          host.ownerDocument
            .querySelector<HTMLButtonElement>(props.toggleSelector ?? DEFAULT_TOGGLE_SELECTOR)
            ?.focus();
        }
      });
    };
  }, [collapsible, hostRef, props.toggleSelector]);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const collapsed = collapsible && !open;
    if (!collapsed) returnedFocus.current = false;
    if (collapsed && host.contains(host.ownerDocument.activeElement)) {
      const toggle = host.ownerDocument.querySelector<HTMLButtonElement>(
        props.toggleSelector ?? DEFAULT_TOGGLE_SELECTOR,
      );
      toggle?.focus();
      returnedFocus.current = toggle !== null && host.ownerDocument.activeElement === toggle;
    }
    host.toggleAttribute("inert", collapsed);
  }, [collapsible, open, hostRef, props.toggleSelector]);

  const minWidth = props.minWidth ?? 360;
  const maxWidth = Math.max(minWidth, props.inlineSize.maxWidth ?? props.room ?? width);
  const onHandleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "ArrowLeft") props.onWidth(Math.min(maxWidth, width + KEYBOARD_STEP));
    else if (event.key === "ArrowRight") props.onWidth(Math.max(minWidth, width - KEYBOARD_STEP));
    else if (event.key === "Home") props.onWidth(minWidth);
    else if (event.key === "End") props.onWidth(maxWidth);
    else return;
    event.preventDefault();
  };

  const floating = isInline && !maximized;
  const docked = isInline && (!maximized || props.span !== undefined);
  const overlay = floating && props.dock !== undefined && width > props.dock;
  const slides = docked && collapsible && !maximized;
  const slidOpen = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !slides || slidOpen.current === open) return undefined;
    slidOpen.current = open;
    return markRightPanelSliding(host);
  }, [open, slides]);
  const windowChrome = props.windowChrome ?? true;
  const chromeWidth = isInline && open && !maximized ? width : 0;
  useLayoutEffect(() => {
    if (!windowChrome) return undefined;
    const dock = props.dock;
    syncRightPanelChrome(chromeWidth, dock);
    return () => syncRightPanelChrome(0, dock);
  }, [windowChrome, chromeWidth, props.dock]);

  return (
    <div
      ref={attachHost}
      data-testid={props.testId}
      onKeyDown={props.onKeyDown}
      role="region"
      aria-label={props.label}
      data-workspace-unavailable={collapsible && !open ? "true" : undefined}
      data-preview-panel-mode={props.mode}
      data-preview-panel-maximized={maximized ? "true" : "false"}
      data-rp-overlay={overlay ? "" : undefined}
      className={cx(
        "t3-rp",
        !docked && "t3-rp--floating",
        !isInline && "t3-rp--block",
        isInline && !docked && "t3-rp--inline",
        docked && "t3-rp--docked",
        docked && collapsible && "t3-rp--collapsible",
        docked && collapsible && !open && "t3-rp--collapsed",
        docked && collapsible && "t3-rp--slides",
      )}
      style={
        isInline
          ? ({
              [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
              ...(docked && props.dock !== undefined ? { "--rp-dock": `${Math.max(0, Math.floor(props.dock))}px` } : null),
              ...(maximized && !docked ? { width: "100%" } : null),
            } as CSSProperties)
          : undefined
      }
    >
      {floating ? (
        <RightPanelResizeHandle
          handlers={handlers}
          label={props.label}
          value={width}
          min={minWidth}
          max={maxWidth}
          onKeyDown={onHandleKeyDown}
          className="t3-rp__resize"
        />
      ) : null}
      <div
        data-rp-surface
        data-native-clip={docked ? '' : undefined}
        className={cx(
          "t3-rp__surface",
          docked && "t3-rp__surface--docked",
          docked && maximized && "t3-rp__surface--maximized",
          docked && collapsible && "t3-rp__surface--slides",
          docked && collapsible && (open ? "t3-rp__surface--open" : "t3-rp__surface--closed"),
        )}
        style={maximized && docked && props.span !== undefined ? { width: `${Math.floor(props.span)}px` } : undefined}
      >
        <div className={cx("t3-rp__body", collapsible && "t3-rp__body--clip")}>
          <div className="t3-rp__content">{props.children}</div>
        </div>
      </div>
    </div>
  );
}
