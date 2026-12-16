import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { ProviderInstanceId } from "../../adapters/contracts";
import { moveProviderAt, providerDropIndex } from "./providerSidebarOrder";

const DRAG_THRESHOLD_PX = 5;
const EDGE_SCROLL_PX = 24;
const EDGE_SCROLL_STEP = 8;
const SETTLE_FALLBACK_MS = 320;
const ROW_SELECTOR = "[data-model-picker-sortable]";

interface Slot {
  id: ProviderInstanceId;
  el: HTMLElement;
  top: number;
  height: number;
}

function measureSlots(host: HTMLElement): Slot[] {
  return Array.from(host.querySelectorAll<HTMLElement>(ROW_SELECTOR)).map((el) => {
    const rect = el.getBoundingClientRect();
    return { id: el.dataset.modelPickerProvider as ProviderInstanceId, el, top: rect.top, height: rect.height };
  });
}

function stepOf(slots: ReadonlyArray<Slot>, from: number): number {
  const self = slots[from]!;
  const next = slots[from + 1];
  const prev = slots[from - 1];
  const gap = next
    ? next.top - (self.top + self.height)
    : prev
      ? self.top - (prev.top + prev.height)
      : 0;
  return self.height + Math.max(0, gap);
}

function settle(el: HTMLElement, done: () => void): void {
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    el.removeEventListener("transitionend", onEnd);
    window.clearTimeout(timer);
    done();
  };
  const onEnd = (event: TransitionEvent): void => {
    if (event.target === el && event.propertyName === "transform") finish();
  };
  const timer = window.setTimeout(finish, SETTLE_FALLBACK_MS);
  el.addEventListener("transitionend", onEnd);
}

export interface ProviderSidebarReorder {
  dragging: ProviderInstanceId | null;
  rowProps: (id: ProviderInstanceId) => {
    onPointerDownCapture: (event: PointerEvent<HTMLElement>) => void;
  };
  // 拖完松手时按钮也会收到一次按下，不能当成选中。
  consumeDragPress: () => boolean;
}

