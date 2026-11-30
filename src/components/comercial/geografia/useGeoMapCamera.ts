import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { Bounds, Point } from './geoMapData';

export const MUNICIPAL_ZOOM = 8;
export const MAX_ZOOM = 32;
const UNLOADED_BOUNDS: Bounds = [0, 0, 1000, 640];

type Camera = { center?: Point; zoom: number };

export function midpoint(bounds: Bounds): Point {
  return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
}

export function intersects(bounds: Bounds, view: Bounds) {
  return bounds[0] <= view[2] && bounds[2] >= view[0] && bounds[1] <= view[3] && bounds[3] >= view[1];
}

function fit(bounds: Bounds, aspect: number) {
  const [left, top, right, bottom] = bounds;
  const width = Math.max(right - left, (bottom - top) * aspect) * 1.14;
  return { width, height: width / aspect };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

type Drag = {
  pointer: number;
  from: Point;
  scale: Point;
  center: Point;
  moved: boolean;
};

export function useGeoMapCamera(scope: string, bounds: Bounds | undefined, expanded: boolean) {
  const [viewportElement, setViewport] = useState<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [size, setSize] = useState<Point>([640, 400]);
  const [saved, setSaved] = useState<{ scope: string; camera: Camera }>();
  const camera: Camera = saved?.scope === scope ? saved.camera : { zoom: 1 };
  const { zoom } = camera;
  const frame = bounds ?? UNLOADED_BOUNDS;
  const center = camera.center ?? midpoint(frame);
  const fitted = fit(frame, size[0] / size[1]);
  const width = fitted.width / zoom;
  const height = fitted.height / zoom;
  const view: Bounds = [
    center[0] - width / 2, center[1] - height / 2,
    center[0] + width / 2, center[1] + height / 2,
  ];

  useEffect(() => {
    const element = viewportElement;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      if (width > 0 && height > 0) {
        setSize((previous) => previous[0] === width && previous[1] === height ? previous : [width, height]);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewportElement]);

  useEffect(() => {
    setSaved((previous) => previous?.scope === scope ? previous : undefined);
    drag.current = null;
    dragged.current = false;
    setDragging(false);
  }, [scope, expanded]);

  function move(nextZoom: number, nextCenter: Point) {
    if (!bounds) return;
    const [left, top, right, bottom] = bounds;
    const limitX = fitted.width / nextZoom / 3;
    const limitY = fitted.height / nextZoom / 3;
    setSaved({
      scope,
      camera: {
        zoom: nextZoom,
        center: [
          clamp(nextCenter[0], left - limitX, right + limitX),
          clamp(nextCenter[1], top - limitY, bottom + limitY),
        ],
      },
    });
  }

  function zoomTo(nextZoom: number, anchor = center) {
    if (nextZoom <= 1) {
      setSaved(undefined);
      return;
    }
    move(clamp(nextZoom, 1, MAX_ZOOM), anchor);
  }

  function pan(dx: number, dy: number) {
    move(zoom, [center[0] + width * dx, center[1] + height * dy]);
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current || !bounds) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    dragged.current = false;
    drag.current = {
      pointer: event.pointerId,
      from: [event.clientX, event.clientY],
      scale: [width / rect.width, height / rect.height],
      center,
      moved: false,
    };
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    const dx = event.clientX - start.from[0];
    const dy = event.clientY - start.from[1];
    if (!start.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      start.moved = true;
      dragged.current = true;
      setDragging(true);
    }
    move(zoom, [start.center[0] - dx * start.scale[0], start.center[1] - dy * start.scale[1]]);
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function pointerLeave(event: PointerEvent<HTMLDivElement>) {
    if (drag.current && !drag.current.moved) pointerEnd(event);
  }

  function suppressDragClick(event: MouseEvent<HTMLDivElement>) {
    if (!dragged.current || event.detail === 0) return;
    dragged.current = false;
    event.stopPropagation();
    event.preventDefault();
  }

  function eventAnchor(clientX: number, clientY: number): Point {
    const rect = viewportElement?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return center;
    return [
      view[0] + (clientX - rect.left) * width / rect.width,
      view[1] + (clientY - rect.top) * height / rect.height,
    ];
  }

  return {
    viewportElement, setViewport, dragging, zoom, view, width, height, unitsPerPixel: width / size[0],
    viewBox: `${view[0]} ${view[1]} ${width} ${height}`,
    zoomTo, pan, eventAnchor, pointerDown, pointerMove, pointerEnd, pointerLeave, suppressDragClick,
    reset: () => setSaved(undefined),
  };
}
