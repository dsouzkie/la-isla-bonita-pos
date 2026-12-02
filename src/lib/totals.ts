import type { CartItem, Coupon, Customer } from "@/types/database";
import {
  computeCustomerDefaultDiscount,
  evaluateCoupon,
} from "@/lib/discounts";

/**
 * Shared money rounding helper (Rule 5).
 * Never sum floats without rounding derived amounts through round2.
 */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export const VPA_REGEX = /^[\w.\-]{2,256}@[a-zA-Z]{2,64}$/;

export function isValidVpa(vpa: string | null | undefined): boolean {
  if (!vpa) return false;
  return VPA_REGEX.test(vpa.trim());
}

export type DiscountStackingMode = "best_of" | "stack";

export interface ComputeTotalsInput {
  items: CartItem[];
  customer: Customer | null;
  applyCustomerDefault: boolean;
  isWalkIn: boolean;
  appliedCoupon: Coupon | null;
  manualMode: "flat" | "percent";
  manualValue: number;
  discountStacking: DiscountStackingMode;
}

export interface ComputedTotals {
  subtotalGross: number;
  totalItemDiscount: number;
  subtotalAfterItems: number;
  customerDiscount: number;
  couponDiscount: number;
  manualDiscount: number;
  billDiscount: number;
  appliedDiscountSource: "none" | "customer" | "coupon" | "manual" | "stacked";
  totalAllDiscounts: number;
  totalDiscountPercent: number;
  finalTotal: number;
}

/**
 * Authoritative client-side mirror of complete_sale() pricing logic (B-01, B-11, B-17, Rule 11).
 * Zero tax is ever added.
 */
export function computeTotals(input: ComputeTotalsInput): ComputedTotals {
  const {
    items,
    customer,
    applyCustomerDefault,
    isWalkIn,
    appliedCoupon,
    manualMode,
    manualValue,
    discountStacking,
  } = input;

  let subtotalGross = 0;
  let totalItemDiscount = 0;

  for (const item of items) {
    const lineGross = round2(item.unit_price * item.quantity);
    const lineItemDisc = Math.min(
      lineGross,
      Math.max(0, round2(item.item_discount_amount || 0))
    );
    subtotalGross = round2(subtotalGross + lineGross);
    totalItemDiscount = round2(totalItemDiscount + lineItemDisc);
  }

  const subtotalAfterItems = Math.max(
    0,
    round2(subtotalGross - totalItemDiscount)
  );

  const customerDiscount =
    !isWalkIn && applyCustomerDefault
      ? round2(computeCustomerDefaultDiscount(customer, subtotalAfterItems))
      : 0;

  const couponEval = appliedCoupon
    ? evaluateCoupon(appliedCoupon, items, subtotalAfterItems)
    : null;
  const couponDiscount =
    couponEval && couponEval.valid ? round2(couponEval.discountAmount) : 0;

  const cleanManualVal =
    Number.isNaN(manualValue) || manualValue <= 0 ? 0 : manualValue;
  const manualDiscount =
    cleanManualVal <= 0
      ? 0
      : manualMode === "percent"
        ? Math.min(
            subtotalAfterItems,
            round2((subtotalAfterItems * cleanManualVal) / 100)
          )
        : Math.min(subtotalAfterItems, round2(cleanManualVal));

  let billDiscount = 0;
  let appliedDiscountSource: ComputedTotals["appliedDiscountSource"] = "none";

  if (discountStacking === "stack") {
    billDiscount = Math.min(
      subtotalAfterItems,
      round2(customerDiscount + couponDiscount + manualDiscount)
    );
    const activeCount = [customerDiscount, couponDiscount, manualDiscount].filter(
      (v) => v > 0
    ).length;
    if (activeCount > 1) {
      appliedDiscountSource = "stacked";
    } else if (couponDiscount > 0) {
      appliedDiscountSource = "coupon";
    } else if (customerDiscount > 0) {
      appliedDiscountSource = "customer";
    } else if (manualDiscount > 0) {
      appliedDiscountSource = "manual";
    }
  } else {
    // best_of: pick single largest discount
    const maxVal = Math.max(customerDiscount, couponDiscount, manualDiscount);
    billDiscount = Math.min(subtotalAfterItems, round2(maxVal));
    if (billDiscount > 0) {
      if (couponDiscount >= customerDiscount && couponDiscount >= manualDiscount) {
        appliedDiscountSource = "coupon";
      } else if (manualDiscount >= customerDiscount) {
        appliedDiscountSource = "manual";
      } else {
        appliedDiscountSource = "customer";
      }
    }
  }

  const totalAllDiscounts = round2(totalItemDiscount + billDiscount);
  const totalDiscountPercent =
    subtotalGross > 0 ? round2((totalAllDiscounts / subtotalGross) * 100) : 0;
  const finalTotal = Math.max(0, round2(subtotalAfterItems - billDiscount));

  return {
    subtotalGross,
    totalItemDiscount,
    subtotalAfterItems,
    customerDiscount,
    couponDiscount,
    manualDiscount,
    billDiscount,
    appliedDiscountSource,
    totalAllDiscounts,
    totalDiscountPercent,
    finalTotal,
  };
}