export function useProviderSidebarReorder(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  ids: ReadonlyArray<ProviderInstanceId>,
  onReorder: ((next: ProviderInstanceId[]) => void) | undefined,
): ProviderSidebarReorder {
  const [dragging, setDragging] = useState<ProviderInstanceId | null>(null);
  const idsRef = useRef(ids);
  const onReorderRef = useRef(onReorder);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressPressRef = useRef(false);
  idsRef.current = ids;
  onReorderRef.current = onReorder;

  useEffect(() => () => cleanupRef.current?.(), []);

  // 工具栏在捕获阶段就把方向键拿去移动焦点并停止传播，Alt+↑/↓ 只能在 window 捕获阶段先接住。
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const reorder = onReorderRef.current;
      const content = contentRef.current;
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>(ROW_SELECTOR) : null;
      if (!reorder || !content || !row || !content.contains(row)) return;
      event.preventDefault();
      event.stopPropagation();
      const list = idsRef.current;
      const at = list.indexOf(row.dataset.modelPickerProvider as ProviderInstanceId);
      const target = event.key === "ArrowUp" ? at - 1 : at + 1;
      if (at < 0 || target < 0 || target >= list.length) return;
      reorder(moveProviderAt(list, at, target));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [contentRef]);

  const startPointer = useCallback(
    (id: ProviderInstanceId, event: PointerEvent<HTMLElement>): void => {
      if (event.button !== 0 || !onReorderRef.current) return;
      const host = scrollRef.current;
      const content = contentRef.current;
      if (!host || !content) return;
      const startY = event.clientY;
      let pointerY = startY;
      let startScroll = host.scrollTop;
      let maxScroll = 0;
      let slots: Slot[] = [];
      let from = -1;
      let to = -1;
      let active = false;
      let settling = false;
      let frame = 0;
      const body = document.body;
      const restoreCursor = body.style.cursor;
      const restoreSelect = body.style.userSelect;

      const layout = (): void => {
        const dragged = slots[from]!;
        const first = slots[0]!;
        const last = slots[slots.length - 1]!;
        const dy = Math.max(
          first.top - dragged.top,
          Math.min(
            last.top + last.height - dragged.top - dragged.height,
            pointerY - startY + host.scrollTop - startScroll,
          ),
        );
        dragged.el.style.transform = `translate3d(0, ${dy}px, 0)`;
        const next = providerDropIndex(slots, from, dy);
        if (next === to) return;
        to = next;
        const step = stepOf(slots, from);
        slots.forEach((slot, i) => {
          if (i === from) return;
          const shift = to > from && i > from && i <= to ? -step : to < from && i >= to && i < from ? step : 0;
          slot.el.style.transform = shift ? `translate3d(0, ${shift}px, 0)` : "";
        });
      };

      const edgeScroll = (): void => {
        frame = 0;
        if (!active || settling) return;
        const rect = host.getBoundingClientRect();
        let step = 0;
        if (pointerY < rect.top + EDGE_SCROLL_PX) step = -EDGE_SCROLL_STEP;
        else if (pointerY > rect.bottom - EDGE_SCROLL_PX) step = EDGE_SCROLL_STEP;
        if (!step) return;
        const before = host.scrollTop;
        host.scrollTop = Math.max(0, Math.min(maxScroll, before + step));
        if (host.scrollTop === before) return;
        layout();
        frame = window.requestAnimationFrame(edgeScroll);
      };

      const activate = (): boolean => {
        slots = measureSlots(content);
        from = slots.findIndex((slot) => slot.id === id);
        if (from < 0 || slots.length < 2) return false;
        to = from;
        startScroll = host.scrollTop;
        maxScroll = Math.max(0, host.scrollHeight - host.clientHeight);
        active = true;
        suppressPressRef.current = true;
        content.dataset.sorting = "1";
        body.style.cursor = "grabbing";
        body.style.userSelect = "none";
        setDragging(id);
        return true;
      };

      const move = (ev: globalThis.PointerEvent): void => {
        // 合成的鼠标移动（截图时会补发）不带按键、坐标是旧的，不能拿来算位置。
        if (settling || (ev.pointerType === "mouse" && (ev.buttons & 1) === 0)) return;
        pointerY = ev.clientY;
        if (!active) {
          if (Math.abs(pointerY - startY) < DRAG_THRESHOLD_PX) return;
          if (!activate()) {
            detach();
            return;
          }
        }
        layout();
        if (!frame) frame = window.requestAnimationFrame(edgeScroll);
      };

      const detach = (): void => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("blur", cancel);
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
      };

      const reset = (next: ProviderInstanceId[] | null): void => {
        flushSync(() => {
          if (next) onReorderRef.current?.(next);
          setDragging(null);
        });
        delete content.dataset.sorting;
        for (const slot of slots) slot.el.style.transform = "";
        body.style.cursor = restoreCursor;
        body.style.userSelect = restoreSelect;
        window.setTimeout(() => {
          suppressPressRef.current = false;
        }, 0);
      };

      const finish = (commit: boolean): void => {
        detach();
        cleanupRef.current = null;
        if (!active) return;
        settling = true;
        const dragged = slots[from]!;
        const landed = commit ? to : from;
        if (!commit) {
          for (const slot of slots) if (slot !== dragged) slot.el.style.transform = "";
        }
        const offset =
          landed > from
            ? slots[landed]!.top + slots[landed]!.height - (dragged.top + dragged.height)
            : landed < from
              ? slots[landed]!.top - dragged.top
              : 0;
        dragged.el.dataset.settling = "1";
        dragged.el.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : "";
        settle(dragged.el, () => {
          delete dragged.el.dataset.settling;
          const order = slots.map((slot) => slot.id);
          reset(landed !== from ? moveProviderAt(order, from, landed) : null);
        });
      };

      const up = (): void => finish(true);
      const cancel = (): void => finish(false);
      const key = (ev: globalThis.KeyboardEvent): void => {
        if (ev.key !== "Escape" || !active) return;
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      };
      cleanupRef.current?.();
      cleanupRef.current = () => {
        detach();
        if (active && !settling) reset(null);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      window.addEventListener("blur", cancel);
    },
    [contentRef, scrollRef],
  );

  const rowProps = (id: ProviderInstanceId) => ({
    // 按钮的按下事件不往外冒泡，只能在捕获阶段接。
    onPointerDownCapture: (event: PointerEvent<HTMLElement>) => startPointer(id, event),
  });

  const consumeDragPress = (): boolean => {
    if (!suppressPressRef.current) return false;
    suppressPressRef.current = false;
    return true;
  };

  return { dragging, rowProps, consumeDragPress };
}
