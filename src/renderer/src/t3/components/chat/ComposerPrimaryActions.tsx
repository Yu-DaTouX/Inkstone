import { memo, useEffect, useId, useState, type PointerEventHandler } from "react";
import { CornerUpRight, ListPlus } from "../../../ui/icons";
import { useT } from "../../../i18n";
import { cx } from "../../../ui/cx";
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
  canResume?: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  onSubmitMessage?: (mode: "steer" | "followUp") => void;
  onInterrupt: () => void;
  onResume?: () => void;
}

type PrimaryKind = "send" | "resume" | "steer" | "queue" | "stop" | "busy";

const preventPointerFocus: PointerEventHandler<HTMLElement> = (event) => {
  event.preventDefault();
};

/** 所有图标叠在一起只切换显隐，切换才有过渡；继续和发送共用一个箭头，靠转向区分 */
function PrimaryGlyph({ kind }: { kind: PrimaryKind }) {
  const layer = (shown: boolean): string => cx("t3-glyph__layer", !shown && "t3-glyph__layer--hidden");
  return (
    <span className="t3-glyph" aria-hidden="true">
      <svg className={cx(layer(kind === "send" || kind === "resume"), "t3-glyph__arrow")} data-turn={kind === "resume" ? "" : undefined} viewBox="0 0 14 14" fill="none">
        <path
          d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <CornerUpRight className={layer(kind === "steer")} />
      <ListPlus className={layer(kind === "queue")} />
      <svg className={cx(layer(kind === "stop"), "t3-glyph__stop")} viewBox="0 0 12 12" fill="currentColor">
        <rect x="2" y="2" width="8" height="8" rx="1.5" />
      </svg>
      {kind === "busy" ? <span className="t3-glyph__layer t3-glyph__busy"><Spinner size="sm" /></span> : null}
    </span>
  );
}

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
  canResume = false,
  preserveComposerFocusOnPointerDown = false,
  onSubmitMessage,
  onInterrupt,
  onResume,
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
  const merging = useMerging(canInterrupt && hasSendableContent);
  const mergeInto = !merging ? undefined : canInterrupt ? "stop" : "send";

  const liftedStopButton = (
    <button type="button" className="t3-stop t3-stop--lifted" data-testid="composer-stop" {...pointerFocusProps} disabled={mergeInto === "send"} onClick={onInterrupt} aria-label={t("composer.t3.stopAria")}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <rect x="2" y="2" width="8" height="8" rx="1.5" />
        </svg>
    </button>
  );

  const stacked = (canInterrupt && hasSendableContent) || merging;
  const kind: PrimaryKind =
    canInterrupt && !stacked
      ? "stop"
      : isSendBusy
        ? "busy"
        : isRunning
          ? isQueuing ? "queue" : "steer"
          : canResume && !stacked ? "resume" : "send";

  const submitLabel = kind === "stop"
    ? t("composer.t3.stopAria")
    : kind === "resume"
    ? t("composer.t3.resume")
    : isQueuing
    ? t("composer.t3.queue")
    : isRunning
      ? t("composer.t3.steer")
      : t("composer.t3.submit");
  const submitStatus = kind === "stop" ? null : sendDisabledReason ?? (isSendBusy ? t("composer.sending") : null);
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
      className={kind === "stop" ? "t3-stop" : "t3-send"}
      data-testid={kind === "stop" ? "composer-stop" : kind === "resume" ? "composer-resume" : undefined}
      {...pointerFocusProps}
      onClick={() => {
        if (kind === "stop") onInterrupt();
        else if (kind === "resume") onResume?.();
        else onSubmitMessage?.(isQueuing ? "followUp" : "steer");
      }}
      disabled={kind !== "stop" && kind !== "resume" && (isSendBusy || sendDisabledReason !== null || !hasSendableContent)}
      aria-label={submitStatus ?? submitLabel}
    >
      <PrimaryGlyph kind={kind} />
    </button>
  );

  const sendSlot = (
    <TooltipTrigger key="submit" isDisabled={kind === "stop"}>
      <Focusable excludeFromTabOrder><span className="t3-send-slot">{sendButton}</span></Focusable>
      <Tooltip><TooltipHint label={submitTooltip} /></Tooltip>
    </TooltipTrigger>
  );
  // 运行中输入框有字：插话键占原位，停止键上移到它正上方，两个都能点
  if (stacked) {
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
        {liftedStopButton}
        {sendSlot}
      </span>
    );
  }
  return sendSlot;
});
