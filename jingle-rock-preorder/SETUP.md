# La Isla Bonita — Jingle Rock 2026 Pre-Order Website (100% Supabase Unified)

Everything runs on your **existing Supabase project** (`xcnfrsilfjioeczmnrqw`) and connects directly to your live **Cloudflare POS**!

## 1. Run ONE SQL Migration in Supabase
Run `supabase/migrations/005_jingle_rock_preorders.sql` in your **Supabase SQL Editor**.
This automatically:
- Seeds the 6 Marcelino's cake SKUs (`PLUM-250`, `PLUM-500`, `PLUM-1KG`, `WINE-250`, `WINE-500`, `WINE-1KG`) into `public.products`
- Creates the `preorder-screenshots` Supabase Storage bucket
- Enables `submit_jingle_rock_preorder`, `admin_approve_preorder`, `admin_reject_preorder`, `admin_preorder_analytics`, and updates `find_preorder` & `complete_preorder_pickup`

## 2. Host `jingle-rock-preorder/` (Cloudflare Pages / Netlify / Vercel)
- **Root / Base directory:** `jingle-rock-preorder`
- **Build command:** `npm run build`
- **Publish / Output directory:** `dist`
- *(Your public Supabase URL & publishable key are already defaulted in `src/lib/api.ts` — zero secret keys needed!)*

## 3. End-to-End Stall Flow
1. **Customer (`/`):** Picks cakes (10% off), pays 20% Festive Reservation Advance via live UPI QR (uses your active UPI account from POS Settings!), uploads payment screenshot → gets 4-digit **Pickup PIN** + printable invoice. *(0 stock deducted!)*
2. **Admin (`/admin`):** Signs in with existing Supabase Admin email/password → views payment screenshot full-screen → clicks **✅ Approve → Send to POS Pickup**.
3. **Team Member on 18 Dec (Main Cloudflare POS → `Pickup` tab):**
   - Types customer's **4-digit Pickup PIN** (only **APPROVED** orders ever appear; unapproved PINs show *"No approved order found for this PIN. Please check with admin."*).
   - Taps **Collect Balance & Show on Screen** → connected Customer Display (`/display`) immediately shows **"Hello, <Name>!"**, cakes, **80% Balance in HUGE numbers**, and live custom **UPI QR**!
   - Collects balance (UPI / Cash / Split) → taps **Payment Done** → live POS stock deducts, final invoice is created & auto-emailed, and `/display` shows the green Thank You screen!
