"use client";

import React, { useEffect, useRef, useState } from "react";

/**
 * Small dependency-free SVG charts. Conventions: one y-axis, recessive grid, 4px rounded bar ends on the baseline,
 * 2px lines, a hover tooltip on every chart, and text in text colours (series colours only mark identity).
 */

/** Fixed colour slot per network, so a network keeps its colour on every chart and filter. */
const PLATFORM_SLOTS = ["linkedin", "x", "instagram", "facebook", "tiktok", "pinterest", "youtube", "threads"];
export function seriesColor(key: string | number) {
  const index = typeof key === "number" ? key : PLATFORM_SLOTS.indexOf(key);
  return `var(--series-${(index < 0 ? 0 : index % 8) + 1})`;
}

/** Brand names are not translated. */
const PLATFORM_NAMES: Record<string, string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", pinterest: "Pinterest", youtube: "YouTube", threads: "Threads" };
export const platformLabel = (platform: string) => PLATFORM_NAMES[platform] ?? platform;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Rounded-up axis maximum and 4 evenly spaced ticks. */
function ticks(max: number) {
  if (max <= 0) return { top: 1, values: [0, 1] };
  const raw = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * magnitude).find(candidate => candidate >= raw) ?? raw;
  const top = step * Math.ceil(max / step);
  return { top, values: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

/** A bar whose top corners are rounded and bottom sits square on the baseline. */
function barPath(x: number, y: number, width: number, height: number, radius = 4) {
  const r = Math.min(radius, width / 2, height);
  if (height <= 0) return "";
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

type Tip = { x: number; y: number; title: string; lines: { label: string; value: string; color?: string }[] } | null;
function Tooltip({ tip, width }: { tip: Tip; width: number }) {
  if (!tip) return null;
  const left = Math.min(Math.max(tip.x, 70), Math.max(70, width - 70));
  return <div role="status" className="pointer-events-none absolute z-10 min-w-36 -translate-x-1/2 -translate-y-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs shadow-lg"
    style={{ left, top: Math.max(tip.y - 8, 0) }}>
    <p className="font-bold">{tip.title}</p>
    {tip.lines.map(line => <p key={line.label} className="mt-0.5 flex items-center justify-between gap-3 text-[var(--text-secondary)]">
      <span className="flex items-center gap-1.5">{line.color && <span className="h-2 w-2 rounded-full" style={{ background: line.color }} />}{line.label}</span>
      <span className="font-semibold tabular-nums text-[var(--text-primary)]">{line.value}</span>
    </p>)}
  </div>;
}

/** Nice ticks spanning [low, high], for lines whose baseline does not have to be zero. */
function rangeTicks(low: number, high: number) {
  if (high <= low) return { bottom: Math.max(0, low - 1), top: high + 1, values: [Math.max(0, low - 1), high + 1] };
  const raw = (high - low) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * magnitude).find(candidate => candidate >= raw) ?? raw;
  const bottom = Math.floor(low / step) * step, top = Math.ceil(high / step) * step;
  return { bottom, top, values: Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step) };
}

const PAD = { top: 12, right: 12, bottom: 28, left: 44 };

