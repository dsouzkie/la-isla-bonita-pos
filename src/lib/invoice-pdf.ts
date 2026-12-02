"use client";

import { jsPDF } from "jspdf";
import { formatINR } from "@/lib/sku";
import type { Invoice, StallSettings } from "@/types/database";

interface LoadedLogo {
  dataUrl: string;
  aspect: number;
}

const logoCache = new Map<string, LoadedLogo | null>();

async function loadBrandLogo(path: string): Promise<LoadedLogo | null> {
  if (logoCache.has(path)) return logoCache.get(path) ?? null;
  try {
    const res = await fetch(path);
    if (!res.ok) {
      logoCache.set(path, null);
      return null;
    }
    const blob = await res.blob();
    const dataUrl = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () =>
        resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
    if (!dataUrl) {
      logoCache.set(path, null);
      return null;
    }
    const aspect = await new Promise<number>((resolve) => {
      const img = new Image();
      img.onload = () =>
        resolve(img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1);
      img.onerror = () => resolve(1);
      img.src = dataUrl;
    });
    const loaded = { dataUrl, aspect };
    logoCache.set(path, loaded);
    return loaded;
  } catch {
    logoCache.set(path, null);
    return null;
  }
}

export const SECONDARY_BRAND_SCALE = 0.6;

export interface BrandMetaEntry {
  name: string;
  logoPath: string;
  scriptLine: string;
  footerLine: string;
  colorRGB: [number, number, number];
  colorHex: string;
}

export const BRAND_META: Record<"la_isla_bonita" | "marcelinos", BrandMetaEntry> = {
  la_isla_bonita: {
    name: "La Isla Bonita",
    logoPath: "/assets/brands/la-isla-bonita.png",
    scriptLine: "Cakes & Gifts",
    footerLine: "Thank you for visiting La Isla Bonita!",
    colorRGB: [23, 89, 74],
    colorHex: "#17594A",
  },
  marcelinos: {
    name: "Marcelino's",
    logoPath: "/assets/brands/marcelinos.png",
    scriptLine: "A Dad's Love in Every Bite",
    footerLine: "Thank you for visiting Marcelino's!",
    colorRGB: [92, 38, 31],
    colorHex: "#5C261F",
  },
};

export const DUAL_BRAND_FOOTER =
  "Thank you for visiting La Isla Bonita & Marcelino's!";

export function getInvoiceBrands(invoice: Invoice): {
  hasLib: boolean;
  hasMrc: boolean;
} {
  const items = invoice.items ?? [];
  if (items.length > 0) {
    let hasLib = false;
    let hasMrc = false;
    for (const item of items) {
      if (item.brand_id === "marcelinos") {
        hasMrc = true;
      } else {
        hasLib = true;
      }
    }
    return { hasLib, hasMrc };
  }

  // Quick pay or itemless invoice: use quick_pay_brand_id
  const qpBrand = (
    invoice as Invoice & { quick_pay_brand_id?: string | null }
  ).quick_pay_brand_id;
  if (qpBrand === "marcelinos") {
    return { hasLib: false, hasMrc: true };
  }
  return { hasLib: true, hasMrc: false };
}

function getBrandFooter(hasMrc: boolean): string {
  return hasMrc ? DUAL_BRAND_FOOTER : BRAND_META.la_isla_bonita.footerLine;
}

