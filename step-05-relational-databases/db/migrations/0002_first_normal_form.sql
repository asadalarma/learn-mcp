-- 0002: FIRST NORMAL FORM. Rule: one value per cell, no repeating groups.
-- Broken by: flat_sales.product_name holds "Pen box; Notebook pack" in some rows,
-- and product_price is NULL there. Fix: one row per order and product.

CREATE TABLE staging.sales_1nf (
  org_id           text NOT NULL,
  order_id         text NOT NULL,
  order_date       date NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  product_name     text NOT NULL,
  product_category text NOT NULL,
  product_price    numeric(10,2) NOT NULL,
  quantity         integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, product_name)   -- a COMPOSITE key: order + product
);

INSERT INTO staging.sales_1nf
SELECT f.org_id, f.order_id, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(x.name),
       -- A split cell has no price or category of its own: take them from the
       -- closest-in-time sale of the same product.
       CASE WHEN f.product_price IS NULL THEN look.product_category ELSE f.product_category END,
       CASE WHEN f.product_price IS NULL THEN look.product_price    ELSE f.product_price    END,
       f.quantity
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(string_to_array(f.product_name, ';')) AS x(name)
LEFT JOIN LATERAL (
  SELECT g.product_category, g.product_price
  FROM staging.flat_sales g
  WHERE g.org_id = f.org_id AND g.product_name = trim(x.name) AND g.product_price IS NOT NULL
  ORDER BY abs(g.order_date - f.order_date)
  LIMIT 1
) look ON f.product_price IS NULL;
