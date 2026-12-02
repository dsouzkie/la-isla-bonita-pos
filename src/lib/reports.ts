"use client";

import { jsPDF } from "jspdf";
import type { Customer, Invoice, Product, StallSettings } from "@/types/database";

export interface DashboardMetrics {
  revenue: number;
  billCount: number;
  itemsSold: number;
  avgBillValue: number;
  discountsGiven: number;
  estimatedProfit: number;
  marginPercent: number | null;
  stockValueSelling: number;
  stockValueCost: number;
  stockLeftUnits: number;
  byPaymentMode: Record<"UPI" | "Cash", number>;
  byCategory: { category: string; revenue: number; units: number }[];
  byHour: { hour: number; label: string; revenue: number; bills: number }[];
  bestSellers: {
    productId: string;
    name: string;
    sku: string;
    units: number;
    revenue: number;
  }[];
  zeroSaleProducts: Product[];
  runOutPredictions: {
    product: Product;
    unitsPerHour: number;
    hoursLeft: number | null;
  }[];
  topCustomers: {
    key: string;
    name: string;
    phone: string;
    bills: number;
    totalSpent: number;
    totalDiscount: number;
  }[];
  repeatCustomerCount: number;
}

export function computeDashboardMetrics(
  paidInvoices: Invoice[],
  products: Product[],
  rangeHours: number
): DashboardMetrics {
  const productById = new Map(products.map((p) => [p.id, p]));

  let revenue = 0;
  let itemsSold = 0;
  let discountsGiven = 0;
  let profitRevenueBase = 0;
  let profitCostBase = 0;

  const byPaymentMode: Record<"UPI" | "Cash", number> = {
    UPI: 0,
    Cash: 0,
  };

  const categoryMap = new Map<string, { revenue: number; units: number }>();
  const hourMap = new Map<number, { revenue: number; bills: number }>();
  const productSalesMap = new Map<
    string,
    { productId: string; name: string; sku: string; units: number; revenue: number }
  >();
  const customerMap = new Map<
    string,
    {
      key: string;
      name: string;
      phone: string;
      bills: number;
      totalSpent: number;
      totalDiscount: number;
    }
  >();

  for (const inv of paidInvoices) {
    revenue += inv.final_total;
    discountsGiven += inv.discount_amount || 0;
    if (inv.payment_mode === "UPI" || inv.payment_mode === "Cash") {
      byPaymentMode[inv.payment_mode] =
        (byPaymentMode[inv.payment_mode] || 0) + inv.final_total;
    }

    const hr = new Date(inv.created_at).getHours();
    const prevHr = hourMap.get(hr) || { revenue: 0, bills: 0 };
    hourMap.set(hr, {
      revenue: prevHr.revenue + inv.final_total,
      bills: prevHr.bills + 1,
    });

    // Customer aggregation (exclude walk-ins without phone/name)
    if (!inv.is_walk_in && (inv.customer_phone || inv.customer_name)) {
      const key = inv.customer_phone || inv.customer_name;
      const prevC = customerMap.get(key) || {
        key,
        name: inv.customer_name || "Customer",
        phone: inv.customer_phone || "",
        bills: 0,
        totalSpent: 0,
        totalDiscount: 0,
      };
      customerMap.set(key, {
        ...prevC,
        bills: prevC.bills + 1,
        totalSpent: prevC.totalSpent + inv.final_total,
        totalDiscount: prevC.totalDiscount + (inv.discount_amount || 0),
      });
    }

    if (inv.is_quick_pay || !inv.items || inv.items.length === 0) {
      itemsSold += 1;
      const prevCat = categoryMap.get("Quick Pay") || { revenue: 0, units: 0 };
      categoryMap.set("Quick Pay", {
        revenue: prevCat.revenue + inv.final_total,
        units: prevCat.units + 1,
      });
    } else {
      for (const item of inv.items) {
        itemsSold += item.quantity;
        const prod = productById.get(item.product_id);
        const cat = prod?.category || "Other";

        const prevCat = categoryMap.get(cat) || { revenue: 0, units: 0 };
        categoryMap.set(cat, {
          revenue: prevCat.revenue + item.line_total,
          units: prevCat.units + item.quantity,
        });

        const prevP = productSalesMap.get(item.product_id) || {
          productId: item.product_id,
          name: item.product_name,
          sku: item.sku,
          units: 0,
          revenue: 0,
        };
        productSalesMap.set(item.product_id, {
          ...prevP,
          units: prevP.units + item.quantity,
          revenue: prevP.revenue + item.line_total,
        });

        const unitCost = item.cost_price ?? prod?.cost_price ?? null;
        if (unitCost !== null) {
          profitRevenueBase += item.line_total;
          profitCostBase += unitCost * item.quantity;
        }
      }
    }
  }

  const billCount = paidInvoices.length;
  const avgBillValue = billCount > 0 ? revenue / billCount : 0;
  const estimatedProfit = Math.max(0, profitRevenueBase - profitCostBase);
  const marginPercent =
    profitRevenueBase > 0 ? (estimatedProfit / profitRevenueBase) * 100 : null;

  const activeProducts = products.filter((p) => p.is_active);
  const stockValueSelling = activeProducts.reduce(
    (s, p) => s + p.selling_price * p.stock_qty,
    0
  );
  const stockValueCost = activeProducts.reduce(
    (s, p) => s + (p.cost_price ?? 0) * p.stock_qty,
    0
  );
  const stockLeftUnits = activeProducts.reduce((s, p) => s + p.stock_qty, 0);

  const byCategory = Array.from(categoryMap.entries())
    .map(([category, v]) => ({ category, ...v }))
    .sort((a, b) => b.revenue - a.revenue);

  const byHour = Array.from(hourMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([hour, v]) => {
      const h12 = hour % 12 === 0 ? 12 : hour % 12;
      const ampm = hour < 12 ? "AM" : "PM";
      return { hour, label: `${h12}${ampm}`, ...v };
    });

  const bestSellers = Array.from(productSalesMap.values()).sort(
    (a, b) => b.units - a.units
  );

  const zeroSaleProducts = activeProducts.filter(
    (p) => !productSalesMap.has(p.id)
  );

  const effectiveHours = Math.max(1, rangeHours);
  const runOutPredictions = activeProducts
    .map((product) => {
      const sold = productSalesMap.get(product.id)?.units || 0;
      const unitsPerHour = sold / effectiveHours;
      const hoursLeft =
        unitsPerHour > 0 ? product.stock_qty / unitsPerHour : null;
      return { product, unitsPerHour, hoursLeft };
    })
    .filter(
      (r) =>
        r.product.stock_qty <= r.product.low_stock_threshold ||
        (r.hoursLeft !== null && r.hoursLeft <= 12)
    )
    .sort((a, b) => (a.hoursLeft ?? 9999) - (b.hoursLeft ?? 9999));

  const allCustomers = Array.from(customerMap.values()).sort(
    (a, b) => b.totalSpent - a.totalSpent
  );
  const repeatCustomerCount = allCustomers.filter((c) => c.bills >= 2).length;

  return {
    revenue,
    billCount,
    itemsSold,
    avgBillValue,
    discountsGiven,
    estimatedProfit,
    marginPercent,
    stockValueSelling,
    stockValueCost,
    stockLeftUnits,
    byPaymentMode,
    byCategory,
    byHour,
    bestSellers,
    zeroSaleProducts,
    runOutPredictions,
    topCustomers: allCustomers.slice(0, 10),
    repeatCustomerCount,
  };
}

