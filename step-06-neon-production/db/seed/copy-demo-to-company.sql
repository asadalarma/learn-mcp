-- Copies the demo company's sample data to YOUR company, so your signed-in account
-- sees it. Run with: npm run seed -- <your-org-id>   ($1 below is that id).
-- Safe to run twice: it does nothing if the company already has customers.
-- Statements are separated by the line "-- split".
INSERT INTO categories (org_id, name)
SELECT $1, name FROM categories d WHERE d.org_id = 'demo'
  AND NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1)
-- split
INSERT INTO customers (org_id, name, email, city)
SELECT $1, name, email, city FROM customers d WHERE d.org_id = 'demo'
  AND NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1)
-- split
INSERT INTO products (org_id, category_id, name, list_price)
SELECT $1, nc.category_id, p.name, p.list_price
FROM products p
JOIN categories dc ON dc.org_id = 'demo' AND dc.category_id = p.category_id
JOIN categories nc ON nc.org_id = $1 AND nc.name = dc.name
WHERE p.org_id = 'demo'
  AND NOT EXISTS (SELECT 1 FROM products WHERE org_id = $1)
-- split
INSERT INTO orders (org_id, order_number, customer_id, order_date)
SELECT $1, o.order_number, nc.customer_id, o.order_date
FROM orders o
JOIN customers dc ON dc.org_id = 'demo' AND dc.customer_id = o.customer_id
JOIN customers nc ON nc.org_id = $1 AND nc.email = dc.email
WHERE o.org_id = 'demo'
  AND NOT EXISTS (SELECT 1 FROM orders WHERE org_id = $1)
-- split
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT $1, no.order_id, np.product_id, i.quantity, i.unit_price
FROM order_items i
JOIN orders   do_ ON do_.org_id = 'demo' AND do_.order_id = i.order_id
JOIN orders   no  ON no.org_id = $1 AND no.order_number = do_.order_number
JOIN products dp  ON dp.org_id = 'demo' AND dp.product_id = i.product_id
JOIN products np  ON np.org_id = $1 AND np.name = dp.name
WHERE i.org_id = 'demo'
  AND NOT EXISTS (SELECT 1 FROM order_items WHERE org_id = $1)
-- split
INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city,
                                product_name, product_category, product_price, quantity)
SELECT $1, order_id, order_date, customer_name, customer_email, customer_city,
       product_name, product_category, product_price, quantity
FROM staging.flat_sales WHERE org_id = 'demo'
  AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)