/** Vertical bars, one series. `label` is the category under each bar. */
export function BarChart({ data, format, valueLabel, height = 220, ariaLabel }: {
  data: { label: string; value: number; detail?: string }[]; format: (value: number) => string; valueLabel: string; height?: number; ariaLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip>(null);
  const plotW = Math.max(width - PAD.left - PAD.right, 0);
  const plotH = height - PAD.top - PAD.bottom;
  const scale = ticks(Math.max(...data.map(d => d.value), 0));
  const slot = data.length ? plotW / data.length : 0;
  const barW = Math.max(Math.min(slot - 2, 36), 2);
  const every = Math.max(1, Math.ceil(data.length / Math.max(1, Math.floor(plotW / 56))));
  return <div ref={ref} className="relative" onPointerLeave={() => setTip(null)}>
    {width > 0 && <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block overflow-visible">
      {scale.values.map(value => {
        const y = PAD.top + plotH - (value / scale.top) * plotH;
        return <g key={value}>
          <line x1={PAD.left} x2={PAD.left + plotW} y1={y} y2={y} stroke="var(--chart-grid)" />
          <text x={PAD.left - 8} y={y} dy="0.32em" textAnchor="end" className="fill-[var(--text-muted)] text-[10px] tabular-nums">{format(value)}</text>
        </g>;
      })}
      {data.map((d, i) => {
        const h = (d.value / scale.top) * plotH;
        const x = PAD.left + i * slot + (slot - barW) / 2;
        return <g key={d.label + i}>
          <path d={barPath(x, PAD.top + plotH - h, barW, h)} fill={seriesColor(0)} opacity={tip && tip.title !== d.label ? 0.55 : 1} />
          {i % every === 0 && <text x={x + barW / 2} y={height - 8} textAnchor="middle" className="fill-[var(--text-muted)] text-[10px]">{d.label}</text>}
          {/* Hit target: the whole column, bigger than the bar. */}
          <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={plotH} fill="transparent"
            onPointerEnter={() => setTip({ x: x + barW / 2, y: PAD.top + plotH - h, title: d.label, lines: [{ label: valueLabel, value: format(d.value) }, ...(d.detail ? [{ label: "", value: d.detail }] : [])] })} />
        </g>;
      })}
    </svg>}
    <Tooltip tip={tip} width={width} />
  </div>;
}

/** Horizontal bars with the category and value written next to each bar; colour marks the network. */
export function HBarChart({ data, format, ariaLabel }: {
  data: { key: string; label: string; value: number; color: string; detail?: string }[]; format: (value: number) => string; ariaLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip>(null);
  const labelW = Math.min(120, width * 0.3);
  const valueW = 72;
  const plotW = Math.max(width - labelW - valueW, 0);
  const max = Math.max(...data.map(d => d.value), 0) || 1;
  const row = 30;
  return <div ref={ref} className="relative" onPointerLeave={() => setTip(null)}>
    {width > 0 && <svg width={width} height={data.length * row} role="img" aria-label={ariaLabel} className="block overflow-visible">
      {data.map((d, i) => {
        const w = (d.value / max) * plotW;
        const y = i * row + 7;
        return <g key={d.key}>
          <text x={0} y={y + 8} dy="0.32em" className="fill-[var(--text-secondary)] text-xs">{d.label}</text>
          {/* Horizontal bar: rounded at the value end, square on the baseline. */}
          {w > 0 && <path d={`M${labelW},${y}H${labelW + Math.max(w - 4, 0)}Q${labelW + w},${y} ${labelW + w},${y + 4}V${y + 12}Q${labelW + w},${y + 16} ${labelW + Math.max(w - 4, 0)},${y + 16}H${labelW}Z`} fill={d.color} />}
          <text x={labelW + w + 6} y={y + 8} dy="0.32em" className="fill-[var(--text-primary)] text-xs font-semibold tabular-nums">{format(d.value)}</text>
          <rect x={0} y={i * row} width={width} height={row} fill="transparent"
            onPointerEnter={() => setTip({ x: labelW + w / 2, y: y, title: d.label, lines: [{ label: d.detail ?? "", value: format(d.value), color: d.color }] })} />
        </g>;
      })}
    </svg>}
    <Tooltip tip={tip} width={width} />
  </div>;
}

/** Lines over a shared x-axis (indexes into `labels`); a crosshair shows every series at the hovered point. */
export function LineChart({ labels, series, format, height = 240, ariaLabel }: {
  labels: string[]; series: { key: string; name: string; color: string; values: (number | null)[] }[]; format: (value: number) => string; height?: number; ariaLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const plotW = Math.max(width - PAD.left - PAD.right - 8, 0);
  const plotH = height - PAD.top - PAD.bottom;
  const all = series.flatMap(s => s.values.filter((v): v is number => v !== null));
  // Lines show change, so the axis fits the data; it only starts at zero when the data is near it.
  const low = all.length ? Math.min(...all) : 0, high = all.length ? Math.max(...all) : 1;
  const scale = rangeTicks(low > 0 && low < (high - low) ? 0 : low, high);
  const xAt = (i: number) => PAD.left + (labels.length > 1 ? (i / (labels.length - 1)) * plotW : plotW / 2);
  const yAt = (v: number) => PAD.top + plotH - ((v - scale.bottom) / (scale.top - scale.bottom)) * plotH;
  const every = Math.max(1, Math.ceil(labels.length / Math.max(1, Math.floor(plotW / 64))));
  const tip: Tip = hover === null ? null : {
    x: xAt(hover), y: PAD.top + 4, title: labels[hover],
    lines: series.filter(s => s.values[hover] !== null).map(s => ({ label: s.name, value: format(s.values[hover]!), color: s.color })),
  };
  return <div ref={ref} className="relative" onPointerLeave={() => setHover(null)}>
    {width > 0 && <svg width={width} height={height} role="img" aria-label={ariaLabel} className="block overflow-visible"
      onPointerMove={event => {
        const box = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
        const ratio = labels.length > 1 ? (event.clientX - box.left - PAD.left) / plotW : 0;
        setHover(Math.min(labels.length - 1, Math.max(0, Math.round(ratio * (labels.length - 1)))));
      }}>
      {scale.values.map(v => <g key={v}>
        <line x1={PAD.left} x2={PAD.left + plotW} y1={yAt(v)} y2={yAt(v)} stroke="var(--chart-grid)" />
        <text x={PAD.left - 8} y={yAt(v)} dy="0.32em" textAnchor="end" className="fill-[var(--text-muted)] text-[10px] tabular-nums">{format(v)}</text>
      </g>)}
      {labels.map((label, i) => i % every === 0 && <text key={label + i} x={xAt(i)} y={height - 8} textAnchor="middle" className="fill-[var(--text-muted)] text-[10px]">{label}</text>)}
      {hover !== null && <line x1={xAt(hover)} x2={xAt(hover)} y1={PAD.top} y2={PAD.top + plotH} stroke="var(--text-muted)" strokeDasharray="3 3" />}
      {series.map(s => {
        // Gaps (null) break the line instead of drawing to zero.
        let d = "";
        s.values.forEach((v, i) => { if (v !== null) d += `${d && s.values[i - 1] !== null ? "L" : "M"}${xAt(i)},${yAt(v)}`; });
        const points = s.values.map((v, i) => v === null ? null : { x: xAt(i), y: yAt(v) }).filter(Boolean) as { x: number; y: number }[];
        return <g key={s.key}>
          <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {(points.length <= 12 ? points : hover !== null && s.values[hover] !== null ? [{ x: xAt(hover), y: yAt(s.values[hover]!) }] : []).map(p =>
            <circle key={`${p.x}-${p.y}`} cx={p.x} cy={p.y} r={4} fill={s.color} stroke="var(--bg-surface)" strokeWidth={2} />)}
        </g>;
      })}
    </svg>}
    <Tooltip tip={tip} width={width} />
  </div>;
}

/** Legend for two or more series; names are written out, so identity never relies on colour alone. */
export function ChartLegend({ items }: { items: { key: string; name: string; color: string }[] }) {
  if (items.length < 2) return null;
  return <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
    {items.map(item => <li key={item.key} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: item.color }} aria-hidden="true" />{item.name}</li>)}
  </ul>;
}

/** The same numbers as a table, for screen readers, print and colour-vision needs. */
export function ChartTable({ summary, columns, rows }: { summary: string; columns: string[]; rows: (string | number)[][] }) {
  return <details className="mt-3 text-xs">
    <summary className="cursor-pointer font-semibold text-[var(--text-secondary)]">{summary}</summary>
    <div className="mt-2 overflow-x-auto"><table className="w-full text-left">
      <thead className="text-[10px] uppercase text-[var(--text-muted)]"><tr>{columns.map(column => <th key={column} className="py-1.5 pr-4">{column}</th>)}</tr></thead>
      <tbody className="divide-y divide-[var(--border-subtle)]">{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j} className="py-1.5 pr-4 tabular-nums">{cell}</td>)}</tr>)}</tbody>
    </table></div>
  </details>;
}