function moneyPdf(amount: number): string {
  return `Rs.${amount.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export async function buildInvoicePdfDoc(
  invoice: Invoice,
  settings: StallSettings
): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const { hasMrc } = getInvoiceBrands(invoice);
  // La Isla Bonita is always primary; if Marcelino's is present (Marcelino's-only OR mixed), show both
  const showDual = hasMrc;
  const primaryMeta = BRAND_META.la_isla_bonita;

  const [libLogo, mrcLogo] = await Promise.all([
    loadBrandLogo(BRAND_META.la_isla_bonita.logoPath),
    showDual
      ? loadBrandLogo(BRAND_META.marcelinos.logoPath)
      : Promise.resolve(null),
  ]);

  const pageW = 210;
  const margin = 16;
  let y = 16;

  // Brand top band
  doc.setFillColor(...primaryMeta.colorRGB);
  doc.rect(0, 0, pageW, 6, "F");

  // Brand Logos (La Isla Bonita primary; + Marcelino's at 60% scale whenever any Marcelino's item is present)
  let textX = margin;
  const primaryLogoH = 26;
  const secondaryLogoH = Number((primaryLogoH * SECONDARY_BRAND_SCALE).toFixed(1));

  if (libLogo) {
    const libW = primaryLogoH * libLogo.aspect;
    doc.addImage(libLogo.dataUrl, "PNG", margin, y, libW, primaryLogoH);
    textX = margin + libW + 4;
  }
  if (showDual && mrcLogo) {
    const mrcW = secondaryLogoH * mrcLogo.aspect;
    const mrcX = textX;
    doc.addImage(
      mrcLogo.dataUrl,
      "PNG",
      mrcX,
      y + (primaryLogoH - secondaryLogoH) / 2,
      mrcW,
      secondaryLogoH
    );
    textX = mrcX + mrcW + 5;
  } else {
    textX += 1;
  }

  // Brand Heading + Script/Tagline (never uses settings.stall_name)
  const primaryTitlePt = 20;
  const primaryScriptPt = 9.5;
  const secondaryTitlePt = Number((primaryTitlePt * SECONDARY_BRAND_SCALE).toFixed(1));
  const secondaryScriptPt = 7.5;

  doc.setFont("times", "bold");
  doc.setFontSize(primaryTitlePt);
  doc.setTextColor(...primaryMeta.colorRGB);
  doc.text(primaryMeta.name, textX, y + 8);

  doc.setFont("helvetica", "italic");
  doc.setFontSize(primaryScriptPt);
  doc.setTextColor(200, 85, 73);
  doc.text(primaryMeta.scriptLine, textX, y + 13.5);

  let infoY = y + 19.5;
  if (showDual) {
    doc.setFont("times", "bold");
    doc.setFontSize(secondaryTitlePt);
    doc.setTextColor(...BRAND_META.marcelinos.colorRGB);
    doc.text(BRAND_META.marcelinos.name, textX, y + 19);

    doc.setFont("helvetica", "italic");
    doc.setFontSize(secondaryScriptPt);
    doc.setTextColor(125, 70, 62);
    doc.text(BRAND_META.marcelinos.scriptLine, textX, y + 23);
    infoY = y + 27.5;
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(55, 65, 60);
  if (settings.stall_address) {
    doc.text(settings.stall_address, textX, infoY);
    infoY += 4.2;
  }
  const contactParts = [settings.stall_phone, settings.stall_email].filter(
    Boolean
  );
  if (contactParts.length > 0) {
    doc.text(contactParts.join(" · "), textX, infoY);
  }

  // Invoice Metadata (Right aligned)
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.setTextColor(30, 36, 33);
  doc.text("INVOICE", pageW - margin, y + 7, { align: "right" });

  doc.setFont("courier", "bold");
  doc.setFontSize(11);
  doc.setTextColor(200, 85, 73);
  doc.text(invoice.invoice_number, pageW - margin, y + 13.5, {
    align: "right",
  });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(55, 65, 60);
  const dateStr = new Date(invoice.created_at).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });
  doc.text(`Date: ${dateStr}`, pageW - margin, y + 19.5, { align: "right" });
  doc.text(`Payment: ${invoice.payment_mode}`, pageW - margin, y + 24.5, {
    align: "right",
  });
  if (invoice.payment_ref) {
    doc.setFontSize(8);
    doc.text(`Ref: ${invoice.payment_ref}`, pageW - margin, y + 29, {
      align: "right",
    });
    doc.setFontSize(9);
  }
  if (invoice.payment_status !== "paid") {
    doc.setFont("helvetica", "bold");
    doc.setTextColor(180, 20, 20);
    doc.text(
      `STATUS: ${invoice.payment_status.toUpperCase()}`,
      pageW - margin,
      y + 34,
      { align: "right" }
    );
  }

  y += 37;

  // Divider
  doc.setDrawColor(229, 217, 200);
  doc.setLineWidth(0.4);
  doc.line(margin, y, pageW - margin, y);
  y += 7;

  // Customer Block
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(23, 89, 74);
  doc.text("BILLED TO", margin, y);
  y += 5;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(30, 36, 33);
  doc.text(
    invoice.is_walk_in
      ? "Walk-in Customer"
      : invoice.customer_name || "Customer",
    margin,
    y
  );
  y += 5;
  if (!invoice.is_walk_in && invoice.customer_phone) {
    doc.setFontSize(9);
    doc.text(`Phone: ${invoice.customer_phone}`, margin, y);
    y += 4.5;
  }
  if (!invoice.is_walk_in && invoice.customer_email) {
    doc.setFontSize(9);
    doc.text(`Email: ${invoice.customer_email}`, margin, y);
    y += 4.5;
  }

  y += 5;

  // Table Header
  doc.setFillColor(244, 236, 224);
  doc.rect(margin, y, pageW - margin * 2, 8, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(23, 89, 74);
  doc.text("Item", margin + 2, y + 5.5);
  doc.text("Qty", margin + 106, y + 5.5, { align: "right" });
  doc.text("Rate", margin + 138, y + 5.5, { align: "right" });
  doc.text("Amount", pageW - margin - 2, y + 5.5, { align: "right" });
  y += 11;

  // Line Items
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(30, 36, 33);

  if (invoice.is_quick_pay || !invoice.items || invoice.items.length === 0) {
    doc.text(invoice.notes || "Quick Pay Stall Purchase", margin + 2, y);
    doc.text("1", margin + 106, y, { align: "right" });
    doc.text(moneyPdf(invoice.subtotal), margin + 138, y, { align: "right" });
    doc.text(moneyPdf(invoice.subtotal), pageW - margin - 2, y, {
      align: "right",
    });
    y += 7;
  } else {
    const mrcItems = invoice.items.filter((i) => i.brand_id === "marcelinos");
    const libItems = invoice.items.filter((i) => i.brand_id !== "marcelinos");
    const showGroups = mrcItems.length > 0 && libItems.length > 0;

    const renderGroup = (
      title: string | null,
      groupItems: typeof invoice.items
    ) => {
      if (!groupItems || groupItems.length === 0) return;
      if (title) {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(23, 89, 74);
        doc.text(title, margin + 2, y);
        y += 5;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9.5);
        doc.setTextColor(30, 36, 33);
      }
      for (const item of groupItems) {
        const label = item.weight_size
          ? `${item.product_name} (${item.weight_size})`
          : item.product_name;
        doc.text(label.slice(0, 46), margin + 2, y);
        doc.text(String(item.quantity), margin + 106, y, { align: "right" });
        doc.text(moneyPdf(item.unit_price), margin + 138, y, {
          align: "right",
        });
        doc.text(moneyPdf(item.line_total), pageW - margin - 2, y, {
          align: "right",
        });
        y += 6.5;

        if (item.item_discount_amount > 0) {
          doc.setFontSize(8);
          doc.setTextColor(38, 115, 84);
          doc.text(
            `   Item discount: -${moneyPdf(item.item_discount_amount)}`,
            margin + 2,
            y - 2
          );
          doc.setFontSize(9.5);
          doc.setTextColor(30, 36, 33);
          y += 3.5;
        }

        doc.setDrawColor(240, 232, 220);
        doc.line(margin, y - 2, pageW - margin, y - 2);
      }
    };

    if (showGroups) {
      renderGroup("La Isla Bonita", libItems);
      y += 2;
      renderGroup("Marcelino's", mrcItems);
    } else {
      renderGroup(null, invoice.items);
    }
  }

  y += 5;

  // Totals Box (Zero tax — Rule 11)
  const totalsX = pageW - margin - 72;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(55, 65, 60);
  doc.text("Subtotal", totalsX, y);
  doc.text(moneyPdf(invoice.subtotal), pageW - margin - 2, y, {
    align: "right",
  });
  y += 6;

  if (invoice.discount_amount > 0) {
    doc.setTextColor(38, 115, 84);
    const discLabel = invoice.coupon_code
      ? `Discount (${invoice.coupon_code})`
      : "Discount";
    doc.text(discLabel, totalsX, y);
    doc.text(`-${moneyPdf(invoice.discount_amount)}`, pageW - margin - 2, y, {
      align: "right",
    });
    y += 5.5;
    if (invoice.discount_reason) {
      doc.setFontSize(8);
      doc.text(invoice.discount_reason.slice(0, 42), totalsX, y);
      doc.setFontSize(10);
      y += 5;
    }
  }

  doc.setDrawColor(23, 89, 74);
  doc.setLineWidth(0.5);
  doc.line(totalsX, y - 1, pageW - margin, y - 1);
  y += 6;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(200, 85, 73);
  doc.text("TOTAL", totalsX, y);
  doc.text(moneyPdf(invoice.final_total), pageW - margin - 2, y, {
    align: "right",
  });

  if (invoice.notes) {
    y += 12;
    doc.setFont("helvetica", "italic");
    doc.setFontSize(9);
    doc.setTextColor(80, 85, 82);
    doc.text(`Note: ${invoice.notes}`, margin, y);
  }

  // Footer
  const footerY = 276;
  doc.setDrawColor(229, 217, 200);
  doc.line(margin, footerY - 6, pageW - margin, footerY - 6);
  doc.setFont("times", "italic");
  doc.setFontSize(10.5);
  doc.setTextColor(...primaryMeta.colorRGB);
  doc.text(getBrandFooter(hasMrc), pageW / 2, footerY, {
    align: "center",
  });

  return doc;
}

export async function downloadInvoicePdf(
  invoice: Invoice,
  settings: StallSettings
): Promise<void> {
  const doc = await buildInvoicePdfDoc(invoice, settings);
  doc.save(`${invoice.invoice_number}.pdf`);
}

export async function generateInvoicePdfBase64(
  invoice: Invoice,
  settings: StallSettings
): Promise<string> {
  const doc = await buildInvoicePdfDoc(invoice, settings);
  const dataUri = doc.output("datauristring");
  const idx = dataUri.indexOf("base64,");
  return idx >= 0 ? dataUri.slice(idx + 7) : dataUri;
}

export function buildWhatsAppShareUrl(
  invoice: Invoice,
  _settings: StallSettings
): string {
  const { hasLib, hasMrc } = getInvoiceBrands(invoice);
  const showDual = hasMrc;
  const hasBothGroups = hasLib && hasMrc;
  const primaryMeta = BRAND_META.la_isla_bonita;

  const lines: string[] = [
    `*${primaryMeta.name}*`,
    `_${primaryMeta.scriptLine}_`,
    ...(showDual
      ? [`${BRAND_META.marcelinos.name} · _${BRAND_META.marcelinos.scriptLine}_`]
      : []),
    `Invoice: *${invoice.invoice_number}*`,
    `Date: ${new Date(invoice.created_at).toLocaleString("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Kolkata",
    })}`,
    "",
  ];

  if (invoice.items && invoice.items.length > 0) {
    if (hasBothGroups) {
      const libItems = invoice.items.filter((i) => i.brand_id !== "marcelinos");
      const mrcItems = invoice.items.filter((i) => i.brand_id === "marcelinos");
      lines.push(`*${BRAND_META.la_isla_bonita.name}*`);
      for (const item of libItems) {
        lines.push(
          `• ${item.product_name}${item.weight_size ? ` (${item.weight_size})` : ""} × ${item.quantity} = ${formatINR(item.line_total)}`
        );
      }
      lines.push("");
      lines.push(`${BRAND_META.marcelinos.name}`);
      for (const item of mrcItems) {
        lines.push(
          `• ${item.product_name}${item.weight_size ? ` (${item.weight_size})` : ""} × ${item.quantity} = ${formatINR(item.line_total)}`
        );
      }
    } else {
      for (const item of invoice.items) {
        lines.push(
          `• ${item.product_name}${item.weight_size ? ` (${item.weight_size})` : ""} × ${item.quantity} = ${formatINR(item.line_total)}`
        );
      }
    }
  } else {
    lines.push(
      `• ${invoice.notes || "Quick Pay"} = ${formatINR(invoice.final_total)}`
    );
  }

  lines.push("");
  if (invoice.discount_amount > 0) {
    lines.push(`Subtotal: ${formatINR(invoice.subtotal)}`);
    lines.push(`Discount: -${formatINR(invoice.discount_amount)}`);
  }
  lines.push(
    `*Total Paid (${invoice.payment_mode}): ${formatINR(invoice.final_total)}*`
  );
  lines.push("");
  lines.push(getBrandFooter(hasMrc));

  const text = encodeURIComponent(lines.join("\n"));
  const digits = (invoice.customer_phone || "").replace(/\D/g, "");
  if (digits.length === 10) {
    return `https://wa.me/91${digits}?text=${text}`;
  }
  if (digits.length > 10) {
    return `https://wa.me/${digits}?text=${text}`;
  }
  return `https://wa.me/?text=${text}`;
}

