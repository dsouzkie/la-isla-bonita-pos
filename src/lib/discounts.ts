import type { CartItem, Coupon, Customer } from "@/types/database";

export interface CouponEvalResult {
  valid: boolean;
  discountAmount: number;
  error?: string;
  label?: string;
}

/**
 * Evaluates a coupon / festive offer against the current cart & subtotal.
 * Supports: percent, flat, min_order_percent ("10% off above ₹1000"), and buy_x_get_y.
 */
export function evaluateCoupon(
  coupon: Coupon,
  items: CartItem[],
  subtotal: number
): CouponEvalResult {
  if (!coupon.is_active) {
    return { valid: false, discountAmount: 0, error: "This coupon is inactive." };
  }

  if (coupon.expires_at && new Date(coupon.expires_at).getTime() < Date.now()) {
    return { valid: false, discountAmount: 0, error: "This coupon has expired." };
  }

  if (coupon.max_uses !== null && coupon.current_uses >= coupon.max_uses) {
    return {
      valid: false,
      discountAmount: 0,
      error: "Coupon usage limit has been reached.",
    };
  }

  if (coupon.min_order_amount > 0 && subtotal < coupon.min_order_amount) {
    return {
      valid: false,
      discountAmount: 0,
      error: `Minimum order of ₹${coupon.min_order_amount} required for ${coupon.code}.`,
    };
  }

  if (coupon.discount_type === "percent" || coupon.discount_type === "min_order_percent") {
    const disc = Math.round(((subtotal * coupon.discount_value) / 100) * 100) / 100;
    return {
      valid: true,
      discountAmount: Math.min(subtotal, disc),
      label: `${coupon.code} (${coupon.discount_value}% off)`,
    };
  }

  if (coupon.discount_type === "flat") {
    return {
      valid: true,
      discountAmount: Math.min(subtotal, coupon.discount_value),
      label: `${coupon.code} (₹${coupon.discount_value} off)`,
    };
  }

  if (coupon.discount_type === "buy_x_get_y") {
    const buyQty = coupon.buy_qty || 2;
    const getQty = coupon.get_qty || 1;
    const groupSize = buyQty + getQty;

    // Expand all unit prices sorted ascending (cheapest items are free)
    const unitPrices: number[] = [];
    for (const item of items) {
      for (let i = 0; i < item.quantity; i++) {
        unitPrices.push(item.unit_price);
      }
    }
    if (unitPrices.length < groupSize) {
      return {
        valid: false,
        discountAmount: 0,
        error: `Add at least ${groupSize} items to use ${coupon.code} (Buy ${buyQty} Get ${getQty}).`,
      };
    }
    unitPrices.sort((a, b) => a - b);
    const freeCount = Math.floor(unitPrices.length / groupSize) * getQty;
    const disc = unitPrices
      .slice(0, freeCount)
      .reduce((sum, price) => sum + price, 0);

    return {
      valid: true,
      discountAmount: Math.min(subtotal, Math.round(disc * 100) / 100),
      label: `${coupon.code} (Buy ${buyQty} Get ${getQty} Free)`,
    };
  }

  return { valid: false, discountAmount: 0, error: "Unsupported coupon type." };
}

export function computeCustomerDefaultDiscount(
  customer: Customer | null,
  subtotal: number
): number {
  if (!customer || customer.default_discount_type === "none" || customer.default_discount_value <= 0) {
    return 0;
  }
  if (customer.default_discount_type === "percent") {
    return Math.min(
      subtotal,
      Math.round(((subtotal * customer.default_discount_value) / 100) * 100) / 100
    );
  }
  return Math.min(subtotal, customer.default_discount_value);
}

export function buildUpiUri(params: {
  vpa: string;
  payeeName: string;
  amount: number;
  ref: string;
}): string {
  const { vpa, payeeName, amount, ref } = params;
  const formattedAmt = Math.max(0, amount).toFixed(2);
  const query = new URLSearchParams({
    pa: vpa.trim(),
    pn: payeeName.trim() || "La Isla Bonita",
    am: formattedAmt,
    cu: "INR",
    tn: ref,
    tr: ref,
  });
  return `upi://pay?${query.toString()}`;
}
