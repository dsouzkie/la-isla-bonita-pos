"use client";

import React, { useEffect, useRef } from "react";
import JsBarcode from "jsbarcode";

interface BarcodeSvgProps {
  value: string;
  height?: number;
  className?: string;
}

export function BarcodeSvg({
  value,
  height = 38,
  className = "",
}: BarcodeSvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!svgRef.current || !value) return;
    try {
      JsBarcode(svgRef.current, value, {
        format: "CODE128",
        width: 1.7,
        height,
        displayValue: false,
        margin: 0,
        background: "transparent",
        lineColor: "#1a1a1a",
      });
    } catch {
      // Fallback for invalid input while typing
    }
  }, [value, height]);

  return (
    <svg
      ref={svgRef}
      className={`w-full h-auto block ${className}`}
      aria-label={`Barcode ${value}`}
    />
  );
}
