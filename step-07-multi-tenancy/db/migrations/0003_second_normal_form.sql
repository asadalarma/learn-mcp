-- 0003: SECOND NORMAL FORM. Rule: in a table with a composite key, every other
-- column depends on the WHOLE key.
-- Broken by sales_1nf (key = order + product):
--   order_date, customer_* depend on order_id alone (part of the key)
--   product_category depends on product_name alone (the other part)
-- Fix: split into orders, products, and the order lines that truly need both.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_id       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.products_2nf (
  org_id           text NOT NULL,
  product_name     text NOT NULL,
  product_category text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text NOT NULL,
  order_id     text NOT NULL,
  product_name text NOT NULL,
  quantity     integer NOT NULL CHECK (quantity > 0),
  unit_price   numeric(10,2) NOT NULL,      -- the price at the time of sale (a copy on purpose, see 0004)
  PRIMARY KEY (org_id, order_id, product_name),
  FOREIGN KEY (org_id, order_id)     REFERENCES staging.orders_2nf   (org_id, order_id),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf
SELECT DISTINCT org_id, product_name, product_category FROM staging.sales_1nf;

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_id, product_name, quantity, product_price FROM staging.sales_1nf;
