"use client";

import JsBarcode from "jsbarcode";
import { jsPDF } from "jspdf";
import type { Product } from "@/types/database";
import type {
  CutGuideStyle,
  ExtendedLabelLayoutConfig,
} from "@/lib/label-layouts";

interface BarcodeRect {
  x: number;
  w: number;
}

interface VectorBarcode {
  totalUnits: number;
  bars: BarcodeRect[];
}

/**
 * B-33: Extracts exact vector bar rectangles from JsBarcode's Code128 SVG output
 * so jsPDF draws razor-sharp vector rects (never blurry stretched canvases!).
 */
function encodeCode128Vector(sku: string): VectorBarcode {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  JsBarcode(svg, sku, {
    format: "CODE128",
    width: 1,
    height: 10,
    displayValue: false,
    margin: 0,
  });

  const rects = Array.from(svg.querySelectorAll("g rect"));
  const bars: BarcodeRect[] = [];
  let maxX = 0;

  for (const r of rects) {
    const x = parseFloat(r.getAttribute("x") || "0");
    const w = parseFloat(r.getAttribute("width") || "0");
    if (w > 0) {
      bars.push({ x, w });
      if (x + w > maxX) maxX = x + w;
    }
  }

  return { totalUnits: Math.max(1, maxX), bars };
}

async function loadLogoWithAspect(
  path: string
): Promise<{ dataUrl: string; aspect: number } | null> {
  try {
    const res = await fetch(path);
    if (!res.ok) return null;
    const blob = await res.blob();
    const dataUrl = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () =>
        resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    if (!dataUrl) return null;
    const aspect = await new Promise<number>((resolve) => {
      const img = new Image();
      img.onload = () =>
        resolve(img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1);
      img.onerror = () => resolve(1);
      img.src = dataUrl;
    });
    return { dataUrl, aspect };
  } catch {
    return null;
  }
}

/** Truncates text to fit maxWidthMm using jsPDF's exact doc.getTextWidth() */
function fitTextWithEllipsis(
  doc: jsPDF,
  text: string,
  maxWidthMm: number
): string {
  if (doc.getTextWidth(text) <= maxWidthMm) return text;
  let trimmed = text;
  while (trimmed.length > 1 && doc.getTextWidth(`${trimmed}…`) > maxWidthMm) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

/** Draws edge-to-edge dotted guillotine cut guides in gutter centers + border crosshairs */
function drawPageCutGuides(
  doc: jsPDF,
  layout: ExtendedLabelLayoutConfig,
  style: CutGuideStyle
): void {
  if (layout.kind !== "a4" || style === "none") return;

  const {
    pageWidthMm,
    pageHeightMm,
    cols,
    rows,
    labelWidthMm,
    labelHeightMm,
    marginLeftMm,
    marginTopMm,
    gapXMm,
    gapYMm,
  } = layout;

  doc.setDrawColor(95, 95, 95);
  doc.setLineWidth(0.24);

  if (style === "dotted") {
    doc.setLineDashPattern([1.2, 1.2], 0);

    // Vertical cut lines: outer left, gutter centers, outer right
    const vLines: number[] = [
      Math.max(0.5, marginLeftMm - gapXMm / 2),
      ...Array.from(
        { length: Math.max(0, cols - 1) },
        (_, i) => marginLeftMm + (i + 1) * (labelWidthMm + gapXMm) - gapXMm / 2
      ),
      Math.min(
        pageWidthMm - 0.5,
        marginLeftMm + cols * labelWidthMm + (cols - 1) * gapXMm + gapXMm / 2
      ),
    ];

    // Horizontal cut lines: outer top, gutter centers, outer bottom
    const hLines: number[] = [
      Math.max(0.5, marginTopMm - gapYMm / 2),
      ...Array.from(
        { length: Math.max(0, rows - 1) },
        (_, i) => marginTopMm + (i + 1) * (labelHeightMm + gapYMm) - gapYMm / 2
      ),
      Math.min(
        pageHeightMm - 0.5,
        marginTopMm + rows * labelHeightMm + (rows - 1) * gapYMm + gapYMm / 2
      ),
    ];

    for (const x of vLines) {
      doc.line(x, 0, x, pageHeightMm);
    }
    for (const y of hLines) {
      doc.line(0, y, pageWidthMm, y);
    }

    // Reset dash pattern and draw crisp solid edge crosshairs
    doc.setLineDashPattern([], 0);
    doc.setDrawColor(60, 60, 60);
    doc.setLineWidth(0.3);
    for (const x of vLines) {
      doc.line(x, 0, x, 3.0);
      doc.line(x, pageHeightMm - 3.0, x, pageHeightMm);
    }
    for (const y of hLines) {
      doc.line(0, y, 3.0, y);
      doc.line(pageWidthMm - 3.0, y, pageWidthMm, y);
    }
    return;
  }

  // Corner crop marks
  doc.setLineDashPattern([], 0);
  const mark = 1.6;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = marginLeftMm + c * (labelWidthMm + gapXMm);
      const y = marginTopMm + r * (labelHeightMm + gapYMm);
      const x2 = x + labelWidthMm;
      const y2 = y + labelHeightMm;
      // Top-left
      doc.line(x, y, x + mark, y);
      doc.line(x, y, x, y + mark);
      // Top-right
      doc.line(x2 - mark, y, x2, y);
      doc.line(x2, y, x2, y + mark);
      // Bottom-left
      doc.line(x, y2, x + mark, y2);
      doc.line(x, y2 - mark, x, y2);
      // Bottom-right
      doc.line(x2 - mark, y2, x2, y2);
      doc.line(x2, y2 - mark, x2, y2);
    }
  }
}

