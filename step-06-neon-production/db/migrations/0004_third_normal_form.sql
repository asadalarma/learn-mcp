-- 0004: THIRD NORMAL FORM. Rule: no column depends on another NON-key column.
-- Still broken in 2NF:
--   orders_2nf: customer_name and customer_city depend on customer_email, not on the order
--               (order_id -> customer_email -> customer_city is a chain).
--   products_2nf: the category is a fact about a category, repeated per product.
-- Fix: customers and categories get their own tables. Every table has org_id (the
-- company from step 4) IN ITS KEYS, so a foreign key can never point at another
-- company's row.
--
-- One copy on purpose: order_items.unit_price repeats the product's price at the time
-- of sale. That breaks 3NF deliberately: a later price change must not rewrite history.

CREATE TABLE categories (
  org_id      text NOT NULL,
  category_id integer GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE customers (
  org_id      text NOT NULL,
  customer_id integer GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL,
  email       text NOT NULL CHECK (email LIKE '%_@_%'),
  city        text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE products (
  org_id      text NOT NULL,
  product_id  integer GENERATED ALWAYS AS IDENTITY,
  category_id integer NOT NULL,
  name        text NOT NULL,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id       text NOT NULL,
  order_id     integer GENERATED ALWAYS AS IDENTITY,
  order_number text NOT NULL,
  customer_id  integer NOT NULL,
  order_date   date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_number),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text NOT NULL,
  order_id   integer NOT NULL,
  product_id integer NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)   REFERENCES orders   (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Load the demo company from the 2NF tables.
INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, product_category FROM staging.products_2nf ORDER BY 1, 2;

-- A customer has ONE city: their most recent one (the older spelling is the anomaly).
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email) org_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_email, order_date DESC;

INSERT INTO products (org_id, category_id, name)
SELECT p.org_id, c.category_id, p.product_name
FROM staging.products_2nf p
JOIN categories c ON c.org_id = p.org_id AND c.name = p.product_category
ORDER BY p.product_name;

INSERT INTO orders (org_id, order_number, customer_id, order_date)
SELECT o.org_id, o.order_id, c.customer_id, o.order_date
FROM staging.orders_2nf o
JOIN customers c ON c.org_id = o.org_id AND c.email = o.customer_email
ORDER BY o.order_id;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf l
JOIN orders   o ON o.org_id = l.org_id AND o.order_number = l.order_id
JOIN products p ON p.org_id = l.org_id AND p.name = l.product_name;
