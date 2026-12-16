import { useEffect, useRef, type ReactNode } from "react";
import { getMetricFontSize } from "@/lib/comercial-metric-layout";

/** Fits the complete value, not a transformed or ellipsized currency fragment. */
export function FittedMetricValue({ children, compact = false, preferredFontSize }: { children: ReactNode; compact?: boolean; preferredFontSize?: number }) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const preferred = preferredFontSize ?? (compact ? 22 : 28);
  useEffect(() => {
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text) return;
    let active = true;
    let fittedWidth = 0;
    const fit = () => {
      if (!active || box.clientWidth === 0) return;
      fittedWidth = box.clientWidth;
      text.style.fontSize = `${preferred}px`;
      const measured = text.getBoundingClientRect().width;
      text.style.fontSize = `${getMetricFontSize(box.clientWidth, measured, preferred)}px`;
    };
    fit();
    // Fitting changes height too. Only a width change requires another fit;
    // otherwise the observer feeds its own font-size changes back into layout.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (box.clientWidth !== fittedWidth) fit();
    });
    observer?.observe(box);
    window.addEventListener("resize", fit);
    document.fonts?.ready.then(fit);
    return () => {
      active = false;
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [children, preferred]);
  return (
    <span ref={boxRef} className="metric-fit-box">
      <span ref={textRef} className="metric-fit-text" style={{ fontSize: preferred }}>{children}</span>
    </span>
  );
}
