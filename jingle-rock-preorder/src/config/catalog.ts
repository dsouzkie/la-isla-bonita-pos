export interface SizeVariant {
  sku: string;
  sizeLabel: string;
  shortSize: string;
  originalPrice: number;
  image: string;
}

export interface CakeProduct {
  id: "plum" | "wine";
  name: string;
  subLabel: string;
  alcoholLabel: string;
  description: string;
  highlights: string[];
  images: string[];
  variants: SizeVariant[];
}

export const CAKES_CATALOG: CakeProduct[] = [
  {
    id: "plum",
    name: "Marcelino's Signature Rich Rum Plum Cake",
    subLabel:
      "Traditional Rum-Soaked Fruits • Whisper of Aromatic Spice • Hint of Coffee",
    alcoholLabel: "Contains alcohol (rum)",
    description:
      "Crafted from a cherished family recipe, Marcelino's Signature Rich Rum Plum Cake is a dense, velvety celebration bake steeped in warmth and heritage. Imagine a burst of fruity richness, a whisper of aromatic spice, a subtle hint of coffee, and the soul-warming depth of rum-soaked dry fruits, all wrapped up in a little Christmas magic! Warm, deeply flavorful, and perfectly aged, each bite brings you the cozy tradition of a true old-school holiday.",
    highlights: [
      "Made from our vintage family recipe",
      "Slow-soaked in rum with a subtle hint of coffee for a smoother, richer flavor",
      "Packed with spiced fruits and nuts in a dense, dark mahogany crumb",
      "Available in 250g (rectangular loaf/slice), 500g and 1kg circular sizes",
      "Contains alcohol (rum) and a whisper of coffee",
    ],
    images: [
      "/images/plum-500.jpg",
      "/images/plum-1kg.jpg",
      "/images/plum-250.jpg",
    ],
    variants: [
      {
        sku: "PLUM-250",
        sizeLabel: "250g (rectangular loaf/slice)",
        shortSize: "250g",
        originalPrice: 390,
        image: "/images/plum-250.jpg",
      },
      {
        sku: "PLUM-500",
        sizeLabel: "500g (circular)",
        shortSize: "500g",
        originalPrice: 760,
        image: "/images/plum-500.jpg",
      },
      {
        sku: "PLUM-1KG",
        sizeLabel: "1kg (circular)",
        shortSize: "1kg",
        originalPrice: 1495,
        image: "/images/plum-1kg.jpg",
      },
    ],
  },
  {
    id: "wine",
    name: "Marcelino's Royal Velvet Wine Cake",
    subLabel:
      "Traditional Wine-Soaked Fruits • Bursting with Luscious Raisins & Deep Flavors",
    alcoholLabel: "Contains alcohol (wine)",
    description:
      "Dark, Decadent & Bursting with Goodness! 🍷❤️ Packed with luscious black raisins and soaked in rich wine, this gorgeous dark cake is all about deep flavors, fruity richness, and melt-in-your-mouth indulgence. Bold in color, rich in flavor, and unforgettable in every bite, our Royal Velvet Wine Cake is the ultimate festive centerpiece: intense, velvety, and naturally sweetened by wine-matured fruits.",
    highlights: [
      "Rich, blackish, dense crumb loaded with luscious wine-soaked black raisins",
      "Unbelievably moist with a melt-in-your-mouth texture",
      "A bold, deep-flavored holiday favorite",
      "Available in 250g (rectangular loaf/slice), 500g and 1kg circular sizes",
      "Contains alcohol (wine)",
    ],
    images: [
      "/images/wine-500.jpg",
      "/images/wine-1kg.jpg",
      "/images/wine-250.jpg",
    ],
    variants: [
      {
        sku: "WINE-250",
        sizeLabel: "250g (rectangular loaf/slice)",
        shortSize: "250g",
        originalPrice: 285,
        image: "/images/wine-250.jpg",
      },
      {
        sku: "WINE-500",
        sizeLabel: "500g (circular)",
        shortSize: "500g",
        originalPrice: 525,
        image: "/images/wine-500.jpg",
      },
      {
        sku: "WINE-1KG",
        sizeLabel: "1kg (circular)",
        shortSize: "1kg",
        originalPrice: 950,
        image: "/images/wine-1kg.jpg",
      },
    ],
  },
];

export const ALL_VARIANTS = CAKES_CATALOG.flatMap((cake) =>
  cake.variants.map((v) => ({
    ...v,
    cakeId: cake.id,
    cakeName: cake.name,
  }))
);

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function formatINR(n: number): string {
  const hasDecimals = Math.abs(n - Math.round(n)) > 0.001;
  return `₹${n.toLocaleString("en-IN", {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

export function calculatePricing(
  subtotal: number,
  discountPercent: number,
  advancePercent: number
) {
  const sub = round2(subtotal);
  const discount = round2(sub * (discountPercent / 100));
  const total = round2(sub - discount);
  const advance = Math.ceil(total * (advancePercent / 100));
  const balance = round2(total - advance);
  return { subtotal: sub, discount, total, advance, balance };
}

export function buildUpiLink(params: {
  upiId: string;
  payeeName: string;
  amount: number;
  orderId: string;
}): string {
  // Plain personal UPI QR (without am=) so GPay/PhonePe/Paytm never trigger
  // NPCI's pre-filled-amount "UPI limit exceeded" anti-fraud block on Gallery scans.
  const qs = new URLSearchParams({
    pa: params.upiId.trim(),
    pn: params.payeeName.trim() || "La Isla Bonita",
    cu: "INR",
  });
  return `upi://pay?${qs.toString()}`;
}
