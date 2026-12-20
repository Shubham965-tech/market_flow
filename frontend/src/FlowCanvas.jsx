import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { FLOW_END_X, FLOW_HEIGHT, FLOW_ORIGIN_X, FLOW_ORIGIN_Y, FLOW_SIGNAL_PHASES, FLOW_WEAVE_END, FLOW_WIDTH, flowSignalPhases, flowSway } from './flow-layout.js';

const palette = {
  up: ['238,39,148', '255,107,190', '255,212,239'],
  down: ['151,87,255', '195,142,255', '234,219,255'],
  pending: ['123,124,134', '199,195,211', '226,223,236'],
};
const color = (rgb, alpha = 1) => `rgba(${rgb},${alpha})`;
const signalWidth = 76;
const frameInterval = 1000 / 24;

function trace(ctx, curve, seconds, width, height) {
  const scaleX = width / FLOW_WIDTH;
  const scaleY = height / FLOW_HEIGHT;
  const step = (FLOW_WEAVE_END - FLOW_ORIGIN_X) * scaleX / curve.segments.length;
  const sway = flowSway(curve, seconds);
  ctx.moveTo(FLOW_ORIGIN_X * scaleX, FLOW_ORIGIN_Y * scaleY);
  for (let index = 0; index < curve.segments.length; index++) {
    const { b, c, d } = curve.segments[index];
    const shifted = curve.sway.segments[index];
    const x = FLOW_ORIGIN_X * scaleX + step * index;
    ctx.bezierCurveTo(
      x + step / 3, (c + (shifted.c - c) * sway) * scaleY,
      x + step * 2 / 3, (d + (shifted.d - d) * sway) * scaleY,
      x + step, (b + (shifted.b - b) * sway) * scaleY,
    );
  }
  ctx.lineTo(FLOW_END_X * scaleX, curve.y * scaleY);
}

function drawGlow(glow, batches, seconds) {
  const { width, height } = glow.canvas;
  glow.clearRect(0, 0, width, height);
  for (const side of ['up', 'down']) {
    glow.beginPath();
    for (const batch of batches) {
      if (!batch.leader || batch.side !== side) continue;
      for (const curve of batch.curves) trace(glow, curve, seconds, width, height);
    }
    glow.strokeStyle = color(palette[side][0], .34);
    glow.lineWidth = 1.65;
    glow.stroke();
  }
}

