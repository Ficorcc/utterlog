'use client';

/**
 * 全站共用的弹窗焦点管理。
 *
 * 背景：站里有一批 `role="dialog"` 的弹窗，它们各自处理 Escape / 关闭，
 * 但都没有做焦点管理 —— 打开后焦点还留在触发按钮上，Tab 会跑到弹窗背后
 * 的页面元素上去；关掉之后焦点掉回 <body>，键盘用户等于失明了。
 *
 * 这里提供两个入口：
 *   - `useFocusTrap`：挂到已有的 DOM 节点上（改动最小，不动现有结构与样式）；
 *   - `Modal`：一个带好 role / aria 的通用弹窗外壳，供新弹窗直接用。
 *
 * 约定：
 *   - 所有 DOM 访问都放在 useEffect / 事件回调里，渲染期只算 JSX，
 *     SSR 阶段不碰 document（TanStack Start 是 SSR 的）。
 *   - 组件卸载时清掉全部监听；焦点还原只在焦点还在弹窗里时发生，
 *     避免把用户刚点到的别处抢回来。
 */

import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';

/** 弹窗内可聚焦元素的候选选择器。 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'button:not([disabled])',
  'iframe',
  'object',
  'embed',
  'summary',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** 元素当前是否真的能被键盘聚焦（可见、未禁用、未对读屏隐藏）。 */
function isFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled')) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[hidden]')) return false;
  return el.getClientRects().length > 0;
}

/** 弹窗内当前可聚焦的元素（按 DOM 顺序）。 */
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

/**
 * 当前打开的弹窗栈（后打开的在最后）。
 *
 * 同一时刻可能有多个弹窗开着（比如说说页的发布弹窗 + 评论弹窗）。
 * Tab 只该由最上面那个弹窗处理，否则两个弹窗会互相抢焦点。
 */
const activeTrapStack: HTMLElement[] = [];

export type FocusTrapOptions = {
  /** 弹窗是否处于打开状态。关闭时解除陷阱并把焦点还回去。 */
  active: boolean;
  /** 弹窗容器节点。 */
  containerRef: RefObject<HTMLElement | null>;
  /** 打开后优先聚焦的元素；不给就聚焦弹窗内第一个可聚焦元素。 */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * 打开后是否主动把焦点移进弹窗（默认是）。
   * 输入框在弹窗外的浮层（搜索框之类）要关掉，否则用户没法继续打字。
   */
  autoFocus?: boolean;
  /** 关闭后是否把焦点还给打开前的元素（默认还）。 */
  restoreFocus?: boolean;
  /**
   * 焦点在弹窗外时，按 Tab 要不要把它拉回弹窗（默认拉）。
   * 同上，浮层形态可以关掉，只保留弹窗内循环。
   */
  pullFocus?: boolean;
};

/**
 * 把焦点锁在弹窗里。
 *
 * 打开时记录 `document.activeElement` → 把焦点移进弹窗 → Tab / Shift+Tab
 * 在弹窗内的可聚焦元素之间循环 → 关闭（或卸载）时把焦点还给记录的元素。
 */
export function useFocusTrap({
  active,
  containerRef,
  initialFocusRef,
  autoFocus = true,
  restoreFocus = true,
  pullFocus = true,
}: FocusTrapOptions) {
  // 打开前聚焦的那个元素：关掉时还回去。
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const previous = document.activeElement;
    previousFocusRef.current = previous instanceof HTMLElement ? previous : null;
    activeTrapStack.push(container);

    if (autoFocus) {
      // 把焦点移进弹窗：优先指定元素，其次第一个可聚焦元素，都没有就落在容器上。
      const preferred = initialFocusRef?.current;
      if (preferred && typeof preferred.focus === 'function' && document.contains(preferred)) {
        preferred.focus({ preventScroll: true });
      } else {
        const first = getFocusableElements(container)[0];
        (first ?? container).focus({ preventScroll: true });
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      // 同一时刻只由最上面的弹窗处理 Tab
      if (activeTrapStack[activeTrapStack.length - 1] !== container) return;
      const items = getFocusableElements(container);
      const current = document.activeElement as HTMLElement | null;
      if (items.length === 0) {
        // 弹窗里一个可聚焦元素都没有：焦点已经在弹窗里就留在容器上，
        // 别让它跑到背后的页面去；焦点本来就不在弹窗里就按正常走。
        if (current && container.contains(current)) {
          event.preventDefault();
          container.focus({ preventScroll: true });
        }
        return;
      }
      const index = current ? items.indexOf(current) : -1;
      if (index === -1) {
        // 焦点在弹窗外（点背景、程序移走焦点等）：拉回第一个 / 最后一个。
        if (!pullFocus) return;
        event.preventDefault();
        (event.shiftKey ? items[items.length - 1] : items[0]).focus();
        return;
      }
      if (event.shiftKey && index === 0) {
        event.preventDefault();
        items[items.length - 1].focus();
      } else if (!event.shiftKey && index === items.length - 1) {
        event.preventDefault();
        items[0].focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const stackIndex = activeTrapStack.lastIndexOf(container);
      if (stackIndex !== -1) activeTrapStack.splice(stackIndex, 1);
      if (!restoreFocus) return;
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (!target) return;
      // 焦点已经落到别处（用户自己点了别的东西）就别抢回来。
      // 弹窗自己被卸载时，焦点会掉回 body —— 那正是要还原的场景。
      const current = document.activeElement;
      const focusIsGone = !current
        || current === document.body
        || !document.contains(current);
      const stillInside = current instanceof HTMLElement && container.contains(current);
      if (!focusIsGone && !stillInside) return;
      // 触发元素可能已经跟着弹窗一起卸载了，这时跳过即可，不能抛错。
      if (!document.contains(target)) return;
      try {
        target.focus({ preventScroll: true });
      } catch {
        /* 元素已经不可聚焦，忽略 */
      }
    };
  }, [active, containerRef, initialFocusRef, autoFocus, restoreFocus, pullFocus]);
}

export type ModalProps = {
  /** 是否打开。关闭时整个子树不渲染。 */
  open: boolean;
  /** 弹窗标题，同时作为可访问名。 */
  title?: ReactNode;
  /** 无标题时用的可访问名。 */
  ariaLabel?: string;
  /** 自定义标题 id（默认自动生成）。 */
  titleId?: string;
  /** 按 Escape 时回调。 */
  onClose?: () => void;
  /** 打开后优先聚焦的元素。 */
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  style?: React.CSSProperties;
  children?: ReactNode;
};

/**
 * 通用弹窗外壳：自带 role="dialog" / aria-modal / aria-labelledby 与焦点陷阱。
 *
 * 现有弹窗大多有自己的结构与样式，改造它们用 `useFocusTrap` 更省事；
 * 新弹窗可以直接用这个组件。
 */
export function Modal({
  open,
  title,
  ariaLabel,
  titleId,
  onClose,
  initialFocusRef,
  className,
  style,
  children,
}: ModalProps) {
  const generatedId = useId();
  const headingId = titleId ?? generatedId;
  const containerRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap({ active: open, containerRef, initialFocusRef });

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? headingId : undefined}
      aria-label={title ? undefined : ariaLabel}
      tabIndex={-1}
      className={className}
      style={style}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose?.();
      }}
    >
      {title ? <h2 id={headingId}>{title}</h2> : null}
      {children}
    </div>
  );
}

export default Modal;
