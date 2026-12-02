import type { Product } from "@/types/database";

const CATEGORY_PREFIX_MAP: Record<string, string> = {
  Cakes: "CAK",
  Candles: "CND",
  Decor: "DEC",
  Gifts: "GFT",
  "Cookies & Treats": "COK",
  Hampers: "HMP",
  Other: "OTH",
};

/**
 * Auto-generates a clean, unique Code128-friendly SKU like MRC-CAK-005.
 * One SKU per product — never per physical unit.
 */
export function generateUniqueSku(
  category: string,
  existingProducts: Product[]
): string {
  const catCode =
    CATEGORY_PREFIX_MAP[category] ||
    category
      .replace(/[^a-zA-Z]/g, "")
      .slice(0, 3)
      .toUpperCase()
      .padEnd(3, "X");

  const prefix = `MRC-${catCode}-`;
  const existingSkus = new Set(
    existingProducts.map((p) => p.sku.trim().toUpperCase())
  );

  let maxNum = 0;
  for (const sku of existingSkus) {
    if (sku.startsWith(prefix)) {
      const numPart = parseInt(sku.slice(prefix.length), 10);
      if (!Number.isNaN(numPart) && numPart > maxNum) {
        maxNum = numPart;
      }
    }
  }

  let nextNum = maxNum + 1;
  let candidate = `${prefix}${String(nextNum).padStart(3, "0")}`;
  while (existingSkus.has(candidate)) {
    nextNum += 1;
    candidate = `${prefix}${String(nextNum).padStart(3, "0")}`;
  }
  return candidate;
}

export function formatINR(amount: number): string {
  return `₹${amount.toLocaleString("en-IN", {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}
