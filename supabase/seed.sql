-- Sample seed data for Marcelino's Christmas Stall
INSERT INTO public.products (sku, name, category, weight_size, selling_price, cost_price, stock_qty, low_stock_threshold, shelf_life_days)
VALUES
  ('MRC-CAK-001', 'Rich Rum Plum Cake', 'Cakes', '500g', 550.00, 310.00, 24, 5, 30),
  ('MRC-CAK-002', 'Rich Rum Plum Cake (Large)', 'Cakes', '1kg', 1050.00, 590.00, 12, 4, 30),
  ('MRC-CAK-003', 'Classic Fruit Cake (Alcohol-Free)', 'Cakes', '500g', 480.00, 260.00, 18, 5, 21),
  ('MRC-CAK-004', 'Spiced Gingerbread Loaf', 'Cakes', '350g', 320.00, 175.00, 15, 5, 14),
  ('MRC-CND-001', 'Cinnamon Pine Soy Candle', 'Candles', '200g Jar', 380.00, 190.00, 20, 5, NULL),
  ('MRC-CND-002', 'Vanilla Mulled Wine Pillar Candle', 'Candles', '150g', 260.00, 130.00, 4, 5, NULL),
  ('MRC-DEC-001', 'Handcrafted Star Wreath', 'Decor', '30cm', 450.00, 220.00, 10, 3, NULL),
  ('MRC-GFT-001', 'Marcelino''s Festive Gift Hamper', 'Gifts', 'Assorted Box', 1499.00, 850.00, 8, 3, 21)
ON CONFLICT DO NOTHING;

INSERT INTO public.coupons (code, description, discount_type, discount_value, min_order_amount, max_uses, per_customer_limit)
VALUES
  ('XMAS10', '10% off festive orders above ₹1000', 'min_order_percent', 10, 1000, 200, 2),
  ('WELCOME50', 'Flat ₹50 off on any order', 'flat', 50, 300, 100, 1)
ON CONFLICT (code) DO NOTHING;