export async function exportLabelsPdf(options: {
  labels: Product[];
  layout: ExtendedLabelLayoutConfig;
  hidePrice: boolean;
  cutGuides?: CutGuideStyle;
  filenameTag?: string;
}): Promise<void> {
  const { labels, layout, hidePrice, cutGuides = "dotted", filenameTag } = options;
  if (labels.length === 0) return;

  const orientation =
    layout.pageWidthMm > layout.pageHeightMm ? "landscape" : "portrait";

  const doc = new jsPDF({
    orientation,
    unit: "mm",
    format: [layout.pageWidthMm, layout.pageHeightMm],
  });

  // Always La Isla Bonita logo ONLY on every barcode label
  const logo = await loadLogoWithAspect("/assets/brands/la-isla-bonita.png");
  const vectorCache = new Map<string, VectorBarcode>();
  const isCompact = layout.labelHeightMm <= 25.5;

  labels.forEach((product, idx) => {
    const slotOnPage = idx % layout.perSheet;
    if (idx > 0 && slotOnPage === 0) {
      doc.addPage([layout.pageWidthMm, layout.pageHeightMm], orientation);
    }
    if (slotOnPage === 0) {
      drawPageCutGuides(doc, layout, cutGuides);
    }

    const col = slotOnPage % layout.cols;
    const row = Math.floor(slotOnPage / layout.cols);

    const x =
      layout.marginLeftMm + col * (layout.labelWidthMm + layout.gapXMm);
    const y =
      layout.marginTopMm + row * (layout.labelHeightMm + layout.gapYMm);
    const w = layout.labelWidthMm;
    const h = layout.labelHeightMm;
    const pad = isCompact ? 1.5 : 2.2;

    // Top row: La Isla Bonita Logo ONLY + optional price
    const headerY = y + pad;
    const logoH = isCompact ? 4.0 : 5.4;
    const logoW = logo ? logoH * logo.aspect : logoH;

    if (logo) {
      doc.addImage(logo.dataUrl, "PNG", x + pad, headerY, logoW, logoH);
    }

    doc.setFont("times", "bold");
    doc.setFontSize(isCompact ? 6.0 : 7.6);
    doc.setTextColor(23, 89, 74); // #17594A Tropical Emerald
    doc.text(
      "La Isla Bonita",
      x + pad + (logo ? logoW + 1.0 : 0),
      headerY + (isCompact ? 2.9 : 3.7)
    );

    if (!hidePrice) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(isCompact ? 6.8 : 8.4);
      doc.setTextColor(200, 85, 73); // #C85549 Hibiscus Coral
      const priceText = `Rs.${product.selling_price.toLocaleString("en-IN")}`;
      doc.text(priceText, x + w - pad, headerY + (isCompact ? 2.9 : 3.7), {
        align: "right",
      });
    }

    // Product name + optional size (exact width truncation via doc.getTextWidth)
    const nameY = headerY + logoH + (isCompact ? 2.0 : 2.6);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(isCompact ? 6.0 : 7.4);
    doc.setTextColor(30, 36, 33);
    const titleStr = product.weight_size
      ? `${product.name} (${product.weight_size})`
      : product.name;
    const trimmedTitle = fitTextWithEllipsis(doc, titleStr, w - pad * 2);
    doc.text(trimmedTitle, x + pad, nameY);

    // B-33: Crisp Vector Code128 Barcode with >= 2mm quiet zone on each side
    let vec = vectorCache.get(product.sku);
    if (!vec) {
      vec = encodeCode128Vector(product.sku);
      vectorCache.set(product.sku, vec);
    }

    const quietZoneMm = 2.0;
    const availBarcodeW = Math.max(10, w - quietZoneMm * 2);
    // Use crisp module width (snapped to 0.05mm step, min 0.20mm for compact 38mm labels)
    const rawModuleMm = availBarcodeW / vec.totalUnits;
    const moduleMm = Math.max(
      0.18,
      Math.floor(rawModuleMm / 0.05) * 0.05 || rawModuleMm
    );
    const drawnW = vec.totalUnits * moduleMm;
    const startX = x + (w - drawnW) / 2;

    const barcodeTop = nameY + (isCompact ? 0.9 : 1.3);
    const skuTextHeight = isCompact ? 2.6 : 3.3;
    const barcodeH = Math.max(5.0, y + h - pad - skuTextHeight - barcodeTop);

    doc.setFillColor(18, 18, 18);
    for (const bar of vec.bars) {
      doc.rect(
        startX + bar.x * moduleMm,
        barcodeTop,
        bar.w * moduleMm,
        barcodeH,
        "F"
      );
    }

    // SKU text centered underneath
    doc.setFont("courier", "bold");
    doc.setFontSize(isCompact ? 5.6 : 6.6);
    doc.setTextColor(30, 36, 33);
    doc.text(product.sku, x + w / 2, y + h - pad + 0.2, {
      align: "center",
    });
  });

  const stamp = new Date().toISOString().slice(0, 10);
  doc.save(
    `la-isla-bonita-labels-${filenameTag || layout.id}-${stamp}.pdf`
  );
}
