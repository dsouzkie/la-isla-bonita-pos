"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Search,
  Plus,
  Minus,
  Trash2,
  Undo2,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
  PlusCircle,
  Receipt,
  StickyNote,
  Zap,
  FileDown,
  Printer,
  Share2,
  Mail,
  UserCheck,
  Phone,
  User,
  Tag,
  Percent,
  Lock,
  Smartphone,
  Banknote,
  Split,
  ShieldCheck,
  Monitor,
} from "lucide-react";
import {
  BarcodeScanner,
  playScanBeep,
  useUsbBarcodeScanner,
} from "@/components/pos/BarcodeScanner";
import { UpiQrCard } from "@/components/pos/UpiQrCard";
import { PickupTab } from "@/components/pos/PickupTab";
import { ProductFormModal } from "@/components/products/ProductFormModal";
import { useAuth } from "@/lib/auth/auth-context";
import {
  adminToggleFastPickup,
  createProduct,
  listProducts,
  resolveProductBrand,
} from "@/lib/repositories/products";
import {
  completeSale,
  reservePaymentRef,
} from "@/lib/repositories/sales";
import {
  findCustomerByPhone,
  normalizePhone,
} from "@/lib/repositories/customers";
import { findCouponByCode, listCoupons } from "@/lib/repositories/coupons";
import {
  approveWithPin,
  DEFAULT_SETTINGS,
  getSettings,
} from "@/lib/repositories/settings";
import {
  getActiveUpiAccount,
  listUpiAccounts,
  setActiveUpiAccount,
} from "@/lib/repositories/upi";
import {
  extractFirstName,
  getPairedDisplay,
  pairWithDisplayCode,
  pushDisplayState,
  setPairedDisplay,
  type DisplaySession,
} from "@/lib/realtime/display";
import {
  markPendingOrderCancelled,
  markPendingOrderCompleted,
  upsertOpenPendingOrder,
} from "@/lib/repositories/pending-orders";
import { getActiveEvent } from "@/lib/repositories/events";
import {
  getActiveDealForProduct,
  listPriceRules,
  type PriceRule,
} from "@/lib/repositories/deals";
import { sendAndTrackInvoiceEmail } from "@/lib/repositories/invoices";
import {
  buildWhatsAppShareUrl,
  downloadInvoicePdf,
  printThermalReceipt,
} from "@/lib/invoice-pdf";
import {
  getSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import { evaluateCoupon } from "@/lib/discounts";
import { computeTotals, isValidVpa, round2 } from "@/lib/totals";
import { formatINR } from "@/lib/sku";
import type {
  BrandId,
  CartItem,
  Coupon,
  Customer,
  Invoice,
  PaymentMode,
  PaymentSplitEntry,
  Product,
  ProductInput,
  StallSettings,
  UpiAccount,
} from "@/types/database";

const ORDER_STORAGE_KEY = "lib_pos_order_v2";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type WizardStep = 1 | 2 | 3 | 4;

interface PersistedOrder {
  orderId: string;
  step: WizardStep;
  items: CartItem[];
  notes: string;
  isWalkIn: boolean;
  phone: string;
  name: string;
  email: string;
  emailConfirmed: boolean;
  applyCustomerDefault: boolean;
  couponInput: string;
  manualMode: "flat" | "percent";
  manualValue: string;
  manualReason: string;
  paymentMode: PaymentMode;
  paymentRef: string;
  pendingOrderId: string | null;
}

function createFreshOrder(): PersistedOrder {
  return {
    orderId:
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `ord-${Date.now()}`,
    step: 1,
    items: [],
    notes: "",
    isWalkIn: false,
    phone: "",
    name: "",
    email: "",
    emailConfirmed: false,
    applyCustomerDefault: true,
    couponInput: "",
    manualMode: "flat",
    manualValue: "",
    manualReason: "",
    paymentMode: "UPI",
    paymentRef: "",
    pendingOrderId: null,
  };
}

type BannerState =
  | { type: "success"; message: string }
  | { type: "warning"; message: string }
  | { type: "unknown"; code: string }
  | null;

export function BillingWizard({
  initialPickupQuery = "",
  initialMode,
}: {
  initialPickupQuery?: string;
  initialMode?: "scan" | "fast" | "pickup";
}) {
  const { user, isAdmin } = useAuth();

  // Top POS mode switch: Scan | Fast Orders | Pickup
  const [posMode, setPosMode] = useState<"scan" | "fast" | "pickup">(
    initialMode ?? (initialPickupQuery ? "pickup" : "scan")
  );
  const [manageFastOpen, setManageFastOpen] = useState(false);
  const [fastBusyId, setFastBusyId] = useState<string | null>(null);

  // Live catalog, settings, UPI, coupons
  const [products, setProducts] = useState<Product[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [settings, setSettings] = useState<StallSettings>(DEFAULT_SETTINGS);
  const [activeUpi, setActiveUpi] = useState<UpiAccount | null>(null);
  const [upiAccounts, setUpiAccounts] = useState<UpiAccount[]>([]);
  const [switchingUpi, setSwitchingUpi] = useState(false);
  const [activeCoupons, setActiveCoupons] = useState<Coupon[]>([]);
  const [priceRules, setPriceRules] = useState<PriceRule[]>([]);

  // Phase 5: Paired Customer Display state
  const [pairedDisplay, setPairedDisplayState] = useState<DisplaySession | null>(
    null
  );
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [pairCodeInput, setPairCodeInput] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  // Persisted 4-step order state (lib_pos_order_v2)
  const [order, setOrder] = useState<PersistedOrder>(createFreshOrder);
  const [hydrated, setHydrated] = useState(false);

  // Ephemeral UI state
  const [search, setSearch] = useState("");
  const [step2Search, setStep2Search] = useState("");
  const [showStep2Add, setShowStep2Add] = useState(false);
  const [banner, setBanner] = useState<BannerState>(null);
  const [lastScannedProductId, setLastScannedProductId] = useState<string | null>(
    null
  );

  // Customer & Coupon runtime state
  const [matchedCustomer, setMatchedCustomer] = useState<Customer | null>(null);
  const [lookingUpCust, setLookingUpCust] = useState(false);
  const [appliedCoupon, setAppliedCoupon] = useState<Coupon | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);

  // Server-side Admin PIN approval state
  const [adminPinInput, setAdminPinInput] = useState("");
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [approvedMaxPercent, setApprovedMaxPercent] = useState<number>(0);
  const [verifyingPin, setVerifyingPin] = useState(false);

  // Step 4 payment helpers (Cash change + Split payment)
  const [cashTendered, setCashTendered] = useState<string>("");
  const [liveQrImageUrl, setLiveQrImageUrl] = useState<string | null>(null);
  const [splitUpiInput, setSplitUpiInput] = useState<string>("");
  const [splitUpiTicked, setSplitUpiTicked] = useState(false);
  const [splitCashTicked, setSplitCashTicked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);

  // Receipt & Quick-add modals
  const [confirmedInvoice, setConfirmedInvoice] = useState<Invoice | null>(null);
  const [emailStatus, setEmailStatus] = useState<
    "idle" | "sending" | "sent" | "failed"
  >("idle");
  const [emailMsg, setEmailMsg] = useState<string | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddSku, setQuickAddSku] = useState("");

  // 1-second scan debounce
  const lastScanRef = useRef<{ code: string; time: number }>({
    code: "",
    time: 0,
  });
  const skipNextIdlePushRef = useRef(false);

  const loadProducts = useCallback(async () => {
    const data = await listProducts(false);
    setProducts(data);
    setLoadingProducts(false);
  }, []);

  useEffect(() => {
    loadProducts();
    getSettings()
      .then(setSettings)
      .catch(() => {});
    getActiveUpiAccount()
      .then(setActiveUpi)
      .catch(() => setActiveUpi(null));
    listUpiAccounts()
      .then(setUpiAccounts)
      .catch(() => setUpiAccounts([]));
    setPairedDisplayState(getPairedDisplay());
    listCoupons(true)
      .then(setActiveCoupons)
      .catch(() => {});
    listPriceRules()
      .then(setPriceRules)
      .catch(() => {});
  }, [loadProducts]);

  // Realtime subscriptions: live product stock + live UPI switch + live Day Deals
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    const prodCh = supabase
      .channel("wizard-products-stock")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "products" },
        () => loadProducts()
      )
      .subscribe();

    const upiCh = supabase
      .channel("wizard-active-upi")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "upi_accounts" },
        () => {
          getActiveUpiAccount().then(setActiveUpi).catch(() => {});
          listUpiAccounts().then(setUpiAccounts).catch(() => {});
        }
      )
      .subscribe();

    const dealsCh = supabase
      .channel("wizard-price-rules")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "price_rules" },
        () => {
          listPriceRules().then(setPriceRules).catch(() => {});
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(prodCh);
      supabase.removeChannel(upiCh);
      supabase.removeChannel(dealsCh);
    };
  }, [loadProducts]);

  // Restore persisted order from localStorage (lib_pos_order_v2)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(ORDER_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<PersistedOrder>;
        setOrder((prev) => ({
          ...prev,
          ...parsed,
          orderId: parsed.orderId || prev.orderId,
          items: Array.isArray(parsed.items) ? parsed.items : [],
        }));
      }
    } catch {
      // Ignore corrupt storage
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    window.localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(order));
  }, [order, hydrated]);

  // Customer phone auto-lookup (10 digits)
  useEffect(() => {
    if (order.isWalkIn) {
      setMatchedCustomer(null);
      return;
    }
    const clean = normalizePhone(order.phone);
    if (clean.length !== 10) {
      setMatchedCustomer(null);
      return;
    }
    let cancelled = false;
    setLookingUpCust(true);
    findCustomerByPhone(clean)
      .then((found) => {
        if (cancelled) return;
        setMatchedCustomer(found);
        if (found) {
          setOrder((prev) => ({
            ...prev,
            name: prev.name.trim() ? prev.name : found.name || "",
            email: prev.email.trim() ? prev.email : found.email || "",
            emailConfirmed:
              prev.email.trim() || !found.email ? prev.emailConfirmed : true,
          }));
        }
      })
      .finally(() => {
        if (!cancelled) setLookingUpCust(false);
      });
    return () => {
      cancelled = true;
    };
  }, [order.phone, order.isWalkIn]);

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );
  const productBySku = useMemo(
    () => new Map(products.map((p) => [p.sku.trim().toUpperCase(), p])),
    [products]
  );

  // Sync live DB selling_price + active Day Deal savings into cart lines
  const liveCartItems = useMemo(
    () =>
      order.items.map((item) => {
        const live = productById.get(item.productId);
        if (!live) return item;
        const deal = getActiveDealForProduct(live, priceRules);
        const dealTotal = deal ? round2(deal.savingPerUnit * item.quantity) : 0;
        return {
          ...item,
          unit_price: live.selling_price,
          item_discount_amount: Math.max(
            item.item_discount_amount || 0,
            dealTotal
          ),
        };
      }),
    [order.items, productById, priceRules]
  );

  // Authoritative totals via shared computeTotals()
  const totals = useMemo(
    () =>
      computeTotals({
        items: liveCartItems,
        customer: matchedCustomer,
        applyCustomerDefault: order.applyCustomerDefault,
        isWalkIn: order.isWalkIn,
        appliedCoupon,
        manualMode: order.manualMode,
        manualValue: parseFloat(order.manualValue || "0"),
        discountStacking: settings.discount_stacking || "best_of",
      }),
    [
      liveCartItems,
      matchedCustomer,
      order.applyCustomerDefault,
      order.isWalkIn,
      appliedCoupon,
      order.manualMode,
      order.manualValue,
      settings.discount_stacking,
    ]
  );

  // Carry Bag (LIB-BAG-001, Rs.25 each, 27 stock) — eligible ONLY for Decor/Candles & Extra Marcelino's Cakes
  // (NOT for Brownies/Cookies MRC-COK-* and NOT for Pre-Order Pickups)
  const carryBagProduct = useMemo(
    () => products.find((p) => p.sku.toUpperCase() === "LIB-BAG-001") ?? null,
    [products]
  );

  const hasCarryBagEligibleItem = useMemo(() => {
    return order.items.some((item) => {
      const prod = productById.get(item.productId);
      if (!prod) return false;
      const sku = (prod.sku || "").toUpperCase();
      if (sku === "LIB-BAG-001" || sku.startsWith("MRC-COK-")) return false;
      if (
        sku.startsWith("MRC-DEC-") ||
        sku.startsWith("MRC-CND-") ||
        sku.startsWith("PLUM-") ||
        sku.startsWith("WINE-") ||
        resolveProductBrand(prod.brand_id) === "marcelinos"
      ) {
        return true;
      }
      return false;
    });
  }, [order.items, productById]);

  const carryBagCartItem = useMemo(
    () =>
      carryBagProduct
        ? order.items.find((i) => i.productId === carryBagProduct.id) ?? null
        : null,
    [order.items, carryBagProduct]
  );

  const toggleCarryBag = (checked: boolean) => {
    if (!carryBagProduct) return;
    if (checked) {
      if (!carryBagCartItem && carryBagProduct.stock_qty > 0) {
        addProductToCart(carryBagProduct);
      }
    } else if (carryBagCartItem) {
      handleUpdateQty(carryBagProduct.id, 0);
    }
  };

  // Brand subtotals for Step 2 display
  const brandSubtotals = useMemo(() => {
    let marcelinos = 0;
    let lib = 0;
    for (const item of liveCartItems) {
      const prod = productById.get(item.productId);
      const brand: BrandId = resolveProductBrand(prod?.brand_id);
      const line = Math.max(
        0,
        round2(item.unit_price * item.quantity - (item.item_discount_amount || 0))
      );
      if (brand === "marcelinos") marcelinos = round2(marcelinos + line);
      else lib = round2(lib + line);
    }
    return { marcelinos, lib };
  }, [liveCartItems, productById]);

  const totalItemCount = order.items.reduce((s, i) => s + i.quantity, 0);

  const needsAdminPin =
    !isAdmin &&
    totals.totalAllDiscounts > 0 &&
    totals.totalDiscountPercent > settings.staff_max_discount_percent;

  const approvalStillValid =
    Boolean(approvalId) && totals.totalDiscountPercent <= approvedMaxPercent;

  const effectiveVpa = activeUpi?.vpa || settings.upi_vpa;
  const effectivePayee =
    activeUpi?.payee_name || settings.upi_payee_name || settings.stall_name;
  const hasValidUpi = isValidVpa(effectiveVpa);

  // Split payment math
  const splitUpiAmount = useMemo(() => {
    const val = parseFloat(splitUpiInput || "0");
    if (Number.isNaN(val) || val <= 0) return 0;
    return round2(Math.min(totals.finalTotal, val));
  }, [splitUpiInput, totals.finalTotal]);

  const splitCashAmount = useMemo(
    () => Math.max(0, round2(totals.finalTotal - splitUpiAmount)),
    [totals.finalTotal, splitUpiAmount]
  );

  const splitValid =
    splitUpiAmount >= 1 &&
    splitCashAmount >= 1 &&
    Math.abs(round2(splitUpiAmount + splitCashAmount) - totals.finalTotal) <=
      0.01;

  // Cash change due
  const cashChangeDue = useMemo(() => {
    const tendered = parseFloat(cashTendered || "0");
    if (Number.isNaN(tendered) || tendered < totals.finalTotal) return null;
    return round2(tendered - totals.finalTotal);
  }, [cashTendered, totals.finalTotal]);

  // Add 1 unit to cart (never deducts stock!)
  const addProductToCart = useCallback((product: Product) => {
    if (product.stock_qty <= 0) {
      playScanBeep(false);
      setBanner({
        type: "warning",
        message: `"${product.name}" is out of stock (0 available).`,
      });
      return;
    }

    setOrder((prev) => {
      const existing = prev.items.find((i) => i.productId === product.id);
      const currentQty = existing ? existing.quantity : 0;
      if (currentQty + 1 > product.stock_qty) {
        playScanBeep(false);
        setBanner({
          type: "warning",
          message: `Only ${product.stock_qty} left of "${product.name}".`,
        });
        return prev;
      }

      playScanBeep(true);
      setLastScannedProductId(product.id);
      setBanner({
        type: "success",
        message: `Added ${product.name} (${currentQty + 1} in cart)`,
      });

      const nextItems = existing
        ? prev.items.map((i) =>
            i.productId === product.id
              ? { ...i, unit_price: product.selling_price, quantity: i.quantity + 1 }
              : i
          )
        : [
            {
              productId: product.id,
              sku: product.sku,
              name: product.name,
              weight_size: product.weight_size,
              unit_price: product.selling_price,
              quantity: 1,
              item_discount_amount: 0,
            },
            ...prev.items,
          ];
      return { ...prev, items: nextItems };
    });
  }, []);

  const handleBarcodeScan = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      if (!code) return;
      const now = Date.now();
      if (
        lastScanRef.current.code === code &&
        now - lastScanRef.current.time < 1000
      ) {
        return;
      }
      lastScanRef.current = { code, time: now };

      const match = productBySku.get(code);
      if (!match) {
        playScanBeep(false);
        setBanner({ type: "unknown", code });
        return;
      }
      addProductToCart(match);
    },
    [productBySku, addProductToCart]
  );

  useUsbBarcodeScanner(
    handleBarcodeScan,
    posMode === "scan" &&
      (order.step === 1 || order.step === 2) &&
      !quickAddOpen &&
      !confirmedInvoice
  );

  const handleUpdateQty = (productId: string, nextQty: number) => {
    const prod = productById.get(productId);
    if (nextQty <= 0) {
      setOrder((prev) => ({
        ...prev,
        items: prev.items.filter((i) => i.productId !== productId),
      }));
      return;
    }
    if (prod && nextQty > prod.stock_qty) {
      setBanner({
        type: "warning",
        message: `Only ${prod.stock_qty} left of "${prod.name}".`,
      });
      return;
    }
    setOrder((prev) => ({
      ...prev,
      items: prev.items.map((i) =>
        i.productId === productId ? { ...i, quantity: nextQty } : i
      ),
    }));
  };

  const handleUpdateItemDiscount = (productId: string, discount: number) => {
    const clean = Math.max(0, Number.isNaN(discount) ? 0 : round2(discount));
    setOrder((prev) => ({
      ...prev,
      items: prev.items.map((i) => {
        if (i.productId !== productId) return i;
        const livePrice =
          productById.get(productId)?.selling_price ?? i.unit_price;
        return {
          ...i,
          item_discount_amount: Math.min(round2(livePrice * i.quantity), clean),
        };
      }),
    }));
  };

  const handleUndoLastScan = () => {
    if (!lastScannedProductId) return;
    setOrder((prev) => {
      const target = prev.items.find((i) => i.productId === lastScannedProductId);
      if (!target) return prev;
      const nextItems =
        target.quantity <= 1
          ? prev.items.filter((i) => i.productId !== lastScannedProductId)
          : prev.items.map((i) =>
              i.productId === lastScannedProductId
                ? { ...i, quantity: i.quantity - 1 }
                : i
            );
      return { ...prev, items: nextItems };
    });
    setLastScannedProductId(null);
    setBanner({ type: "success", message: "Undid last scan." });
  };

  const resetEntireOrder = (msg?: string) => {
    setOrder(createFreshOrder());
    setMatchedCustomer(null);
    setAppliedCoupon(null);
    setCouponError(null);
    setAdminPinInput("");
    setApprovalId(null);
    setApprovedMaxPercent(0);
    setCashTendered("");
    setSplitUpiInput("");
    setSplitUpiTicked(false);
    setSplitCashTicked(false);
    setStepError(null);
    setLastScannedProductId(null);
    if (msg) setBanner({ type: "success", message: msg });
  };

  const handleApplyCoupon = async (codeToTry?: string) => {
    const code = (codeToTry ?? order.couponInput).trim().toUpperCase();
    setCouponError(null);
    if (!code) return;
    const found = await findCouponByCode(code);
    if (!found) {
      setCouponError(`Coupon "${code}" not found.`);
      return;
    }
    const result = evaluateCoupon(found, liveCartItems, totals.subtotalAfterItems);
    if (!result.valid) {
      setCouponError(result.error || "Coupon cannot be applied.");
      return;
    }
    setAppliedCoupon(found);
    setOrder((prev) => ({ ...prev, couponInput: found.code }));
  };

  const handleVerifyPin = async () => {
    setStepError(null);
    setVerifyingPin(true);
    try {
      const res = await approveWithPin(
        adminPinInput,
        totals.totalDiscountPercent,
        "discount"
      );
      setApprovalId(res.approval_id);
      setApprovedMaxPercent(res.max_percent);
      setAdminPinInput("");
    } catch (err) {
      setApprovalId(null);
      setApprovedMaxPercent(0);
      setStepError(err instanceof Error ? err.message : "Incorrect Admin PIN.");
    } finally {
      setVerifyingPin(false);
    }
  };

  const fastPickupProducts = useMemo(
    () => products.filter((p) => p.is_active && Boolean(p.is_fast_pickup)),
    [products]
  );

  const handleToggleFastProduct = async (product: Product) => {
    setFastBusyId(product.id);
    try {
      const next = !product.is_fast_pickup;
      await adminToggleFastPickup(product.id, next);
      setProducts((prev) =>
        prev.map((p) =>
          p.id === product.id ? { ...p, is_fast_pickup: next } : p
        )
      );
    } catch (err) {
      setBanner({
        type: "warning",
        message:
          err instanceof Error ? err.message : "Could not update Fast Order item.",
      });
    } finally {
      setFastBusyId(null);
    }
  };

  const handleFastCheckoutNow = async () => {
    if (liveCartItems.length === 0) return;
    setStepError(null);
    let ref = order.paymentRef;
    if (!ref) {
      ref = await reservePaymentRef();
    }
    if (!splitUpiInput && totals.finalTotal >= 2) {
      setSplitUpiInput(String(Math.floor(totals.finalTotal / 2)));
    }
    setSplitUpiTicked(false);
    setSplitCashTicked(false);
    const trimmedName = order.name.trim();
    setOrder((prev) => ({
      ...prev,
      isWalkIn: trimmedName.length === 0,
      name: trimmedName,
      phone: "",
      email: "",
      paymentMode: "UPI",
      paymentRef: ref,
      step: 4,
    }));
    setPosMode("scan");
  };

  // Transition Step 3 -> Step 4 ("Confirm order")
  const handleProceedToStep4 = async () => {
    setStepError(null);
    const trimmedEmail = order.email.trim();
    const hasEmail = !order.isWalkIn && trimmedEmail.length > 0;
    const cleanPhone = normalizePhone(order.phone);

    if (!order.isWalkIn) {
      if (cleanPhone.length > 0 && cleanPhone.length !== 10) {
        setStepError("Phone number must be exactly 10 digits (or leave blank).");
        return;
      }
      if (hasEmail && !EMAIL_REGEX.test(trimmedEmail)) {
        setStepError("Please enter a valid email address.");
        return;
      }
    }

    if (needsAdminPin && !approvalStillValid) {
      setStepError(
        `Discount (${totals.totalDiscountPercent.toFixed(1)}%) exceeds team member limit (${settings.staff_max_discount_percent}%) — Admin PIN required.`
      );
      return;
    }

    let ref = order.paymentRef;
    if (!ref) {
      ref = await reservePaymentRef();
    }

    // Initialize sensible Split default (50/50 rounded)
    if (!splitUpiInput && totals.finalTotal >= 2) {
      setSplitUpiInput(String(Math.floor(totals.finalTotal / 2)));
    }
    setSplitUpiTicked(false);
    setSplitCashTicked(false);
    setOrder((prev) => ({ ...prev, paymentRef: ref, step: 4 }));
  };

  // Step 5: Upsert ONE open pending_orders row when on Step 4 (fails silently if offline)
  const pendingIdRef = useRef<string | null>(null);
  useEffect(() => {
    pendingIdRef.current = order.pendingOrderId;
  }, [order.pendingOrderId]);

  useEffect(() => {
    if (order.step !== 4 || liveCartItems.length === 0 || !user?.id) return;
    let active = true;

    const payments: PaymentSplitEntry[] =
      totals.finalTotal <= 0
        ? []
        : order.paymentMode === "Split"
          ? [
              { mode: "UPI", amount: splitUpiAmount },
              { mode: "Cash", amount: splitCashAmount },
            ]
          : [
              {
                mode: order.paymentMode === "Cash" ? "Cash" : "UPI",
                amount: totals.finalTotal,
              },
            ];

    (async () => {
      const ev = await getActiveEvent().catch(() => null);
      const id = await upsertOpenPendingOrder(
        pendingIdRef.current,
        user.id,
        user.full_name || "Team Member",
        {
          saleInput: {
            items: liveCartItems.map((i) => ({
              product_id: i.productId,
              quantity: i.quantity,
              item_discount_amount: i.item_discount_amount || 0,
            })),
            payment_mode: order.paymentMode,
            payments,
            upi_account_id:
              order.paymentMode === "Cash" ? null : (activeUpi?.id ?? null),
            customer_id: matchedCustomer?.id ?? null,
            customer_name: order.isWalkIn
              ? "Walk-in Customer"
              : order.name.trim(),
            customer_phone: order.isWalkIn ? "" : normalizePhone(order.phone),
            customer_email: order.isWalkIn ? "" : order.email.trim(),
            is_walk_in: order.isWalkIn,
            discount_amount: totals.manualDiscount,
            discount_reason: order.manualReason.trim() || null,
            coupon_id:
              totals.couponDiscount > 0 && appliedCoupon
                ? appliedCoupon.id
                : null,
            coupon_code:
              totals.couponDiscount > 0 && appliedCoupon
                ? appliedCoupon.code
                : null,
            apply_customer_default: order.applyCustomerDefault,
            expected_total: totals.finalTotal,
            payment_ref: order.paymentRef || null,
            client_offline_id: order.orderId,
            notes: order.notes.trim() || null,
            performed_by: user.id,
          },
          displayItems: liveCartItems.map((i) => {
            const prod = products.find((p) => p.id === i.productId);
            return {
              product_id: i.productId,
              name: i.name,
              weight_size: i.weight_size,
              sku: i.sku,
              brand_id: resolveProductBrand(prod?.brand_id),
              qty: i.quantity,
              unit_price: i.unit_price,
              item_discount_amount: i.item_discount_amount || 0,
              line_total: round2(
                i.unit_price * i.quantity - (i.item_discount_amount || 0)
              ),
            };
          }),
          subtotal: totals.subtotalGross,
          discountTotal: totals.totalAllDiscounts,
          finalTotal: totals.finalTotal,
          eventName: ev?.name ?? null,
        }
      );
      if (active && id && id !== pendingIdRef.current) {
        pendingIdRef.current = id;
        setOrder((prev) => ({ ...prev, pendingOrderId: id }));
      }
    })();

    return () => {
      active = false;
    };
  }, [
    order.step,
    order.paymentMode,
    order.paymentRef,
    order.name,
    order.phone,
    order.email,
    order.isWalkIn,
    order.notes,
    order.manualReason,
    order.applyCustomerDefault,
    order.orderId,
    liveCartItems,
    totals.subtotalGross,
    totals.totalAllDiscounts,
    totals.manualDiscount,
    totals.couponDiscount,
    totals.finalTotal,
    splitUpiAmount,
    splitCashAmount,
    activeUpi?.id,
    matchedCustomer?.id,
    appliedCoupon,
    user?.id,
    user?.full_name,
  ]);

  // Phase 5: Sync Step 4 live payment state to paired Customer Display
  useEffect(() => {
    if (!pairedDisplay) return;
    if (order.step === 4) {
      skipNextIdlePushRef.current = false;
      const upiAmt =
        order.paymentMode === "UPI"
          ? totals.finalTotal
          : order.paymentMode === "Split"
            ? splitUpiTicked
              ? 0
              : splitUpiAmount
            : 0;
      const cashAmt =
        order.paymentMode === "Cash"
          ? totals.finalTotal
          : order.paymentMode === "Split"
            ? splitCashAmount
            : 0;
      const totalSaved = round2(totals.totalAllDiscounts);

      pushDisplayState(pairedDisplay, {
        status: "order_confirmed",
        customerFirstName: order.isWalkIn
          ? ""
          : extractFirstName(order.name),
        items: liveCartItems.map((i) => ({
          name: i.name,
          qty: i.quantity,
          unitPrice: i.unit_price,
          lineTotal: round2(
            i.unit_price * i.quantity - (i.item_discount_amount || 0)
          ),
        })),
        subtotal: totals.subtotalGross,
        discountTotal: totalSaved,
        totalAmount: totals.finalTotal,
        upiAmount: upiAmt,
        cashAmount: cashAmt,
        paymentMode: order.paymentMode,
        paymentRef: order.paymentRef,
        qrImageUrl: liveQrImageUrl,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    } else {
      if (skipNextIdlePushRef.current) {
        skipNextIdlePushRef.current = false;
        return;
      }
      pushDisplayState(pairedDisplay, {
        status: "idle",
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    }
  }, [
    pairedDisplay,
    order.step,
    order.paymentMode,
    order.paymentRef,
    order.name,
    order.isWalkIn,
    liveCartItems,
    totals.subtotalGross,
    totals.totalAllDiscounts,
    totals.finalTotal,
    splitUpiAmount,
    splitCashAmount,
    splitUpiTicked,
    liveQrImageUrl,
  ]);

  const handlePairDisplay = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairError(null);
    setPairingBusy(true);
    try {
      const session = await pairWithDisplayCode(pairCodeInput);
      setPairedDisplayState(session);
      setPairCodeInput("");
      setPairModalOpen(false);
    } catch (err) {
      setPairError(
        err instanceof Error ? err.message : "Could not connect to screen."
      );
    } finally {
      setPairingBusy(false);
    }
  };

  const handleDisconnectDisplay = () => {
    if (pairedDisplay) {
      pushDisplayState(pairedDisplay, {
        status: "idle",
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    }
    setPairedDisplay(null);
    setPairedDisplayState(null);
  };

  const handleQuickSwitchUpi = async (accountId: string) => {
    if (!isAdmin || switchingUpi || accountId === activeUpi?.id) return;
    setSwitchingUpi(true);
    setStepError(null);
    try {
      await setActiveUpiAccount(accountId);
      const [freshActive, freshList] = await Promise.all([
        getActiveUpiAccount(),
        listUpiAccounts(),
      ]);
      setActiveUpi(freshActive);
      setUpiAccounts(freshList);
    } catch (err) {
      setStepError(
        err instanceof Error ? err.message : "Failed to switch UPI account."
      );
    } finally {
      setSwitchingUpi(false);
    }
  };

  // Final atomic payment confirmation at Step 4 (ONLY place stock is deducted!)
  const handlePaymentReceived = async () => {
    if (submitting) return;
    setStepError(null);

    if (order.paymentMode === "Split") {
      if (!splitValid) {
        setStepError("UPI and Cash parts must each be at least ₹1 and sum to the total.");
        return;
      }
      if (!splitUpiTicked) {
        setStepError("Please complete the UPI payment first.");
        return;
      }
    }

    const payments: PaymentSplitEntry[] =
      totals.finalTotal <= 0
        ? []
        : order.paymentMode === "Split"
          ? [
              { mode: "UPI", amount: splitUpiAmount },
              { mode: "Cash", amount: splitCashAmount },
            ]
          : [
              {
                mode: order.paymentMode === "Cash" ? "Cash" : "UPI",
                amount: totals.finalTotal,
              },
            ];

    const reasonParts: string[] = [];
    if (totals.customerDiscount > 0 && matchedCustomer) {
      reasonParts.push(`Customer default (${matchedCustomer.name})`);
    }
    if (totals.couponDiscount > 0 && appliedCoupon) {
      reasonParts.push(`Coupon ${appliedCoupon.code}`);
    }
    if (order.manualReason.trim()) {
      reasonParts.push(order.manualReason.trim());
    }

    setSubmitting(true);
    try {
      const result = await completeSale(
        {
          items: liveCartItems.map((i) => ({
            product_id: i.productId,
            quantity: i.quantity,
            item_discount_amount: i.item_discount_amount || 0,
          })),
          payment_mode: order.paymentMode,
          payments,
          upi_account_id:
            order.paymentMode === "Cash" ? null : (activeUpi?.id ?? null),
          customer_id: matchedCustomer?.id ?? null,
          customer_name: order.isWalkIn ? "Walk-in Customer" : order.name.trim(),
          customer_phone: order.isWalkIn ? "" : normalizePhone(order.phone),
          customer_email: order.isWalkIn ? "" : order.email.trim(),
          is_walk_in: order.isWalkIn,
          discount_amount: totals.manualDiscount,
          discount_reason:
            reasonParts.length > 0 ? reasonParts.join(" + ") : null,
          coupon_id:
            totals.couponDiscount > 0 && appliedCoupon
              ? appliedCoupon.id
              : null,
          coupon_code:
            totals.couponDiscount > 0 && appliedCoupon
              ? appliedCoupon.code
              : null,
          approval_id: needsAdminPin && approvalStillValid ? approvalId : null,
          apply_customer_default: order.applyCustomerDefault,
          expected_total: totals.finalTotal,
          payment_ref: order.paymentRef || null,
          client_offline_id: order.orderId,
          notes: order.notes.trim() || null,
          performed_by: user?.id ?? null,
        },
        products
      );

      // Step 5: Mark pending order completed so it never appears in Team Transactions review
      if (order.pendingOrderId && !result.offlineQueued) {
        markPendingOrderCompleted(order.pendingOrderId, result.invoice.id);
      }

      // Notify paired Customer Display of completed payment (holds for 6s before idle logo)
      if (pairedDisplay) {
        skipNextIdlePushRef.current = true;
        pushDisplayState(pairedDisplay, {
          status: "payment_done",
          customerFirstName: order.isWalkIn
            ? ""
            : extractFirstName(order.name),
          totalAmount: result.invoice.final_total,
          invoiceNumber: result.invoice.invoice_number,
          updatedAt: new Date().toISOString(),
        }).catch(() => {});
      }

      // Clear persisted order with a fresh orderId so next customer never inherits state (B-02)
      resetEntireOrder();
      setConfirmedInvoice(result.invoice);
      setEmailStatus("idle");
      setEmailMsg(null);
      await loadProducts();

      // Auto-email Invoice PDF if customer provided an email
      if (result.invoice.customer_email && !result.offlineQueued) {
        setEmailStatus("sending");
        const currentSettings = await getSettings();
        setSettings(currentSettings);
        const emailRes = await sendAndTrackInvoiceEmail(
          result.invoice,
          currentSettings
        );
        setEmailStatus(emailRes.sent ? "sent" : "failed");
        setEmailMsg(emailRes.error ?? null);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("TOTAL_MISMATCH")) {
        await loadProducts();
        setStepError(
          "Prices changed while billing. Please go Back, review your cart, and confirm again."
        );
      } else {
        setStepError(
          err instanceof Error ? err.message : "Could not complete sale."
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickAddProduct = async (input: ProductInput) => {
    const created = await createProduct(input);
    await loadProducts();
    setBanner({
      type: "success",
      message: `Added "${created.name}" (${created.sku}) to catalog.`,
    });
  };

  const filteredProducts = useMemo(() => {
    const visible = products.filter(
      (p) => p.sku.toUpperCase() !== "LIB-BAG-001"
    );
    const q = (order.step === 2 ? step2Search : search).trim().toLowerCase();
    if (!q) return visible;
    return visible.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
    );
  }, [products, search, step2Search, order.step]);

  return (
    <div className="max-w-4xl mx-auto px-3 sm:px-4 pt-3 pb-28 sm:pb-10 space-y-4">
      {/* Top POS Bar: Scan | Pickup + Quick Pay */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-white border border-border-warm p-1 shadow-xs">
          <button
            type="button"
            onClick={() => setPosMode("scan")}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
              posMode === "scan"
                ? "bg-mahogany text-parchment shadow-xs"
                : "text-espresso/75 hover:bg-parchment"
            }`}
          >
            Scan
          </button>
          <button
            type="button"
            onClick={() => setPosMode("fast")}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors inline-flex items-center gap-1 ${
              posMode === "fast"
                ? "bg-cranberry text-white shadow-xs"
                : "text-cranberry hover:bg-parchment"
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Quick Bill</span>
          </button>
          <button
            type="button"
            onClick={() => setPosMode("pickup")}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
              posMode === "pickup"
                ? "bg-mahogany text-parchment shadow-xs"
                : "text-espresso/75 hover:bg-parchment"
            }`}
          >
            Pickup
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          <button
            type="button"
            onClick={() => {
              setPairError(null);
              setPairModalOpen(true);
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-xs font-bold cursor-pointer ${
              pairedDisplay
                ? "bg-pine/10 border-pine/30 text-pine"
                : "bg-white border-border-warm text-espresso/75"
            }`}
            title="Pair this POS tab to a customer screen"
          >
            <Monitor className="w-3.5 h-3.5 shrink-0" />
            <span className="max-w-[140px] truncate">
              {pairedDisplay
                ? `${pairedDisplay.label} (${pairedDisplay.code})`
                : "Pair Screen"}
            </span>
          </button>
          <Link
            href="/quick-pay"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gold/25 border border-gold/60 text-mahogany font-bold text-xs shadow-xs"
          >
            <Zap className="w-4 h-4 text-cranberry" />
            <span>Quick Pay</span>
          </Link>
          {order.step === 1 && lastScannedProductId && (
            <button
              type="button"
              onClick={handleUndoLastScan}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white border border-border-warm text-mahogany font-bold text-xs cursor-pointer"
            >
              <Undo2 className="w-4 h-4 text-cranberry" />
              <span>Undo</span>
            </button>
          )}
        </div>
      </div>

      {/* Fast Orders / Bestsellers Tab (Skips customer details -> Direct QR + Stock Deduct) */}
      {posMode === "fast" ? (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-border-warm p-4 flex flex-wrap items-center justify-between gap-2 shadow-xs">
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-bold text-mahogany flex items-center gap-2">
                <Zap className="w-5 h-5 text-cranberry" />
                <span>Quick Bill · Brownies, Cookies &amp; Cakes</span>
              </h2>
              <p className="text-xs text-espresso/70">
                Tap items, enter just their name (no phone/email needed) → jumps straight to Payment QR &amp; deducts stock automatically.
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setManageFastOpen((v) => !v)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                  manageFastOpen
                    ? "bg-mahogany text-parchment"
                    : "bg-parchment border border-border-warm text-mahogany hover:bg-parchment-deep"
                }`}
              >
                {manageFastOpen ? "Done Choosing Items" : "Configure Fast Items (Admin)"}
              </button>
            )}
          </div>

          {isAdmin && manageFastOpen && (
            <div className="bg-amber-50/70 rounded-2xl border border-amber-300 p-4 space-y-3">
              <div className="text-xs font-extrabold uppercase tracking-wider text-amber-950">
                Select which catalog products appear in Fast Orders:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-72 overflow-y-auto pr-1">
                {products
                  .filter((p) => p.is_active)
                  .map((p) => {
                    const enabled = Boolean(p.is_fast_pickup);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        disabled={fastBusyId === p.id}
                        onClick={() => handleToggleFastProduct(p)}
                        className={`p-2.5 rounded-xl border text-left flex items-center justify-between gap-2 text-xs font-bold cursor-pointer transition-colors ${
                          enabled
                            ? "bg-pine text-white border-pine"
                            : "bg-white text-espresso border-border-warm hover:bg-parchment"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate">{p.name}</div>
                          <div className={`text-[10px] ${enabled ? "text-white/80" : "text-espresso/60"}`}>
                            {formatINR(p.selling_price)} · Stock {p.stock_qty}
                          </div>
                        </div>
                        <span className="shrink-0 font-mono">
                          {enabled ? "✓ ON" : "+ Add"}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          {fastPickupProducts.length === 0 ? (
            <div className="bg-white rounded-2xl border border-border-warm p-10 text-center space-y-2">
              <Zap className="w-9 h-9 text-cranberry/40 mx-auto" />
              <div className="font-serif text-lg font-bold text-mahogany">
                No Fast Order items configured yet
              </div>
              <p className="text-xs text-espresso/65">
                {isAdmin
                  ? 'Tap "Configure Fast Items (Admin)" above to pick brownies, cake slices, or bestsellers.'
                  : "Ask Admin to select Fast Order items from the catalog."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {fastPickupProducts.map((p) => {
                const inCart = order.items.find((i) => i.productId === p.id);
                const qty = inCart?.quantity ?? 0;
                const outOfStock = p.stock_qty <= 0;
                return (
                  <div
                    key={p.id}
                    className={`bg-white rounded-2xl border-2 p-3.5 flex flex-col justify-between gap-3 shadow-xs transition-all ${
                      qty > 0
                        ? "border-cranberry ring-2 ring-cranberry/20"
                        : "border-border-warm"
                    }`}
                  >
                    <div>
                      <div className="font-bold text-sm text-mahogany leading-snug">
                        {p.name}
                      </div>
                      <div className="flex items-center justify-between mt-1.5">
                        <span className="font-mono font-extrabold text-base text-cranberry">
                          {formatINR(p.selling_price)}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            outOfStock
                              ? "bg-cranberry/15 text-cranberry"
                              : "bg-pine/10 text-pine"
                          }`}
                        >
                          {outOfStock ? "Out" : `${p.stock_qty} left`}
                        </span>
                      </div>
                    </div>

                    {qty === 0 ? (
                      <button
                        type="button"
                        disabled={outOfStock}
                        onClick={() => addProductToCart(p)}
                        className="w-full py-2.5 rounded-xl bg-mahogany hover:bg-mahogany-dark text-parchment font-extrabold text-xs disabled:opacity-40 cursor-pointer"
                      >
                        + Add
                      </button>
                    ) : (
                      <div className="flex items-center justify-between gap-1 bg-parchment rounded-xl p-1 border border-border-warm">
                        <button
                          type="button"
                          onClick={() => handleUpdateQty(p.id, qty - 1)}
                          className="w-9 h-9 rounded-lg bg-white border border-border-warm font-extrabold text-base flex items-center justify-center cursor-pointer"
                        >
                          −
                        </button>
                        <span className="font-mono font-black text-base text-mahogany">
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleUpdateQty(p.id, qty + 1)}
                          className="w-9 h-9 rounded-lg bg-cranberry text-white font-extrabold text-base flex items-center justify-center cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {liveCartItems.length > 0 && (
            <div className="sticky bottom-3 z-20 bg-mahogany text-parchment rounded-2xl p-3.5 shadow-2xl space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center justify-between sm:block">
                  <div className="text-[11px] text-parchment/75 font-bold">
                    {liveCartItems.reduce((s, i) => s + i.quantity, 0)} item(s) · Quick Bill
                  </div>
                  <div className="font-mono text-2xl font-black text-gold">
                    {formatINR(totals.finalTotal)}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-1 sm:max-w-md">
                  <input
                    type="text"
                    value={order.name}
                    onChange={(e) =>
                      setOrder((prev) => ({ ...prev, name: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleFastCheckoutNow();
                      }
                    }}
                    placeholder="Customer name (optional)"
                    className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white text-espresso placeholder:text-espresso/45 font-semibold text-sm border border-gold/40 focus:outline-none focus:ring-2 focus:ring-gold"
                  />
                  <button
                    type="button"
                    onClick={handleFastCheckoutNow}
                    className="px-4 py-2.5 sm:px-5 sm:py-3 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-extrabold text-sm shadow-lg inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <span>Pay &amp; QR</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : posMode === "pickup" ? (
        <PickupTab
          initialQuery={initialPickupQuery}
          activeUpi={activeUpi}
          settings={settings}
          onPickupPaid={async (invoice) => {
            setConfirmedInvoice(invoice);
            setEmailStatus("idle");
            setEmailMsg(null);
            await loadProducts();
            if (invoice.customer_email) {
              setEmailStatus("sending");
              const res = await sendAndTrackInvoiceEmail(invoice, settings);
              setEmailStatus(res.sent ? "sent" : "failed");
              setEmailMsg(res.error ?? null);
            }
          }}
        />
      ) : (
        <>
          {/* Sticky 4-Step Wizard Stepper */}
          <div className="sticky top-[56px] md:top-0 z-20 bg-parchment/95 backdrop-blur-xs py-2 -mx-3 px-3 sm:mx-0 sm:px-0">
            <div className="bg-white rounded-2xl border border-border-warm p-2 grid grid-cols-4 gap-1 shadow-xs">
              {(
                [
                  { n: 1, label: "1. Scan" },
                  { n: 2, label: "2. Review" },
                  { n: 3, label: "3. Details" },
                  { n: 4, label: "4. Pay" },
                ] as const
              ).map((s) => {
                const active = order.step === s.n;
                const done = order.step > s.n;
                const canJump =
                  !submitting &&
                  (s.n < order.step || (s.n === 2 && order.items.length > 0));
                return (
                  <button
                    key={s.n}
                    type="button"
                    disabled={!canJump}
                    onClick={() => {
                      if (canJump) {
                        setStepError(null);
                        setOrder((prev) => ({ ...prev, step: s.n }));
                      }
                    }}
                    className={`py-2 px-1 rounded-xl text-[11px] sm:text-xs font-bold transition-colors ${
                      active
                        ? "bg-cranberry text-white shadow-xs"
                        : done
                          ? "bg-pine/12 text-pine cursor-pointer"
                          : "text-espresso/45"
                    }`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Feedback / Error Banners */}
          {stepError && (
            <div className="p-3.5 rounded-2xl bg-cranberry/10 border border-cranberry/30 text-cranberry text-sm font-medium flex items-start gap-2">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{stepError}</span>
            </div>
          )}

          {banner && order.step === 1 && (
            <div
              className={`p-3 rounded-2xl border flex flex-wrap items-center justify-between gap-2 text-sm font-medium ${
                banner.type === "success"
                  ? "bg-pine/10 border-pine/30 text-pine"
                  : banner.type === "warning"
                    ? "bg-amber-50 border-amber-300 text-amber-950"
                    : "bg-cranberry/10 border-cranberry/35 text-cranberry"
              }`}
            >
              <div className="flex items-center gap-2">
                {banner.type === "success" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {banner.type === "unknown"
                    ? `Product not found: "${banner.code}"`
                    : banner.message}
                </span>
              </div>
              {banner.type === "unknown" && isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setQuickAddSku(banner.code);
                    setQuickAddOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cranberry text-white font-bold text-xs cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>Add Product</span>
                </button>
              )}
            </div>
          )}

          {/* ================================================================
              STEP 1: SCAN & TAP TO ADD
              ================================================================ */}
          {order.step === 1 && (
            <div className="space-y-4">
              <BarcodeScanner onScan={handleBarcodeScan} />

              {/* Live Cart Summary Chip Strip */}
              {order.items.length > 0 && (
                <div className="bg-white rounded-2xl border border-border-warm p-3.5 space-y-2 shadow-xs">
                  <div className="flex items-center justify-between text-xs font-bold text-mahogany">
                    <span>In Cart ({totalItemCount})</span>
                    <button
                      type="button"
                      onClick={() =>
                        resetEntireOrder("Cart cleared — 0 stock deducted.")
                      }
                      className="text-cranberry hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {liveCartItems.map((item) => {
                      const prod = productById.get(item.productId);
                      const isMarcelinos =
                        resolveProductBrand(prod?.brand_id) === "marcelinos";
                      return (
                        <span
                          key={item.productId}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-semibold border ${
                            isMarcelinos
                              ? "bg-amber-50 border-gold/50 text-mahogany"
                              : "bg-parchment border-border-warm text-espresso"
                          }`}
                        >
                          {isMarcelinos && (
                            <span className="text-[10px] font-extrabold text-cranberry">
                              M
                            </span>
                          )}
                          <span className="truncate max-w-[140px]">
                            {item.name}
                          </span>
                          <span className="font-bold">×{item.quantity}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Manual Search & Tap-to-Add Grid */}
              <div className="bg-white rounded-2xl border border-border-warm p-3.5 space-y-3 shadow-xs">
                <div className="relative">
                  <Search className="w-4 h-4 text-espresso/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && search.trim()) {
                        const exact = productBySku.get(
                          search.trim().toUpperCase()
                        );
                        if (exact) {
                          addProductToCart(exact);
                          setSearch("");
                        }
                      }
                    }}
                    placeholder="Search name, category, or SKU…"
                    className="w-full pl-10 pr-4 py-3 rounded-xl bg-parchment/70 border border-border-warm text-base"
                  />
                </div>

                {loadingProducts ? (
                  <div className="py-8 text-center text-sm text-espresso/60">
                    Loading products…
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[380px] overflow-y-auto pr-1">
                    {filteredProducts.map((product) => {
                      const inCart =
                        order.items.find((i) => i.productId === product.id)
                          ?.quantity ?? 0;
                      const outOfStock = product.stock_qty <= 0;
                      const isMarcelinos =
                        resolveProductBrand(product.brand_id) === "marcelinos";
                      const deal = getActiveDealForProduct(product, priceRules);
                      return (
                        <button
                          key={product.id}
                          type="button"
                          onClick={() => addProductToCart(product)}
                          disabled={outOfStock}
                          className={`text-left p-3 rounded-xl border transition-all flex items-center justify-between gap-2 min-h-[68px] cursor-pointer ${
                            outOfStock
                              ? "bg-parchment/40 border-border-warm opacity-50 cursor-not-allowed"
                              : inCart > 0
                                ? "bg-parchment border-cranberry/50 shadow-xs"
                                : "bg-parchment/40 hover:bg-parchment-deep/60 border-border-warm"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {product.image_url && (
                              <img
                                src={product.image_url}
                                alt={product.name}
                                className="w-11 h-11 rounded-lg object-cover border border-border-warm shrink-0"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="font-bold text-sm text-espresso truncate">
                                {product.name}
                              </div>
                              <div className="text-[11px] text-espresso/65 flex items-center gap-1.5 mt-0.5">
                                <span
                                  className={`font-bold ${
                                    isMarcelinos ? "text-mahogany" : "text-pine"
                                  }`}
                                >
                                  {isMarcelinos ? "Marcelino's" : "La Isla Bonita"}
                                </span>
                                {product.weight_size && (
                                  <>
                                    <span>·</span>
                                    <span>{product.weight_size}</span>
                                  </>
                                )}
                                <span>·</span>
                                <span>
                                  {outOfStock
                                    ? "Out"
                                    : `${product.stock_qty} left`}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            {deal ? (
                              <div>
                                <span className="inline-block px-1.5 py-0.5 rounded bg-cranberry text-white text-[10px] font-extrabold mb-0.5">
                                  {deal.badgeText}
                                </span>
                                <div className="text-[11px] line-through text-espresso/45 leading-none">
                                  {formatINR(product.selling_price)}
                                </div>
                                <div className="font-extrabold text-sm text-cranberry">
                                  {formatINR(deal.dealPrice)}
                                </div>
                              </div>
                            ) : (
                              <div className="font-extrabold text-sm text-cranberry">
                                {formatINR(product.selling_price)}
                              </div>
                            )}
                            {inCart > 0 ? (
                              <span className="inline-block mt-1 px-2 py-0.5 rounded-full bg-cranberry text-white text-[11px] font-bold">
                                ×{inCart}
                              </span>
                            ) : (
                              !outOfStock && (
                                <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-mahogany text-parchment mt-1">
                                  <Plus className="w-4 h-4" />
                                </span>
                              )
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Sticky Primary Action: Scanning Done */}
              <div className="fixed bottom-[70px] md:static inset-x-3 z-20">
                <button
                  type="button"
                  disabled={order.items.length === 0}
                  onClick={() =>
                    setOrder((prev) => ({ ...prev, step: 2 }))
                  }
                  className="w-full py-4 px-5 rounded-2xl bg-cranberry hover:bg-cranberry-hover text-white font-extrabold text-base shadow-xl disabled:opacity-45 cursor-pointer flex items-center justify-between"
                >
                  <span>
                    Scanning done ({totalItemCount}{" "}
                    {totalItemCount === 1 ? "item" : "items"})
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span>{formatINR(totals.subtotalAfterItems)}</span>
                    <ArrowRight className="w-5 h-5" />
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* ================================================================
              STEP 2: REVIEW & EDIT CART
              ================================================================ */}
          {order.step === 2 && (
            <div className="space-y-4">
              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between">
                  <h2 className="font-serif text-lg font-bold text-mahogany">
                    Review Items ({totalItemCount})
                  </h2>
                  <button
                    type="button"
                    onClick={() => setShowStep2Add((v) => !v)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-parchment border border-border-warm text-xs font-bold text-mahogany cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add item</span>
                  </button>
                </div>

                {/* Inline Add-Item Search */}
                {showStep2Add && (
                  <div className="p-3 rounded-xl bg-parchment border border-border-warm space-y-2">
                    <input
                      type="search"
                      value={step2Search}
                      onChange={(e) => setStep2Search(e.target.value)}
                      placeholder="Search product to add…"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-base"
                    />
                    <div className="max-h-44 overflow-y-auto divide-y divide-border-warm/50">
                      {filteredProducts.slice(0, 8).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          disabled={p.stock_qty <= 0}
                          onClick={() => addProductToCart(p)}
                          className="w-full py-2 px-1 flex items-center justify-between text-left text-xs hover:bg-white/60 disabled:opacity-40 cursor-pointer"
                        >
                          <span className="font-bold text-espresso truncate">
                            {p.name}
                            {p.weight_size ? ` (${p.weight_size})` : ""}
                          </span>
                          <span className="font-bold text-cranberry shrink-0 ml-2">
                            {formatINR(p.selling_price)} · +Add
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Line Items */}
                <div className="divide-y divide-parchment-deep">
                  {liveCartItems.map((item) => {
                    const liveProd = productById.get(item.productId);
                    const maxStock = liveProd?.stock_qty ?? item.quantity;
                    const isMarcelinos =
                      resolveProductBrand(liveProd?.brand_id) === "marcelinos";
                    const lineTotal = Math.max(
                      0,
                      round2(
                        item.unit_price * item.quantity -
                          (item.item_discount_amount || 0)
                      )
                    );

                    return (
                      <div key={item.productId} className="py-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5 min-w-0">
                            {liveProd?.image_url && (
                              <img
                                src={liveProd.image_url}
                                alt={item.name}
                                className="w-10 h-10 rounded-lg object-cover border border-border-warm shrink-0"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="font-bold text-sm text-espresso leading-snug">
                                {item.name}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-xs text-espresso/65 mt-0.5">
                                <span
                                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                    isMarcelinos
                                      ? "bg-amber-100 text-mahogany"
                                      : "bg-pine/10 text-pine"
                                  }`}
                                >
                                  {isMarcelinos ? "Marcelino's" : "La Isla Bonita"}
                                </span>
                                <span>
                                  {formatINR(item.unit_price)} × {item.quantity}
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="font-extrabold text-sm text-mahogany shrink-0">
                            {formatINR(lineTotal)}
                          </div>
                        </div>

                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateQty(
                                  item.productId,
                                  item.quantity - 1
                                )
                              }
                              className="w-11 h-11 rounded-xl border border-border-warm bg-parchment flex items-center justify-center text-mahogany cursor-pointer shrink-0"
                            >
                              <Minus className="w-4 h-4" />
                            </button>
                            <span className="w-8 text-center font-bold text-sm">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              disabled={item.quantity >= maxStock}
                              onClick={() =>
                                handleUpdateQty(
                                  item.productId,
                                  item.quantity + 1
                                )
                              }
                              className="w-11 h-11 rounded-xl bg-mahogany text-parchment flex items-center justify-center disabled:opacity-35 cursor-pointer shrink-0"
                            >
                              <Plus className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-2 min-w-0">
                            <label className="flex items-center gap-1.5 text-xs text-espresso/70 min-w-0">
                              <span className="whitespace-nowrap font-semibold">
                                Item -₹
                              </span>
                              <input
                                type="number"
                                inputMode="decimal"
                                min={0}
                                value={item.item_discount_amount || ""}
                                onChange={(e) =>
                                  handleUpdateItemDiscount(
                                    item.productId,
                                    parseFloat(e.target.value || "0")
                                  )
                                }
                                placeholder="0"
                                className="w-24 min-w-0 h-11 px-2.5 rounded-xl border border-border-warm bg-parchment/60 text-base font-semibold text-right"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateQty(item.productId, 0)
                              }
                              className="w-11 h-11 rounded-xl text-cranberry hover:bg-cranberry/10 flex items-center justify-center cursor-pointer shrink-0"
                              aria-label="Remove item"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Bill Note */}
                <div className="pt-2 border-t border-parchment-deep">
                  <label className="flex items-center gap-1 text-xs font-bold text-mahogany mb-1">
                    <StickyNote className="w-3.5 h-3.5" />
                    Order Note (optional)
                  </label>
                  <input
                    type="text"
                    value={order.notes}
                    onChange={(e) =>
                      setOrder((prev) => ({ ...prev, notes: e.target.value }))
                    }
                    placeholder="Gift wrap, cake message…"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-base"
                  />
                </div>

                {/* Carry Bag Add-On (Decor & Extra Cakes only — ₹25/bag) */}
                {carryBagProduct && hasCarryBagEligibleItem && (
                  <div className="p-3.5 rounded-xl bg-amber-50/80 border border-amber-300/80 flex flex-wrap items-center justify-between gap-2.5">
                    <label className="flex items-center gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        disabled={!carryBagCartItem && carryBagProduct.stock_qty <= 0}
                        checked={Boolean(carryBagCartItem)}
                        onChange={(e) => toggleCarryBag(e.target.checked)}
                        className="w-4 h-4 accent-mahogany rounded cursor-pointer"
                      />
                      <div>
                        <div className="text-xs sm:text-sm font-extrabold text-mahogany">
                          Add Carry Bag (+{formatINR(carryBagProduct.selling_price)} each)
                        </div>
                        <div className="text-[11px] text-espresso/70">
                          {carryBagProduct.stock_qty} left · Added to bill, invoice &amp; email
                        </div>
                      </div>
                    </label>
                    {carryBagCartItem && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateQty(
                              carryBagProduct.id,
                              carryBagCartItem.quantity - 1
                            )
                          }
                          className="w-7 h-7 rounded-lg bg-white border border-border-warm flex items-center justify-center cursor-pointer"
                          aria-label="Decrease carry bags"
                        >
                          <Minus className="w-3.5 h-3.5 text-mahogany" />
                        </button>
                        <span className="w-6 text-center font-mono text-sm font-extrabold text-mahogany">
                          {carryBagCartItem.quantity}
                        </span>
                        <button
                          type="button"
                          disabled={carryBagCartItem.quantity >= carryBagProduct.stock_qty}
                          onClick={() =>
                            handleUpdateQty(
                              carryBagProduct.id,
                              carryBagCartItem.quantity + 1
                            )
                          }
                          className="w-7 h-7 rounded-lg bg-mahogany text-parchment flex items-center justify-center cursor-pointer disabled:opacity-40"
                          aria-label="Increase carry bags"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <span className="ml-1 font-mono text-xs font-extrabold text-pine">
                          +{formatINR(carryBagCartItem.quantity * Number(carryBagProduct.selling_price))}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Brand Subtotals */}
                <div className="p-3.5 rounded-xl bg-parchment border border-border-warm space-y-1 text-sm">
                  {brandSubtotals.marcelinos > 0 && (
                    <div className="flex justify-between text-xs text-mahogany font-semibold">
                      <span>Marcelino&apos;s</span>
                      <span>{formatINR(brandSubtotals.marcelinos)}</span>
                    </div>
                  )}
                  {brandSubtotals.lib > 0 && (
                    <div className="flex justify-between text-xs text-pine font-semibold">
                      <span>La Isla Bonita</span>
                      <span>{formatINR(brandSubtotals.lib)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-base font-extrabold text-espresso pt-1.5 border-t border-border-warm">
                    <span>Subtotal</span>
                    <span className="text-cranberry">
                      {formatINR(totals.subtotalAfterItems)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    setOrder((prev) => ({ ...prev, step: 1 }))
                  }
                  className="w-1/3 py-4 rounded-2xl bg-white border border-border-warm font-bold text-sm text-espresso flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  disabled={order.items.length === 0}
                  onClick={() => {
                    setStepError(null);
                    setOrder((prev) => ({ ...prev, step: 3 }));
                  }}
                  className="flex-1 py-4 px-5 rounded-2xl bg-cranberry hover:bg-cranberry-hover text-white font-extrabold text-base shadow-lg disabled:opacity-45 cursor-pointer flex items-center justify-center gap-2"
                >
                  <span>Next: Customer details</span>
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}

          {/* ================================================================
              STEP 3: CUSTOMER & DISCOUNTS
              ================================================================ */}
          {order.step === 3 && (
            <div className="space-y-4">
              {/* Customer Card */}
              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-mahogany" />
                    <span className="text-sm font-bold text-mahogany">
                      Customer Details
                    </span>
                    {lookingUpCust && (
                      <span className="text-xs text-espresso/55">
                        Looking up…
                      </span>
                    )}
                    {matchedCustomer && !order.isWalkIn && (
                      <span className="text-[11px] font-bold text-pine bg-pine/10 px-2 py-0.5 rounded-full">
                        Returning
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setOrder((prev) => ({
                        ...prev,
                        isWalkIn: !prev.isWalkIn,
                      }))
                    }
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                      order.isWalkIn
                        ? "bg-mahogany text-parchment"
                        : "bg-parchment border border-border-warm text-espresso"
                    }`}
                  >
                    {order.isWalkIn ? "Walk-in ON" : "Walk-in"}
                  </button>
                </div>

                {!order.isWalkIn && (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <div className="flex items-stretch rounded-xl overflow-hidden bg-parchment/60 border border-border-warm focus-within:ring-2 focus-within:ring-cranberry/40">
                          <span className="px-2.5 flex items-center gap-1 bg-parchment-deep border-r border-border-warm font-mono font-bold text-xs text-mahogany select-none shrink-0">
                            <Phone className="w-3.5 h-3.5 text-espresso/55" />
                            <span>+91</span>
                          </span>
                          <input
                            type="tel"
                            inputMode="numeric"
                            pattern="[0-9]{10}"
                            maxLength={10}
                            value={order.phone}
                            onChange={(e) => {
                              let digits = e.target.value.replace(/\D/g, "");
                              if (digits.length > 10 && digits.startsWith("91")) {
                                digits = digits.slice(2);
                              }
                              setOrder((prev) => ({
                                ...prev,
                                phone: digits.slice(0, 10),
                              }));
                            }}
                            placeholder="10 digits only"
                            className="w-full px-3 py-3 bg-transparent text-base font-mono focus:outline-none"
                          />
                          {order.phone.length > 0 && (
                            <span
                              className={`pr-2.5 flex items-center text-[11px] font-bold shrink-0 ${
                                order.phone.length === 10
                                  ? "text-pine"
                                  : "text-cranberry"
                              }`}
                            >
                              {order.phone.length === 10
                                ? "✓ 10/10"
                                : `${order.phone.length}/10`}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="relative">
                        <User className="w-4 h-4 text-espresso/45 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={order.name}
                          onChange={(e) =>
                            setOrder((prev) => ({
                              ...prev,
                              name: e.target.value,
                            }))
                          }
                          placeholder="Customer name"
                          className="w-full pl-9 pr-3 py-3 rounded-xl bg-parchment/60 border border-border-warm text-base"
                        />
                      </div>
                    </div>

                    {matchedCustomer &&
                      matchedCustomer.default_discount_type !== "none" &&
                      matchedCustomer.default_discount_value > 0 && (
                        <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-pine/10 border border-pine/25 text-xs text-pine">
                          <span>
                            <strong>{matchedCustomer.name}</strong> has a{" "}
                            <strong>
                              {matchedCustomer.default_discount_type === "percent"
                                ? `${matchedCustomer.default_discount_value}%`
                                : formatINR(
                                    matchedCustomer.default_discount_value
                                  )}
                            </strong>{" "}
                            default discount
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setOrder((prev) => ({
                                ...prev,
                                applyCustomerDefault:
                                  !prev.applyCustomerDefault,
                              }))
                            }
                            className="font-bold underline shrink-0 cursor-pointer"
                          >
                            {order.applyCustomerDefault ? "Remove" : "Apply"}
                          </button>
                        </div>
                      )}

                    {/* Prominent Email Field + One-Tap "No email" */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-bold text-mahogany">
                          Email the invoice (recommended)
                        </label>
                        {order.email.trim() && (
                          <button
                            type="button"
                            onClick={() =>
                              setOrder((prev) => ({
                                ...prev,
                                email: "",
                                emailConfirmed: false,
                              }))
                            }
                            className="text-xs font-bold text-espresso/65 hover:text-cranberry cursor-pointer"
                          >
                            No email
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-espresso/45 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          value={order.email}
                          onChange={(e) =>
                            setOrder((prev) => ({
                              ...prev,
                              email: e.target.value,
                              emailConfirmed: false,
                            }))
                          }
                          placeholder="customer@gmail.com"
                          className="w-full pl-9 pr-3 py-3 rounded-xl bg-parchment/60 border border-border-warm text-base"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Discounts & Coupons Card */}
              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-mahogany flex items-center gap-1.5">
                    <Tag className="w-4 h-4 text-cranberry" />
                    Discounts &amp; Coupons
                  </h3>
                  <span className="text-[11px] font-semibold text-espresso/60">
                    {settings.discount_stacking === "stack"
                      ? "Stackable"
                      : "Best-of"}
                    {!isAdmin
                      ? ` · Limit ${settings.staff_max_discount_percent}%`
                      : ""}
                  </span>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={order.couponInput}
                    onChange={(e) =>
                      setOrder((prev) => ({
                        ...prev,
                        couponInput: e.target.value.toUpperCase(),
                      }))
                    }
                    placeholder="Coupon code (e.g. XMAS10)"
                    className="min-w-0 flex-1 h-11 px-3.5 rounded-xl bg-parchment/60 border border-border-warm font-mono text-base uppercase"
                  />
                  {appliedCoupon ? (
                    <button
                      type="button"
                      onClick={() => {
                        setAppliedCoupon(null);
                        setOrder((prev) => ({ ...prev, couponInput: "" }));
                        setCouponError(null);
                      }}
                      className="h-11 px-4 rounded-xl bg-parchment border border-border-warm text-xs font-bold text-cranberry cursor-pointer shrink-0"
                    >
                      Remove
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleApplyCoupon()}
                      className="h-11 px-4 rounded-xl bg-mahogany text-parchment text-xs font-bold cursor-pointer shrink-0"
                    >
                      Apply
                    </button>
                  )}
                </div>

                {activeCoupons.length > 0 && !appliedCoupon && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeCoupons.slice(0, 4).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleApplyCoupon(c.code)}
                        className="px-2.5 py-1.5 rounded-lg bg-parchment hover:bg-parchment-deep border border-border-warm text-[11px] font-bold text-mahogany cursor-pointer"
                      >
                        {c.code}
                      </button>
                    ))}
                  </div>
                )}

                {couponError && (
                  <p className="text-xs text-cranberry font-medium">
                    {couponError}
                  </p>
                )}

                {/* Manual Discount (% or ₹) + OPTIONAL Reason */}
                <div className="pt-2 border-t border-parchment-deep space-y-2">
                  <div className="flex flex-wrap items-stretch gap-2">
                    <div className="inline-flex h-11 rounded-xl border border-border-warm overflow-hidden shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setOrder((prev) => ({ ...prev, manualMode: "flat" }))
                        }
                        className={`px-3 h-full text-xs font-bold cursor-pointer whitespace-nowrap ${
                          order.manualMode === "flat"
                            ? "bg-mahogany text-parchment"
                            : "bg-parchment text-espresso"
                        }`}
                      >
                        ₹ Flat
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setOrder((prev) => ({
                            ...prev,
                            manualMode: "percent",
                          }))
                        }
                        className={`px-3 h-full text-xs font-bold cursor-pointer flex items-center gap-0.5 whitespace-nowrap ${
                          order.manualMode === "percent"
                            ? "bg-mahogany text-parchment"
                            : "bg-parchment text-espresso"
                        }`}
                      >
                        <Percent className="w-3 h-3" />%
                      </button>
                    </div>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      value={order.manualValue}
                      onChange={(e) =>
                        setOrder((prev) => ({
                          ...prev,
                          manualValue: e.target.value,
                        }))
                      }
                      placeholder={
                        order.manualMode === "percent"
                          ? "Manual % off"
                          : "Manual ₹ off"
                      }
                      className="min-w-0 flex-1 basis-32 h-11 px-3 rounded-xl bg-parchment/60 border border-border-warm text-base font-semibold"
                    />
                  </div>

                  {totals.manualDiscount > 0 && (
                    <input
                      type="text"
                      value={order.manualReason}
                      onChange={(e) =>
                        setOrder((prev) => ({
                          ...prev,
                          manualReason: e.target.value,
                        }))
                      }
                      placeholder="Discount reason (optional)"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-parchment/60 border border-border-warm text-sm"
                    />
                  )}
                </div>

                {/* Admin PIN Gate */}
                {needsAdminPin && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-amber-950">
                      <Lock className="w-4 h-4 text-amber-700" />
                      <span>
                        Discount ({totals.totalDiscountPercent.toFixed(1)}%)
                        exceeds {settings.staff_max_discount_percent}% — Admin
                        PIN required
                      </span>
                    </div>
                    {approvalStillValid ? (
                      <div className="text-xs font-bold text-pine flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4" />
                        Admin PIN approved
                      </div>
                    ) : (
                      <div className="flex gap-2">
                        <input
                          type="password"
                          inputMode="numeric"
                          value={adminPinInput}
                          onChange={(e) => setAdminPinInput(e.target.value)}
                          placeholder="Admin PIN"
                          className="min-w-0 flex-1 h-11 px-3 rounded-xl bg-white border border-amber-300 text-base tracking-widest"
                        />
                        <button
                          type="button"
                          disabled={verifyingPin || !adminPinInput.trim()}
                          onClick={handleVerifyPin}
                          className="h-11 px-4 rounded-xl bg-amber-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          {verifyingPin ? "Checking…" : "Approve"}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Totals Preview */}
              <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-1.5 text-sm shadow-xs">
                <div className="flex justify-between text-espresso/75">
                  <span>Subtotal</span>
                  <span className="font-semibold">
                    {formatINR(totals.subtotalAfterItems)}
                  </span>
                </div>
                {totals.billDiscount > 0 && (
                  <div className="flex justify-between text-pine text-xs font-semibold">
                    <span>Discount ({totals.appliedDiscountSource})</span>
                    <span>-{formatINR(totals.billDiscount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-xl font-extrabold text-mahogany pt-2 border-t border-border-warm">
                  <span>Total to Pay</span>
                  <span className="text-cranberry">
                    {formatINR(totals.finalTotal)}
                  </span>
                </div>
              </div>

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    setOrder((prev) => ({ ...prev, step: 2 }))
                  }
                  className="w-1/3 py-4 rounded-2xl bg-white border border-border-warm font-bold text-sm text-espresso flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={handleProceedToStep4}
                  className="flex-1 py-4 px-5 rounded-2xl bg-cranberry hover:bg-cranberry-hover text-white font-extrabold text-base shadow-lg cursor-pointer flex items-center justify-center gap-2"
                >
                  <span>Confirm order · {formatINR(totals.finalTotal)}</span>
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}

          {/* ================================================================
              STEP 4: PAYMENT (UPI / CASH / SPLIT ONLY — NO CARD)
              ================================================================ */}
          {order.step === 4 && (
            <div className="space-y-4">
              {/* Customer Screen Status & Pairing Pill (Phase 5) */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-white border border-border-warm text-xs">
                <div className="flex items-center gap-2">
                  <Monitor
                    className={`w-4 h-4 ${
                      pairedDisplay ? "text-pine" : "text-espresso/45"
                    }`}
                  />
                  {pairedDisplay ? (
                    <span className="font-semibold text-pine">
                      Paired to {pairedDisplay.label} (code {pairedDisplay.code})
                    </span>
                  ) : (
                    <span className="font-semibold text-espresso/70">
                      Customer screen: Not connected
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {pairedDisplay ? (
                    <button
                      type="button"
                      onClick={handleDisconnectDisplay}
                      className="px-2.5 py-1 rounded-lg bg-parchment hover:bg-parchment-deep border border-border-warm font-bold text-espresso/75 cursor-pointer"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setPairError(null);
                        setPairModalOpen(true);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-mahogany text-parchment font-bold cursor-pointer"
                    >
                      Connect Screen
                    </button>
                  )}
                  <span className="font-mono text-[11px] text-mahogany font-bold">
                    {order.paymentRef}
                  </span>
                </div>
              </div>

              {/* Carry Bag Add-On at Payment (Decor & Extra Cakes only — ₹25/bag) */}
              {carryBagProduct && hasCarryBagEligibleItem && (
                <div className="p-3.5 rounded-2xl bg-amber-50/90 border border-amber-300 flex flex-wrap items-center justify-between gap-2.5 shadow-xs">
                  <label className="flex items-center gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={!carryBagCartItem && carryBagProduct.stock_qty <= 0}
                      checked={Boolean(carryBagCartItem)}
                      onChange={(e) => toggleCarryBag(e.target.checked)}
                      className="w-4 h-4 accent-mahogany rounded cursor-pointer"
                    />
                    <div>
                      <div className="text-xs sm:text-sm font-extrabold text-mahogany">
                        Add Carry Bag (+{formatINR(carryBagProduct.selling_price)} each)
                      </div>
                      <div className="text-[11px] text-espresso/70">
                        {carryBagProduct.stock_qty} left · Updates live bill, QR, invoice &amp; email
                      </div>
                    </div>
                  </label>
                  {carryBagCartItem && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateQty(
                            carryBagProduct.id,
                            carryBagCartItem.quantity - 1
                          )
                        }
                        className="w-7 h-7 rounded-lg bg-white border border-border-warm flex items-center justify-center cursor-pointer"
                        aria-label="Decrease carry bags"
                      >
                        <Minus className="w-3.5 h-3.5 text-mahogany" />
                      </button>
                      <span className="w-6 text-center font-mono text-sm font-extrabold text-mahogany">
                        {carryBagCartItem.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={carryBagCartItem.quantity >= carryBagProduct.stock_qty}
                        onClick={() =>
                          handleUpdateQty(
                            carryBagProduct.id,
                            carryBagCartItem.quantity + 1
                          )
                        }
                        className="w-7 h-7 rounded-lg bg-mahogany text-parchment flex items-center justify-center cursor-pointer disabled:opacity-40"
                        aria-label="Increase carry bags"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <span className="ml-1 font-mono text-xs font-extrabold text-pine">
                        +{formatINR(carryBagCartItem.quantity * Number(carryBagProduct.selling_price))}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Payment Mode Switcher: UPI (Default) | Cash | Split */}
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: "UPI", label: "UPI", icon: Smartphone },
                    { id: "Cash", label: "Cash", icon: Banknote },
                    { id: "Split", label: "Split", icon: Split },
                  ] as const
                ).map((m) => {
                  const Icon = m.icon;
                  const active = order.paymentMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        setOrder((prev) => ({ ...prev, paymentMode: m.id }))
                      }
                      className={`flex flex-col items-center justify-center gap-1 py-3.5 rounded-2xl border font-bold text-sm cursor-pointer transition-all ${
                        active
                          ? "bg-mahogany text-parchment border-mahogany shadow-md"
                          : "bg-white text-espresso border-border-warm hover:bg-parchment-deep"
                      }`}
                    >
                      <Icon className="w-5 h-5" />
                      <span>{m.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* UPI Full QR */}
              {order.paymentMode === "UPI" && totals.finalTotal > 0 && (
                <UpiQrCard
                  vpa={effectiveVpa}
                  payeeName={effectivePayee}
                  accountLabel={activeUpi?.label}
                  amount={totals.finalTotal}
                  reference={order.paymentRef}
                  customerName={order.isWalkIn ? "" : order.name}
                  onQrReady={setLiveQrImageUrl}
                  onRazorpayPaid={() => {
                    handlePaymentReceived();
                  }}
                />
              )}

              {/* Cash Tendered & Change Calculator */}
              {order.paymentMode === "Cash" && (
                <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-mahogany">
                      Cash Collection
                    </span>
                    <span className="text-2xl font-extrabold text-cranberry">
                      {formatINR(totals.finalTotal)}
                    </span>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-espresso/75 mb-1">
                      Amount tendered by customer (₹)
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      value={cashTendered}
                      onChange={(e) => setCashTendered(e.target.value)}
                      placeholder={String(totals.finalTotal)}
                      className="w-full px-4 py-3 rounded-xl bg-parchment border border-border-warm text-lg font-bold"
                    />
                  </div>
                  {cashChangeDue !== null && (
                    <div className="p-3 rounded-xl bg-pine/10 border border-pine/25 flex items-center justify-between text-sm font-bold text-pine">
                      <span>Change due to customer</span>
                      <span className="text-lg">{formatINR(cashChangeDue)}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Split Payment (Step 1: UPI Auto-Verify -> Step 2: Cash Payment Received) */}
              {order.paymentMode === "Split" && (
                <div className="space-y-3">
                  {!splitUpiTicked ? (
                    <>
                      <div className="bg-white rounded-2xl border border-border-warm p-4 space-y-3 shadow-xs">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-bold text-mahogany">
                            Step 1 of 2 · Collect UPI First
                          </span>
                          <span className="text-lg font-extrabold text-cranberry">
                            Total {formatINR(totals.finalTotal)}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-bold text-mahogany mb-1">
                              UPI Amount (₹)
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              min={1}
                              max={Math.max(1, totals.finalTotal - 1)}
                              value={splitUpiInput}
                              onChange={(e) => {
                                setSplitUpiInput(e.target.value);
                                setSplitUpiTicked(false);
                                setSplitCashTicked(false);
                              }}
                              className="w-full px-3.5 py-2.5 rounded-xl bg-parchment border border-border-warm text-base font-bold"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-mahogany mb-1">
                              Remaining Cash (₹)
                            </label>
                            <div className="px-3.5 py-2.5 rounded-xl bg-parchment-deep/70 border border-border-warm text-base font-extrabold text-espresso">
                              {formatINR(splitCashAmount)}
                            </div>
                          </div>
                        </div>
                      </div>

                      {splitUpiAmount >= 1 && (
                        <UpiQrCard
                          amount={splitUpiAmount}
                          reference={order.paymentRef}
                          customerName={order.isWalkIn ? "" : order.name}
                          onQrReady={setLiveQrImageUrl}
                          onRazorpayPaid={() => {
                            setSplitUpiTicked(true);
                            setSplitCashTicked(true);
                          }}
                        />
                      )}
                    </>
                  ) : (
                    <div className="bg-white rounded-3xl border-2 border-pine/40 p-5 space-y-4 shadow-sm">
                      <div className="p-3.5 rounded-2xl bg-pine/12 border border-pine/30 flex items-center gap-2.5 text-pine">
                        <CheckCircle2 className="w-6 h-6 shrink-0" />
                        <div>
                          <div className="font-extrabold text-sm">
                            Step 1 Complete · UPI {formatINR(splitUpiAmount)} Verified!
                          </div>
                          <div className="text-xs opacity-85">
                            Now collect the remaining cash below to finish the order.
                          </div>
                        </div>
                      </div>

                      <div className="text-center py-2 space-y-1">
                        <div className="text-xs font-bold uppercase tracking-wider text-espresso/60">
                          Step 2 of 2 · Collect Remaining Cash
                        </div>
                        <div className="text-4xl font-extrabold text-cranberry">
                          {formatINR(splitCashAmount)}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Payment-First Protection Notice */}
              <div className="flex items-start gap-2 p-3 rounded-xl bg-pine/10 border border-pine/25 text-pine text-xs">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Stock is deducted <strong>automatically</strong> once payment is
                  verified. Cancel anytime with 0 stock deducted.
                </span>
              </div>

              {/* Action Buttons: NO manual button for pure UPI (auto-verifies)! */}
              <div className="space-y-2.5">
                {(order.paymentMode === "Cash" ||
                  totals.finalTotal <= 0 ||
                  (order.paymentMode === "Split" && splitUpiTicked)) && (
                  <button
                    type="button"
                    disabled={
                      submitting ||
                      (order.paymentMode === "Split" &&
                        (!splitValid || !splitUpiTicked))
                    }
                    onClick={handlePaymentReceived}
                    className="w-full py-4 px-5 rounded-2xl bg-pine hover:bg-pine/90 text-white font-extrabold text-base shadow-xl disabled:opacity-45 cursor-pointer flex items-center justify-center gap-2"
                  >
                    <CheckCircle2 className="w-5 h-5" />
                    <span>
                      {submitting
                        ? "Confirming Sale…"
                        : order.paymentMode === "Split"
                          ? `Payment Received (Cash ${formatINR(splitCashAmount)}) · Complete Order`
                          : `Payment Received (Cash) · ${formatINR(totals.finalTotal)}`}
                    </span>
                  </button>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() =>
                      setOrder((prev) => ({ ...prev, step: 3 }))
                    }
                    className="py-3.5 rounded-xl bg-white border border-border-warm font-bold text-sm text-espresso flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Cancel this order? No stock has been deducted."
                        )
                      ) {
                        markPendingOrderCancelled(order.pendingOrderId);
                        resetEntireOrder("Order cancelled — 0 stock deducted.");
                      }
                    }}
                    className="py-3.5 rounded-xl bg-cranberry/10 border border-cranberry/25 font-bold text-sm text-cranberry cursor-pointer"
                  >
                    Cancel order
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Quick-Add Product Modal for Unknown Scanned Barcode */}
      <ProductFormModal
        open={quickAddOpen}
        editingProduct={null}
        existingProducts={products}
        isAdmin={isAdmin}
        initialSku={quickAddSku}
        onClose={() => setQuickAddOpen(false)}
        onSave={handleQuickAddProduct}
      />

      {/* Phase 5: Pair Customer Display Modal */}
      {pairModalOpen && (
        <div className="fixed inset-0 z-50 bg-espresso/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl border border-border-warm p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-mahogany/10 text-mahogany flex items-center justify-center">
                <Monitor className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-serif text-lg font-bold text-mahogany">
                  Connect Customer Screen
                </h3>
                <p className="text-xs text-espresso/65">
                  Open <code>/display</code> on the laptop and enter its 6-digit
                  code.
                </p>
              </div>
            </div>

            {pairError && (
              <div className="p-2.5 rounded-xl bg-cranberry/10 border border-cranberry/30 text-xs font-semibold text-cranberry">
                {pairError}
              </div>
            )}

            <form onSubmit={handlePairDisplay} className="space-y-3">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                autoFocus
                value={pairCodeInput}
                onChange={(e) =>
                  setPairCodeInput(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                placeholder="6-digit code (e.g. 482915)"
                className="w-full px-4 py-3 rounded-xl bg-parchment border border-border-warm font-mono text-2xl text-center tracking-[0.35em] font-bold text-mahogany"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPairModalOpen(false)}
                  className="flex-1 py-2.5 rounded-xl bg-parchment border border-border-warm font-bold text-xs text-espresso cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pairingBusy || pairCodeInput.length !== 6}
                  className="flex-1 py-2.5 rounded-xl bg-cranberry hover:bg-cranberry-hover text-white font-bold text-xs disabled:opacity-50 cursor-pointer"
                >
                  {pairingBusy ? "Connecting…" : "Connect"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full-Screen Sale Confirmed Success View */}
      {confirmedInvoice && (
        <div className="fixed inset-0 z-50 bg-pine text-white flex flex-col items-center justify-between p-6 sm:p-10 overflow-y-auto">
          <div className="flex-1 flex flex-col items-center justify-center text-center max-w-lg w-full space-y-6 py-6">
            <div className="w-24 h-24 rounded-full bg-white/15 flex items-center justify-center shadow-2xl">
              <CheckCircle2 className="w-14 h-14 text-white" />
            </div>

            <div className="space-y-2">
              <h2 className="font-serif text-3xl sm:text-5xl font-bold leading-tight">
                {confirmedInvoice.customer_name &&
                confirmedInvoice.customer_name.toLowerCase() !== "walk-in customer"
                  ? `${confirmedInvoice.customer_name}'s order is successfully done!`
                  : "Order is successfully done!"}
              </h2>
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-white/15 text-gold font-mono text-base sm:text-lg font-extrabold">
                <span>Order #{confirmedInvoice.invoice_number}</span>
                <span>·</span>
                <span>{confirmedInvoice.payment_mode}</span>
              </div>
            </div>

            <div className="text-5xl sm:text-6xl font-extrabold tracking-tight text-white">
              {formatINR(confirmedInvoice.final_total)}
            </div>

            {confirmedInvoice.customer_email && (
              <div className="px-4 py-2.5 rounded-2xl bg-white/12 text-xs sm:text-sm font-semibold flex items-center gap-2">
                <Mail className="w-4 h-4 shrink-0" />
                <span>
                  {emailStatus === "sending" &&
                    `Emailing invoice to ${confirmedInvoice.customer_email}…`}
                  {emailStatus === "sent" &&
                    `Invoice emailed to ${confirmedInvoice.customer_email}`}
                  {emailStatus === "failed" &&
                    (emailMsg || "Email queued for retry")}
                </span>
                {emailStatus === "failed" && (
                  <button
                    type="button"
                    onClick={async () => {
                      setEmailStatus("sending");
                      const res = await sendAndTrackInvoiceEmail(
                        confirmedInvoice,
                        settings
                      );
                      setEmailStatus(res.sent ? "sent" : "failed");
                      setEmailMsg(res.error ?? null);
                    }}
                    className="underline font-extrabold ml-1 cursor-pointer"
                  >
                    Resend
                  </button>
                )}
              </div>
            )}

            <div className="w-full max-w-md space-y-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmedInvoice(null)}
                className="w-full py-5 px-6 rounded-2xl bg-white hover:bg-parchment text-pine font-extrabold text-lg sm:text-xl shadow-2xl flex items-center justify-center gap-2.5 cursor-pointer"
              >
                <span>Move to Next Order</span>
                <ArrowRight className="w-6 h-6" />
              </button>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => downloadInvoicePdf(confirmedInvoice, settings)}
                  className="py-3 px-2 rounded-xl bg-white/12 hover:bg-white/20 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <FileDown className="w-4 h-4" />
                  <span>PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => printThermalReceipt(confirmedInvoice, settings)}
                  className="py-3 px-2 rounded-xl bg-white/12 hover:bg-white/20 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print</span>
                </button>
                <a
                  href={buildWhatsAppShareUrl(confirmedInvoice, settings)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3 px-2 rounded-xl bg-white/12 hover:bg-white/20 text-white font-bold text-xs flex items-center justify-center gap-1.5"
                >
                  <Share2 className="w-4 h-4" />
                  <span>WhatsApp</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
