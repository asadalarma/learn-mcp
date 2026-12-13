-- 0005: the catalog gets a current price, so create_order can copy it onto the sale.
-- order_items.unit_price stays the price AT THE TIME OF SALE (a copy on purpose, step 5).
-- list_price is only the price for NEW sales: changing it never rewrites old orders.

ALTER TABLE products ADD COLUMN list_price numeric(10,2);

-- Backfill from each product's most recent sale.
UPDATE products p
SET list_price = latest.unit_price
FROM (
  SELECT DISTINCT ON (i.org_id, i.product_id) i.org_id, i.product_id, i.unit_price
  FROM order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
  ORDER BY i.org_id, i.product_id, o.order_date DESC, o.order_id DESC
) latest
WHERE p.org_id = latest.org_id AND p.product_id = latest.product_id;

UPDATE products SET list_price = 0 WHERE list_price IS NULL;
ALTER TABLE products ALTER COLUMN list_price SET NOT NULL;
ALTER TABLE products ADD CONSTRAINT products_list_price_check CHECK (list_price >= 0);
