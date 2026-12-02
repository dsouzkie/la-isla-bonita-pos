import type { LabelLayoutConfig, LabelLayoutId } from "@/types/database";

export type CutGuideStyle = "dotted" | "corner" | "none";

export interface ExtendedLabelLayoutConfig extends LabelLayoutConfig {
  isPlainPaper?: boolean;
  minMarginMm?: number;
}

export const LABEL_LAYOUTS: Record<string, ExtendedLabelLayoutConfig> = {
  // Phase 7: New Plain Paper, Cut-Friendly A4 Presets (margin >= 5mm, gap >= 2mm)
  a4_plain_3x8: {
    id: "a4_24",
    name: "Plain A4 (Cut-Friendly) — 3 × 8",
    shortName: "Plain 3×8",
    kind: "a4",
    isPlainPaper: true,
    minMarginMm: 5,
    description: "63.5 × 32 mm · 2.5 mm cut gutters · Best for cakes & gift boxes",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cols: 3,
    rows: 8,
    labelWidthMm: 63.5,
    labelHeightMm: 32,
    marginTopMm: 11.75,
    marginLeftMm: 7.25,
    gapXMm: 2.5,
    gapYMm: 2.5,
    perSheet: 24,
  },
  a4_plain_4x9: {
    id: "a4_36",
    name: "Plain A4 (Cut-Friendly) — 4 × 9",
    shortName: "Plain 4×9",
    kind: "a4",
    isPlainPaper: true,
    minMarginMm: 5,
    description: "48.5 × 28 mm · 2 mm cut gutters · Ideal for candles & jars",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cols: 4,
    rows: 9,
    labelWidthMm: 48.5,
    labelHeightMm: 28,
    marginTopMm: 14.5,
    marginLeftMm: 5,
    gapXMm: 2,
    gapYMm: 2,
    perSheet: 36,
  },
  a4_plain_5x13: {
    id: "a4_65",
    name: "Plain A4 (Cut-Friendly) — 5 × 13",
    shortName: "Plain 5×13",
    kind: "a4",
    isPlainPaper: true,
    minMarginMm: 5,
    description: "38.1 × 20 mm · 2 mm cut gutters · Compact tags & ornaments",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cols: 5,
    rows: 13,
    labelWidthMm: 38.1,
    labelHeightMm: 20,
    marginTopMm: 6.5,
    marginLeftMm: 5.75,
    gapXMm: 2,
    gapYMm: 2,
    perSheet: 65,
  },
  // Pre-cut commercial sticker sheet presets (kept for compatibility)
  a4_24: {
    id: "a4_24",
    name: "Pre-cut Sticker A4 — 24 / sheet",
    shortName: "Sticker 24",
    kind: "a4",
    isPlainPaper: false,
    description: "3 × 8 commercial sticker sheet · 63.5 × 33.9 mm",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cols: 3,
    rows: 8,
    labelWidthMm: 63.5,
    labelHeightMm: 33.9,
    marginTopMm: 12.9,
    marginLeftMm: 7.2,
    gapXMm: 2.5,
    gapYMm: 0,
    perSheet: 24,
  },
  a4_36: {
    id: "a4_36",
    name: "Pre-cut Sticker A4 — 36 / sheet",
    shortName: "Sticker 36",
    kind: "a4",
    isPlainPaper: false,
    description: "4 × 9 commercial sticker sheet · 48.5 × 29.7 mm",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cols: 4,
    rows: 9,
    labelWidthMm: 48.5,
    labelHeightMm: 29.7,
    marginTopMm: 14.8,
    marginLeftMm: 6.5,
    gapXMm: 1.0,
    gapYMm: 0,
    perSheet: 36,
  },
  a4_65: {
    id: "a4_65",
    name: "Pre-cut Sticker A4 — 65 / sheet",
    shortName: "Sticker 65",
    kind: "a4",
    isPlainPaper: false,
    description: "5 × 13 commercial sticker sheet · 38.1 × 21.2 mm",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cols: 5,
    rows: 13,
    labelWidthMm: 38.1,
    labelHeightMm: 21.2,
    marginTopMm: 10.7,
    marginLeftMm: 4.7,
    gapXMm: 2.5,
    gapYMm: 0,
    perSheet: 65,
  },
  thermal_50x25: {
    id: "thermal_50x25",
    name: "Thermal Roll — 50 × 25 mm",
    shortName: "50×25mm",
    kind: "thermal",
    description: "Standard thermal barcode roll (2 × 1 inch)",
    pageWidthMm: 50,
    pageHeightMm: 25,
    cols: 1,
    rows: 1,
    labelWidthMm: 50,
    labelHeightMm: 25,
    marginTopMm: 0,
    marginLeftMm: 0,
    gapXMm: 0,
    gapYMm: 0,
    perSheet: 1,
  },
  thermal_40x30: {
    id: "thermal_40x30",
    name: "Thermal Roll — 40 × 30 mm",
    shortName: "40×30mm",
    kind: "thermal",
    description: "Tall thermal roll — extra room for logo & product name",
    pageWidthMm: 40,
    pageHeightMm: 30,
    cols: 1,
    rows: 1,
    labelWidthMm: 40,
    labelHeightMm: 30,
    marginTopMm: 0,
    marginLeftMm: 0,
    gapXMm: 0,
    gapYMm: 0,
    perSheet: 1,
  },
};

export type LabelPresetKey = keyof typeof LABEL_LAYOUTS;

export const LABEL_LAYOUT_LIST: {
  key: LabelPresetKey;
  config: ExtendedLabelLayoutConfig;
}[] = Object.entries(LABEL_LAYOUTS).map(([key, config]) => ({
  key: key as LabelPresetKey,
  config,
}));

/**
 * Recomputes exact grid cols/rows & centered margins (>= 5mm) when the user adjusts
 * the cut gutter gap on plain-paper A4 layouts.
 */
export function computePlainPaperLayout(
  base: ExtendedLabelLayoutConfig,
  customGapMm?: number
): ExtendedLabelLayoutConfig {
  if (!base.isPlainPaper || base.kind !== "a4") return base;

  const gap =
    customGapMm !== undefined
      ? Math.max(1.5, Math.min(5, customGapMm))
      : base.gapXMm;
  const minMargin = base.minMarginMm ?? 5;

  const cols = Math.max(
    1,
    Math.floor(
      (base.pageWidthMm - 2 * minMargin + gap) / (base.labelWidthMm + gap)
    )
  );
  const rows = Math.max(
    1,
    Math.floor(
      (base.pageHeightMm - 2 * minMargin + gap) / (base.labelHeightMm + gap)
    )
  );

  const usedW = cols * base.labelWidthMm + (cols - 1) * gap;
  const usedH = rows * base.labelHeightMm + (rows - 1) * gap;

  return {
    ...base,
    cols,
    rows,
    gapXMm: gap,
    gapYMm: gap,
    marginLeftMm: Math.max(minMargin, (base.pageWidthMm - usedW) / 2),
    marginTopMm: Math.max(minMargin, (base.pageHeightMm - usedH) / 2),
    perSheet: cols * rows,
  };
}

export type { LabelLayoutId };
