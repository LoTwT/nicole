<!-- Icon geometry from Lucide v1.66.0, ISC. See THIRD-PARTY-NOTICES.md. -->
<script lang="ts">
type IconShape = readonly [tag: "path" | "line" | "rect" | "circle", attrs: Record<string, string | number>];

const p = (d: string): IconShape => ["path", { d }];
const l = (x1: number, x2: number, y1: number, y2: number): IconShape => ["line", { x1, x2, y1, y2 }];
const r = (x: number, y: number, width: number, height: number, rx: number, ry?: number): IconShape =>
  ["rect", ry === undefined ? { x, y, width, height, rx } : { x, y, width, height, rx, ry }];
const c = (cx: number, cy: number, cr: number, fill?: string): IconShape =>
  ["circle", fill === undefined ? { cx, cy, r: cr } : { cx, cy, r: cr, fill }];

const DOC_BASE: readonly IconShape[] = [
  p("M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"),
  p("M14 2v5a1 1 0 0 0 1 1h5"),
];
const HEADING_H: readonly IconShape[] = [p("M4 12h8"), p("M4 18V6"), p("M12 18V6")];
const FOLDER_BASE = p("M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z");
const CODE_SHAPES: readonly IconShape[] = [p("m16 18 6-6-6-6"), p("m8 6-6 6 6 6")];

const ICONS = {
  bold: [p("M6 12h9a4 4 0 010 8H7a1 1 0 01-1-1V5a1 1 0 011-1h7a4 4 0 010 8")],
  italic: [l(19, 10, 4, 4), l(14, 5, 20, 20), l(15, 9, 4, 20)],
  strikethrough: [p("M16 4H9a3 3 0 0 0-2.83 4"), p("M14 12a4 4 0 0 1 0 8H6"), l(4, 20, 12, 12)],
  code: CODE_SHAPES,
  link: [p("M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"), p("M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71")],
  pilcrow: [p("M13 4v16"), p("M17 4v16"), p("M19 4H9.5a4.5 4.5 0 0 0 0 9H13")],
  "heading-1": [...HEADING_H, p("m17 12 3-2v8")],
  "heading-2": [...HEADING_H, p("M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1")],
  "heading-3": [...HEADING_H, p("M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"), p("M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2")],
  list: [p("M3 5h.01"), p("M3 12h.01"), p("M3 19h.01"), p("M8 5h13"), p("M8 12h13"), p("M8 19h13")],
  "list-ordered": [p("M11 5h10"), p("M11 12h10"), p("M11 19h10"), p("M4 4h1v5"), p("M4 9h2"), p("M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02")],
  "list-todo": [p("M13 5h8"), p("M13 12h8"), p("M13 19h8"), p("m3 17 2 2 4-4"), r(3, 4, 6, 6, 1)],
  quote: [p("M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"), p("M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z")],
  "square-code": [p("m10 9-3 3 3 3"), p("m14 15 3-3-3-3"), r(3, 3, 18, 18, 2)],
  table: [p("M12 3v18"), r(3, 3, 18, 18, 2), p("M3 9h18"), p("M3 15h18")],
  image: [r(3, 3, 18, 18, 2, 2), c(9, 9, 2), p("m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21")],
  sidebar: [r(3, 3, 18, 18, 2), p("M9 3v18")],
  search: [p("m21 21-4.34-4.34"), c(11, 11, 8)],
  gear: [p("M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"), c(12, 12, 3)],
  "chevron-right": [p("m9 18 6-6-6-6")],
  "chevron-down": [p("m6 9 6 6 6-6")],
  close: [p("M18 6 6 18"), p("m6 6 12 12")],
  folder: [FOLDER_BASE],
  "folder-open": [p("m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2")],
  "file-text": [...DOC_BASE, p("M10 9H8"), p("M16 13H8"), p("M16 17H8")],
  file: DOC_BASE,
  "file-plus": [...DOC_BASE, p("M9 15h6"), p("M12 12v6")],
  "folder-plus": [FOLDER_BASE, p("M12 10v6"), p("M9 13h6")],
  "chevrons-down-up": [p("m7 20 5-5 5 5"), p("m7 4 5 5 5-5")],
  outline: [r(3, 3, 18, 18, 2), p("M15 3v18")],
  sun: [c(12, 12, 4), p("M12 2v2"), p("M12 20v2"), p("m4.93 4.93 1.41 1.41"), p("m17.66 17.66 1.41 1.41"), p("M2 12h2"), p("M20 12h2"), p("m6.34 17.66-1.41 1.41"), p("m19.07 4.93-1.41 1.41")],
  moon: [p("M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401")],
  more: [c(12, 12, 1), c(19, 12, 1), c(5, 12, 1)],
  live: [p("M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"), c(12, 12, 3)],
  immersive: [p("M13 21h8"), p("M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z")],
  source: CODE_SHAPES,
  palette: [p("M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"), c(13.5, 6.5, 0.5, "currentColor"), c(17.5, 10.5, 0.5, "currentColor"), c(6.5, 12.5, 0.5, "currentColor"), c(8.5, 7.5, 0.5, "currentColor")],
  "sliders-horizontal": [p("M10 5H3"), p("M12 19H3"), p("M14 3v4"), p("M16 17v4"), p("M21 12h-9"), p("M21 19h-5"), p("M21 5h-7"), p("M8 10v4"), p("M8 12H3")],
  keyboard: [p("M10 8h.01"), p("M12 12h.01"), p("M14 8h.01"), p("M16 12h.01"), p("M18 8h.01"), p("M6 8h.01"), p("M7 16h10"), p("M8 12h.01"), r(2, 4, 20, 16, 2)],
  info: [c(12, 12, 10), p("M12 16v-4"), p("M12 8h.01")],
  minus: [p("M5 12h14")],
  plus: [p("M5 12h14"), p("M12 5v14")],
} as const satisfies Record<string, readonly IconShape[]>;

type IconName = keyof typeof ICONS;
</script>

<script setup lang="ts">
withDefaults(
  defineProps<{ name: IconName; size?: number }>(),
  { size: 16 },
);
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <component
      :is="shape[0]"
      v-for="(shape, index) in ICONS[name] ?? CODE_SHAPES"
      :key="index"
      v-bind="shape[1]"
    />
  </svg>
</template>