/** 80mm thermal receipt print window (La Isla primary; + Marcelino's at 60% whenever any Marcelino's item is present) */
export function printThermalReceipt(
  invoice: Invoice,
  settings: StallSettings
): void {
  const win = window.open("", "_blank", "width=340,height=640");
  if (!win) return;

  const { hasLib, hasMrc } = getInvoiceBrands(invoice);
  const showDual = hasMrc;
  const hasBothGroups = hasLib && hasMrc;
  const primaryMeta = BRAND_META.la_isla_bonita;

  const primaryLogoPx = 54;
  const secondaryLogoPx = Math.round(primaryLogoPx * SECONDARY_BRAND_SCALE);
  const primaryNamePx = 15;
  const secondaryNamePx = Math.round(primaryNamePx * SECONDARY_BRAND_SCALE);
  const primaryScriptPx = 10;
  const secondaryScriptPx = Math.max(8, Math.round(primaryScriptPx * SECONDARY_BRAND_SCALE));

  const logosHtml = showDual
    ? `<div style="display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:4px;">
         <img src="${window.location.origin}${BRAND_META.la_isla_bonita.logoPath}" style="width:${primaryLogoPx}px;height:${primaryLogoPx}px;object-fit:contain;" />
         <img src="${window.location.origin}${BRAND_META.marcelinos.logoPath}" style="width:${secondaryLogoPx}px;height:${secondaryLogoPx}px;object-fit:contain;" />
       </div>`
    : `<img src="${window.location.origin}${primaryMeta.logoPath}" style="width:${primaryLogoPx}px;height:${primaryLogoPx}px;object-fit:contain;margin-bottom:4px;" />`;

  const headingHtml = showDual
    ? `<div class="bold" style="font-size:${primaryNamePx}px;">${BRAND_META.la_isla_bonita.name}</div>
       <div style="font-size:${primaryScriptPx}px;">${BRAND_META.la_isla_bonita.scriptLine}</div>
       <div class="bold" style="font-size:${secondaryNamePx}px;margin-top:2px;">${BRAND_META.marcelinos.name}</div>
       <div style="font-size:${secondaryScriptPx}px;">${BRAND_META.marcelinos.scriptLine}</div>`
    : `<div class="bold" style="font-size:${primaryNamePx}px;">${primaryMeta.name}</div>
       <div style="font-size:${primaryScriptPx}px;">${primaryMeta.scriptLine}</div>`;

  const renderRows = (list: NonNullable<Invoice["items"]>) =>
    list
      .map(
        (i) => `
          <tr>
            <td style="padding:3px 0;">${i.product_name}${i.weight_size ? ` (${i.weight_size})` : ""}<br/><small>${i.quantity} × ${formatINR(i.unit_price)}</small></td>
            <td style="text-align:right;vertical-align:top;padding:3px 0;">${formatINR(i.line_total)}</td>
          </tr>`
      )
      .join("");

  let itemsHtml: string;
  if (invoice.items && invoice.items.length > 0) {
    if (hasBothGroups) {
      const libItems = invoice.items.filter((i) => i.brand_id !== "marcelinos");
      const mrcItems = invoice.items.filter((i) => i.brand_id === "marcelinos");
      itemsHtml = `
        <tr><td colspan="2" class="bold" style="padding:4px 0 2px;font-size:11px;">${BRAND_META.la_isla_bonita.name}</td></tr>
        ${renderRows(libItems)}
        <tr><td colspan="2" class="bold" style="padding:6px 0 2px;font-size:10px;">${BRAND_META.marcelinos.name}</td></tr>
        ${renderRows(mrcItems)}
      `;
    } else {
      itemsHtml = renderRows(invoice.items);
    }
  } else {
    itemsHtml = `<tr><td style="padding:3px 0;">${invoice.notes || "Quick Pay"}</td><td style="text-align:right;">${formatINR(invoice.final_total)}</td></tr>`;
  }

  win.document.write(`<!doctype html>
<html>
<head>
  <title>${invoice.invoice_number}</title>
  <style>
    @page { size: 80mm auto; margin: 2mm; }
    body { font-family: monospace; width: 74mm; margin: 0 auto; font-size: 12px; color: #111; }
    .center { text-align: center; }
    .hr { border-top: 1px dashed #333; margin: 6px 0; }
    table { width: 100%; border-collapse: collapse; }
    .bold { font-weight: bold; }
  </style>
</head>
<body>
  <div class="center">
    ${logosHtml}
    ${headingHtml}
    ${settings.stall_address ? `<div style="font-size:10px;margin-top:2px;">${settings.stall_address}</div>` : ""}
  </div>
  <div class="hr"></div>
  <div>Inv: <span class="bold">${invoice.invoice_number}</span></div>
  ${invoice.payment_ref ? `<div>Ref: ${invoice.payment_ref}</div>` : ""}
  <div>Date: ${new Date(invoice.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</div>
  <div>Customer: ${invoice.is_walk_in ? "Walk-in" : invoice.customer_name || "Customer"}</div>
  <div>Payment: ${invoice.payment_mode} (${invoice.payment_status.toUpperCase()})</div>
  <div class="hr"></div>
  <table>${itemsHtml}</table>
  <div class="hr"></div>
  <table>
    <tr><td>Subtotal</td><td style="text-align:right;">${formatINR(invoice.subtotal)}</td></tr>
    ${invoice.discount_amount > 0 ? `<tr><td>Discount</td><td style="text-align:right;">-${formatINR(invoice.discount_amount)}</td></tr>` : ""}
    <tr class="bold" style="font-size:14px;"><td>TOTAL</td><td style="text-align:right;">${formatINR(invoice.final_total)}</td></tr>
  </table>
  <div class="hr"></div>
  <div class="center" style="font-size:11px;margin-top:6px;">
    ${getBrandFooter(hasMrc)}
  </div>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`);
  win.document.close();
}