function draw(ctx, { batches, sectorCurves, highlighted }, seconds, width, height) {
  ctx.clearRect(0, 0, width, height);
  ctx.globalAlpha = sectorCurves.length || highlighted ? .35 : 1;
  for (const { side, leader, phase, curves } of batches) {
    const [base, bright, core] = palette[side];
    const opacity = leader ? .83 : .33;
    ctx.setLineDash(side === 'pending' ? [2, 3] : phase === 1 && !leader ? [1.5, 3.5] : []);
    ctx.beginPath();
    for (const curve of curves) trace(ctx, curve, seconds, width, height);
    ctx.lineWidth = leader ? 1.05 : phase != null ? .92 : .66;
    if (phase == null) {
      ctx.strokeStyle = color(leader ? bright : base, leader ? opacity : .37);
    } else {
      const duration = 10 + (phase % 3) * .6;
      const progress = (seconds / duration + phase / FLOW_SIGNAL_PHASES) % 1;
      const start = ((FLOW_WIDTH + signalWidth) * progress - signalWidth) * width / FLOW_WIDTH;
      const gradient = ctx.createLinearGradient(start, 0, start + signalWidth * width / FLOW_WIDTH, 0);
      const resting = leader ? bright : base;
      gradient.addColorStop(0, color(resting, opacity));
      gradient.addColorStop(.3, color(resting, opacity + .09));
      gradient.addColorStop(.66, color(leader ? core : bright, .96));
      gradient.addColorStop(.83, color(bright, .81));
      gradient.addColorStop(1, color(resting, opacity));
      ctx.strokeStyle = gradient;
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.2;
  for (const curve of sectorCurves) {
    ctx.strokeStyle = color(palette[curve.side][1], .82);
    ctx.setLineDash(curve.side === 'pending' ? [2, 3] : []);
    ctx.beginPath();
    trace(ctx, curve, seconds, width, height);
    ctx.stroke();
  }
  if (highlighted) {
    const [base, , core] = palette[highlighted.side];
    ctx.setLineDash([]);
    ctx.beginPath();
    trace(ctx, highlighted, seconds, width, height);
    ctx.strokeStyle = color(base, .4);
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = color(core);
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.beginPath();
    const y = highlighted.y * height / FLOW_HEIGHT;
    ctx.moveTo((FLOW_END_X - 4) * width / FLOW_WIDTH, y);
    ctx.lineTo(FLOW_END_X * width / FLOW_WIDTH, y);
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.lineCap = 'butt';
  }
}

export const FlowCanvas = React.memo(function FlowCanvas({ curves, sectorCurves, highlighted, still, rendered }) {
  const canvas = useRef(null);
  const glowCanvas = useRef(null);
  const current = useRef(null);
  const requestDraw = useRef(null);
  const batches = useMemo(() => {
    const phases = still ? new Map() : flowSignalPhases(curves);
    const groups = new Map();
    for (const curve of curves) {
      const { row, side, rank } = curve;
      const leader = rank != null && rank <= 18;
      const phase = phases.get(row.id);
      const key = `${side}:${leader}:${phase}`;
      if (!groups.has(key)) groups.set(key, { side, leader, phase, curves: [] });
      groups.get(key).curves.push(curve);
    }
    return [...groups.values()];
  }, [curves, still]);

  useLayoutEffect(() => {
    current.current = { batches, curves, highlighted, sectorCurves };
    requestDraw.current?.();
  }, [batches, curves, highlighted, sectorCurves]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const glow = glowCanvas.current.getContext('2d');
    const start = performance.now();
    let frame = 0, lastDraw = -Infinity, lastGlow = -Infinity;
    let dirty = true, visible = true;
    let width = 0, height = 0;
    const schedule = () => {
      if (!frame && visible && width && height) frame = requestAnimationFrame(paint);
    };
    const paint = now => {
      frame = 0;
      // Quote cards can repaint independently of the decorative animation.
      if (still ? dirty : now - lastDraw >= frameInterval) {
        const seconds = still ? null : (now - start) / 1000;
        // Refresh the broad halo less often than the crisp traces.
        if (glow && (still || now - lastGlow >= 125)) {
          drawGlow(glow, current.current.batches, seconds);
          lastGlow = now;
        }
        draw(ctx, current.current, seconds, width, height);
        rendered.current = { curves: current.current.curves, seconds };
        lastDraw = now;
        dirty = false;
      }
      if (!still && current.current.batches.length) schedule();
    };
    const invalidate = () => {
      dirty = true;
      schedule();
    };
    const resize = () => {
      const bounds = element.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      if (glow) {
        glow.canvas.width = Math.max(1, Math.round(width / 4));
        glow.canvas.height = Math.max(1, Math.round(height / 4));
        lastGlow = -Infinity;
      }
      if (width && height) ctx.setTransform(element.width / width, 0, 0, element.height / height, 0, 0);
      invalidate();
    };
    requestDraw.current = invalidate;
    const dimensions = new ResizeObserver(resize);
    dimensions.observe(element);
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) invalidate();
      else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    });
    visibility.observe(element);
    resize();
    return () => {
      cancelAnimationFrame(frame);
      dimensions.disconnect();
      visibility.disconnect();
      requestDraw.current = null;
    };
  }, [still, rendered]);

  return <>
    <canvas ref={glowCanvas} className="flow-glow" aria-hidden="true" />
    <canvas ref={canvas} className="flow-canvas" aria-hidden="true" />
  </>;
});
