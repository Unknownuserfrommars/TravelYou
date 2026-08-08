"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * 字段说明气泡：一个带圈的「i」，悬停或聚焦时展开。
 *
 * 用按钮而不是纯 CSS :hover，这样键盘和触屏也能打开
 * （触屏没有 hover，纯 CSS 方案在手机上等于不存在）。
 */
export function InfoHint({ text, label }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);

  // 点击别处或按 Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={wrapRef} className="relative inline-flex items-center align-middle">
      <button
        type="button"
        aria-label={label ? `${label}说明` : "字段说明"}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        className="info-dot"
        onClick={() => setOpen((v) => !v)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        i
      </button>
      {open && (
        <span id={id} role="tooltip" className="info-bubble">
          {text}
        </span>
      )}
    </span>
  );
}

/** label + 说明气泡的常用组合。 */
export function FieldLabel({
  children, hint,
}: { children: React.ReactNode; hint?: string }) {
  return (
    <label className="label flex items-center gap-1">
      <span>{children}</span>
      {hint && <InfoHint text={hint} label={typeof children === "string" ? children : undefined} />}
    </label>
  );
}
