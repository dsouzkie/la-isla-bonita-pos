export type UserRole = "admin" | "staff";
export type BrandId = "la_isla_bonita" | "marcelinos";

export interface Brand {
  id: BrandId;
  name: string;
  tagline: string;
  logo_path: string;
  is_primary: boolean;
  sort_order: number;
}

export interface ComboComponentItem {
  component_product_id: string;
  quantity: number;
}

export interface PaymentSplitEntry {
  mode: "UPI" | "Cash";
  amount: number;
}

export interface UpiAccount {
  id: string;
  label: string;
  vpa: string;
  payee_name: string;
  is_active: boolean;
  created_at: string;
}

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  can_view_stats?: boolean;
  is_active: boolean;
  created_at?: string;
}

export const PRODUCT_CATEGORIES = [
  "Cakes",
  "Candles",
  "Decor",
  "Gifts",
  "Cookies & Treats",
  "Hampers",
  "Other",
] as const;

export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number] | string;

export interface Product {
  id: string;
  sku: string;
  name: string;
  category: ProductCategory;
  brand_id?: BrandId;
  weight_size: string;
  selling_price: number;
  cost_price: number | null;
  stock_qty: number;
  reserved_pickup_stock?: number;
  is_fast_pickup?: boolean;
  low_stock_threshold: number;
  image_url: string | null;
  shelf_life_days: number | null;
  expiry_date: string | null;
  is_combo: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductInput {
  sku: string;
  name: string;
  category: ProductCategory;
  brand_id?: BrandId;
  weight_size: string;
  selling_price: number;
  cost_price: number | null;
  stock_qty?: number;
  low_stock_threshold: number;
  image_url?: string | null;
  shelf_life_days?: number | null;
  expiry_date?: string | null;
  is_combo?: boolean;
  combo_components?: ComboComponentItem[];
}

export type LabelLayoutId =
  | "a4_24"
  | "a4_36"
  | "a4_65"
  | "thermal_50x25"
  | "thermal_40x30";

export interface LabelLayoutConfig {
  id: LabelLayoutId;
  name: string;
  shortName: string;
  kind: "a4" | "thermal";
  description: string;
  pageWidthMm: number;
  pageHeightMm: number;
  cols: number;
  rows: number;
  labelWidthMm: number;
  labelHeightMm: number;
  marginTopMm: number;
  marginLeftMm: number;
  gapXMm: number;
  gapYMm: number;
  perSheet: number;
}

export interface LabelPrintItem {
  product: Product;
  quantity: number;
}

export interface StallSettings {
  id: number;
  stall_name: string;
  tagline: string;
  stall_address: string;
  stall_phone: string;
  stall_email: string;
  owner_email: string;
  invoice_prefix: string;
  invoice_footer: string;
  gstin: string;
  enable_tax: boolean;
  default_tax_rate: number;
  upi_vpa: string;
  upi_payee_name: string;
  default_low_stock_threshold: number;
  staff_max_discount_percent: number;
  discount_stacking: "best_of" | "stack";
  default_label_layout: LabelLayoutId;
}

export type CouponType =
  | "percent"
  | "flat"
  | "buy_x_get_y"
  | "min_order_percent";

export interface Coupon {
  id: string;
  code: string;
  description: string;
  discount_type: CouponType;
  discount_value: number;
  min_order_amount: number;
  buy_qty: number | null;
  get_qty: number | null;
  max_uses: number | null;
  current_uses: number;
  per_customer_limit: number | null;
  expires_at: string | null;
  is_active: boolean;
  created_at: string;
}

export type PaymentMode = "UPI" | "Cash" | "Split";
export type StoredPaymentMode = PaymentMode | "Card";
export type PaymentStatus = "paid" | "voided" | "refunded";
export type DiscountType = "none" | "percent" | "flat";

export interface Customer {
  id: string;
  phone: string;
  name: string;
  email: string;
  default_discount_type: DiscountType;
  default_discount_value: number;
  marketing_opt_in: boolean;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface CartItem {
  productId: string;
  sku: string;
  name: string;
  weight_size: string;
  unit_price: number;
  quantity: number;
  item_discount_amount: number;
}

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  product_id: string;
  brand_id?: BrandId;
  product_name: string;
  sku: string;
  weight_size: string;
  unit_price: number;
  cost_price: number | null;
  quantity: number;
  item_discount_amount: number;
  allocated_discount?: number;
  net_amount?: number;
  line_total: number;
}

export interface Invoice {
  id: string;
  invoice_number: string;
  payment_ref?: string | null;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  is_walk_in: boolean;
  is_quick_pay: boolean;
  subtotal: number;
  discount_amount: number;
  discount_reason: string | null;
  coupon_id: string | null;
  coupon_code: string | null;
  discount_approved_by: string | null;
  tax_amount: number;
  tax_rate: number;
  final_total: number;
  payment_mode: StoredPaymentMode;
  payment_status: PaymentStatus;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  items?: InvoiceItem[];
}

export interface StockMovement {
  id: string;
  product_id: string;
  movement_type:
    | "sale"
    | "restock"
    | "void_restore"
    | "damaged"
    | "wastage"
    | "gift"
    | "sample"
    | "correction"
    | "stock_count"
    | "combo_deduction";
  quantity_change: number;
  quantity_before: number;
  quantity_after: number;
  reason: string | null;
  reference_id: string | null;
  performed_by: string | null;
  created_at: string;
}

export interface CompleteSaleInput {
  items: {
    product_id: string;
    quantity: number;
    item_discount_amount: number;
  }[];
  payment_mode: PaymentMode;
  payments?: PaymentSplitEntry[];
  upi_account_id?: string | null;
  customer_id?: string | null;
  customer_name?: string;
  customer_phone?: string;
  customer_email?: string;
  is_walk_in: boolean;
  discount_amount?: number;
  discount_reason?: string | null;
  coupon_id?: string | null;
  coupon_code?: string | null;
  discount_approved_by?: string | null;
  approval_id?: string | null;
  apply_customer_default?: boolean;
  expected_total?: number;
  payment_ref?: string | null;
  client_offline_id?: string;
  notes?: string | null;
  performed_by?: string | null;
}

export interface CompleteSaleResult {
  invoice: Invoice;
  offlineQueued?: boolean;
  receiptReloadFailed?: boolean;
}
