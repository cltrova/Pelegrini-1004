export function getMetricFlexGrow(value: string): number {
  return Math.min(1.8, Math.max(1, value.length / 10))
}

export function getMetricFontSize(available: number, measured: number, preferred: number): number {
  if (available <= 0 || measured <= 0) return preferred;
  return Math.min(preferred, Math.floor(preferred * available / measured * 99) / 100);
}