export function exportSalesReportCsv(invoices: Invoice[]): void {
  const headers = [
    "invoice_number",
    "date",
    "customer_name",
    "customer_phone",
    "payment_mode",
    "payment_status",
    "subtotal",
    "discount_amount",
    "coupon_code",
    "final_total",
  ];
  const rows = [
    headers.join(","),
    ...invoices.map((i) =>
      [
        i.invoice_number,
        new Date(i.created_at).toISOString(),
        `"${(i.customer_name || "").replace(/"/g, '""')}"`,
        i.customer_phone || "",
        i.payment_mode,
        i.payment_status,
        i.subtotal,
        i.discount_amount,
        i.coupon_code || "",
        i.final_total,
      ].join(",")
    ),
  ];

  const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `la-isla-bonita-sales-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportMarketingContactsCsv(customers: Customer[]): void {
  const optedIn = customers.filter((c) => c.marketing_opt_in);
  const list = optedIn.length > 0 ? optedIn : customers;
  const headers = ["name", "phone", "email", "marketing_opt_in", "notes"];
  const rows = [
    headers.join(","),
    ...list.map((c) =>
      [
        `"${(c.name || "").replace(/"/g, '""')}"`,
        c.phone,
        c.email || "",
        c.marketing_opt_in,
        `"${(c.notes || "").replace(/"/g, '""')}"`,
      ].join(",")
    ),
  ];

  const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `la-isla-bonita-contacts-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportClosingReportPdf(
  metrics: DashboardMetrics,
  _settings: StallSettings,
  dateLabel: string
): void {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const rs = (n: number) =>
    `Rs.${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  doc.setFillColor(23, 89, 74);
  doc.rect(0, 0, 210, 8, "F");

  doc.setFont("times", "bold");
  doc.setFontSize(20);
  doc.setTextColor(23, 89, 74);
  doc.text("La Isla Bonita & Marcelino's — Closing Report", 16, 22);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(120, 80, 65);
  doc.text(`Period: ${dateLabel} · Generated ${new Date().toLocaleString("en-IN")}`, 16, 29);

  let y = 40;
  const rows: [string, string][] = [
    ["Total Revenue (Paid)", rs(metrics.revenue)],
    ["Total Bills", String(metrics.billCount)],
    ["Items Sold", String(metrics.itemsSold)],
    ["Average Bill Value", rs(metrics.avgBillValue)],
    ["Total Discounts Given", rs(metrics.discountsGiven)],
    ["UPI Payments", rs(metrics.byPaymentMode.UPI)],
    ["Cash Payments", rs(metrics.byPaymentMode.Cash)],
    ["Estimated Profit", rs(metrics.estimatedProfit)],
    ["Remaining Stock Units", `${metrics.stockLeftUnits} units (${rs(metrics.stockValueSelling)})`],
  ];

  doc.setFontSize(11);
  for (const [label, val] of rows) {
    doc.setTextColor(44, 24, 16);
    doc.setFont("helvetica", "normal");
    doc.text(label, 16, y);
    doc.setFont("helvetica", "bold");
    doc.text(val, 194, y, { align: "right" });
    doc.setDrawColor(235, 225, 210);
    doc.line(16, y + 2, 194, y + 2);
    y += 8;
  }

  y += 6;
  doc.setFont("times", "bold");
  doc.setFontSize(13);
  doc.setTextColor(92, 38, 31);
  doc.text("Items to Restock / Low Stock", 16, y);
  y += 7;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(44, 24, 16);
  if (metrics.runOutPredictions.length === 0) {
    doc.text("All items are well-stocked.", 16, y);
  } else {
    for (const r of metrics.runOutPredictions.slice(0, 15)) {
      doc.text(
        `• ${r.product.name} (${r.product.sku}) — ${r.product.stock_qty} left${
          r.hoursLeft !== null ? ` (~${r.hoursLeft.toFixed(1)}h left)` : ""
        }`,
        16,
        y
      );
      y += 6;
    }
  }

  doc.save(`marcelinos-closing-report-${new Date().toISOString().slice(0, 10)}.pdf`);
}
