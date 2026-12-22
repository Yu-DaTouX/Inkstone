import { memo, useEffect, useId, useState, type PointerEventHandler } from "react";
import { CornerUpRight, ListPlus } from "../../../ui/icons";
import { MorphIcon } from "../MorphIcon";
import { useT } from "../../../i18n";
import { motionMs, useReducedMotion } from "../../../ui/motion-hooks";
import { useShortcutModifierState } from "../../adapters/shortcut-modifier";
import { resolveComposerDispatchMode } from "../../adapters/composer-dispatch";
import { Focusable, Spinner, TooltipTrigger, Tooltip, TooltipHint } from "../../../ui";
import "./ComposerPrimaryActions.css";

interface ComposerPrimaryActionsProps {
  isRunning: boolean;
  canInterrupt: boolean;
  followUpBehavior?: "queue" | "steer";
  canSteer?: boolean;
  isSendBusy: boolean;
  sendDisabledReason: string | null;
  hasSendableContent: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  onSubmitMessage?: (mode: "steer" | "followUp") => void;
  onInterrupt: () => void;
}

const preventPointerFocus: PointerEventHandler<HTMLElement> = (event) => {
  event.preventDefault();
};

/** 停止键刚从插话键上方撤下时，留一段时间把分裂过程倒放完。 */
function useMerging(split: boolean): boolean {
  const reduced = useReducedMotion();
  const [wasSplit, setWasSplit] = useState(split);
  const [merging, setMerging] = useState(false);
  if (split !== wasSplit) {
    setWasSplit(split);
    setMerging(!split && !reduced);
  }
  useEffect(() => {
    if (!merging) return undefined;
    const id = window.setTimeout(() => setMerging(false), motionMs("slow") * 1.2);
    return () => window.clearTimeout(id);
  }, [merging]);
  return merging && !split;
}

export const ComposerPrimaryActions = memo(function ComposerPrimaryActions({
  isRunning,
  canInterrupt,
  followUpBehavior = "steer",
  canSteer = true,
  isSendBusy,
  sendDisabledReason,
  hasSendableContent,
  preserveComposerFocusOnPointerDown = false,
  onSubmitMessage,
  onInterrupt,
}: ComposerPrimaryActionsProps) {
  const t = useT();
  const splitFilterId = `t3-split-goo-${useId().replace(/[^\w-]/g, "")}`;
  const pointerFocusProps = preserveComposerFocusOnPointerDown
    ? { onPointerDown: preventPointerFocus }
    : undefined;
  const shortcutModifiers = useShortcutModifierState();
  const isQueuing =
    resolveComposerDispatchMode({
      running: isRunning,
      activeTurnDefault: followUpBehavior,
      canSteer,
      alternateModifier: shortcutModifiers.altKey,
    }) === "queue";
  const canOperate = true;
  const merging = useMerging(canInterrupt && hasSendableContent);
  const mergeInto = !merging ? undefined : canInterrupt ? "stop" : "send";

  const renderStopGenerationButton = (lifted = false) => (
    <button key="interrupt" type="button" className={lifted ? "t3-stop t3-stop--lifted" : "t3-stop"} data-testid="composer-stop" {...pointerFocusProps} disabled={!canOperate || mergeInto === "send"} onClick={() => {
              if (canOperate) onInterrupt();
            }} aria-label={t("composer.t3.stopAria")}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <rect x="2" y="2" width="8" height="8" rx="1.5" />
        </svg>
    </button>
  );

  if (canInterrupt && !hasSendableContent && !merging) return renderStopGenerationButton();

  const submitLabel = isQueuing
    ? t("composer.t3.queue")
    : isRunning
      ? t("composer.t3.steer")
      : t("composer.t3.submit");
  const submitStatus = sendDisabledReason ?? (isSendBusy ? t("composer.sending") : null);
  const submitTooltip =
    submitStatus ??
    (isRunning && canSteer
      ? t(
          followUpBehavior === "queue"
            ? "composer.t3.queueClickHint"
            : "composer.t3.steerClickHint",
          { mod: "Alt" },
        )
      : submitLabel);

  const sendButton = (
    <button
      type="button"
      className="t3-send"
      {...pointerFocusProps}
      onClick={() => onSubmitMessage?.(isQueuing ? "followUp" : "steer")}
      disabled={isSendBusy || sendDisabledReason !== null || !hasSendableContent}
      aria-label={submitStatus ?? submitLabel}
    >
      {isSendBusy ? (
        <Spinner size="sm" aria-hidden="true" />
      ) : isRunning ? (
        <MorphIcon from={CornerUpRight} to={ListPlus} active={isQueuing} className="t3-icon--md" />
      ) : (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path
            d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );

  const sendSlot = (
    <TooltipTrigger key="submit">
      <Focusable excludeFromTabOrder><span className="t3-send-slot">{sendButton}</span></Focusable>
      <Tooltip><TooltipHint label={submitTooltip} /></Tooltip>
    </TooltipTrigger>
  );
  // 运行中输入框有字：插话键占原位，停止键上移到它正上方，两个都能点
  if (canInterrupt || merging) {
    return (
      <span key={mergeInto ?? "split"} className="t3-primary-stack" data-merge={mergeInto}>
        {/* 分裂过渡：两颗底色圆经模糊再收紧透明度，靠近时粘成一体、拉开时颈部变细断开，真按钮叠在上面 */}
        <svg className="t3-split__defs" width="0" height="0" aria-hidden="true">
          <filter id={splitFilterId} x="-50%" y="-50%" width="200%" height="200%" colorInterpolationFilters="sRGB">
            <feGaussianBlur stdDeviation="3" />
            <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -9" />
          </filter>
        </svg>
        <span className="t3-split" aria-hidden="true" style={{ filter: `url(#${splitFilterId})` }}>
          <span className="t3-split__cell t3-split__cell--stop" />
          <span className="t3-split__cell t3-split__cell--send" />
        </span>
        {renderStopGenerationButton(true)}
        {sendSlot}
      </span>
    );
  }
  return sendSlot;
});
