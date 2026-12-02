"use client";

import React from "react";
import type { LabelLayoutConfig, Product } from "@/types/database";
import { BarcodeSvg } from "@/components/labels/BarcodeSvg";
import { formatINR } from "@/lib/sku";

interface LabelPreviewCardProps {
  product: Product;
  layout: LabelLayoutConfig;
  hidePrice: boolean;
  forPrint?: boolean;
}

export function LabelPreviewCard({
  product,
  layout,
  hidePrice,
  forPrint = false,
}: LabelPreviewCardProps) {
  const isCompact = layout.labelHeightMm <= 25.5;

  const style: React.CSSProperties = forPrint
    ? {
        width: `${layout.labelWidthMm}mm`,
        height: `${layout.labelHeightMm}mm`,
        padding: isCompact ? "1.3mm 1.6mm" : "1.8mm 2.2mm",
        boxSizing: "border-box",
      }
    : {
        aspectRatio: `${layout.labelWidthMm} / ${layout.labelHeightMm}`,
      };

  return (
    <div
      style={style}
      className={`bg-white flex flex-col justify-between overflow-hidden select-none ${
        forPrint
          ? layout.kind === "a4"
            ? "border border-[#e4d8c8] rounded-[1mm]"
            : ""
          : "border border-border-warm rounded-lg p-2.5 shadow-sm"
      }`}
    >
      {/* Brand Row: La Isla Bonita Logo ONLY (for every product regardless of brand) */}
      <div className="flex items-center justify-between gap-1 leading-none">
        <div className="flex items-center gap-1 min-w-0">
          <img
            src="/assets/brands/la-isla-bonita.png"
            alt="La Isla Bonita"
            className={
              forPrint
                ? isCompact
                  ? "h-[4.2mm] w-[4.2mm] object-contain shrink-0"
                  : "h-[5.4mm] w-[5.4mm] object-contain shrink-0"
                : "h-5 w-5 object-contain rounded-full shrink-0"
            }
          />
          <span
            className={`font-serif font-bold text-mahogany truncate ${
              forPrint
                ? isCompact
                  ? "text-[6.2pt]"
                  : "text-[7.8pt]"
                : "text-xs"
            }`}
          >
            La Isla Bonita
          </span>
        </div>

        {!hidePrice && (
          <span
            className={`font-bold text-cranberry shrink-0 ${
              forPrint
                ? isCompact
                  ? "text-[7pt]"
                  : "text-[8.5pt]"
                : "text-sm"
            }`}
          >
            {formatINR(product.selling_price)}
          </span>
        )}
      </div>

      {/* Product Name & Weight */}
      <div
        className={`font-semibold text-espresso truncate leading-tight ${
          forPrint
            ? isCompact
              ? "text-[6pt] mt-[0.4mm]"
              : "text-[7.5pt] mt-[0.6mm]"
            : "text-xs mt-1"
        }`}
      >
        {product.name}
        {product.weight_size ? (
          <span className="font-normal text-espresso/75">
            {" "}
            · {product.weight_size}
          </span>
        ) : null}
      </div>

      {/* Code128 Barcode */}
      <div className="my-auto py-0.5 flex items-center justify-center">
        <BarcodeSvg
          value={product.sku}
          height={forPrint ? (isCompact ? 24 : 34) : 40}
        />
      </div>

      {/* SKU Text */}
      <div
        className={`font-mono font-bold text-center text-espresso tracking-wider leading-none ${
          forPrint
            ? isCompact
              ? "text-[5.5pt]"
              : "text-[6.5pt]"
            : "text-[11px]"
        }`}
      >
        {product.sku}
      </div>
    </div>
  );
}
