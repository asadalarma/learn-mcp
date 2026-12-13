-- 0001: the messy spreadsheet, loaded as-is into a staging schema.
-- One row per order line. The customer's details and the product's details are
-- repeated on every row, and a few cells hold several products. That is the problem
-- normalization will fix. All of this belongs to the demo company 'demo'.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  row_id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id           text NOT NULL,
  order_id         text NOT NULL,
  order_date       date NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  product_name     text NOT NULL,      -- sometimes "Pen box; Notebook pack" (several products in one cell)
  product_category text NOT NULL,
  product_price    numeric(10,2),      -- NULL when the cell holds several products
  quantity         integer NOT NULL CHECK (quantity > 0)
);

-- Deterministic sample data (no random()), so every learner gets the same rows:
-- 150 orders across 2025 from 12 customers, 16 products in 4 categories.
-- Built-in mess: Lahore Traders changes city in August, grocery prices rise in
-- July, and every 25th order puts two products in one cell.
WITH customers(n, name, email, city) AS (VALUES
  (0,  'Karachi Foods',        'orders@karachifoods.example',        'Karachi'),
  (1,  'Lahore Traders',       'buying@lahoretraders.example',       'Lahore'),
  (2,  'Islamabad Mart',       'stock@islamabadmart.example',        'Islamabad'),
  (3,  'Peshawar Supplies',    'office@peshawarsupplies.example',    'Peshawar'),
  (4,  'Quetta Wholesale',     'sales@quettawholesale.example',      'Quetta'),
  (5,  'Multan Stationers',    'hello@multanstationers.example',     'Multan'),
  (6,  'Faisalabad Textiles',  'orders@faisalabadtextiles.example',  'Faisalabad'),
  (7,  'Sialkot Sports',       'team@sialkotsports.example',         'Sialkot'),
  (8,  'Hyderabad Bakery',     'bake@hyderabadbakery.example',       'Hyderabad'),
  (9,  'Rawalpindi Hardware',  'shop@rawalpindihardware.example',    'Rawalpindi'),
  (10, 'Gujranwala Appliances','info@gujranwalaappliances.example',  'Gujranwala'),
  (11, 'Sukkur Grocers',       'fresh@sukkurgrocers.example',        'Sukkur')
),
products(n, name, category, price) AS (VALUES
  (0,  'Pen box',         'Stationery', 12.50), (1,  'Notebook pack',  'Stationery', 20.00),
  (2,  'Stapler',         'Stationery', 15.00), (3,  'A4 paper ream',  'Stationery',  8.00),
  (4,  'Steel pot',       'Kitchen',    30.00), (5,  'Pressure cooker','Kitchen',    55.00),
  (6,  'Knife set',       'Kitchen',    25.00), (7,  'Plate set',      'Kitchen',    40.00),
  (8,  'Hammer',          'Hardware',   18.00), (9,  'Power drill',    'Hardware',   90.00),
  (10, 'Screw box',       'Hardware',    6.00), (11, 'Paint tin',      'Hardware',   22.00),
  (12, 'Rice 25kg',       'Grocery',    42.00), (13, 'Cooking oil 5L', 'Grocery',    18.00),
  (14, 'Tea 1kg',         'Grocery',    14.00), (15, 'Sugar 10kg',     'Grocery',    11.00)
),
orders AS (
  SELECT o, (o * 7) % 12 AS c, DATE '2025-01-03' + (o * 2 + o % 5) AS d
  FROM generate_series(1, 150) AS o
),
lines AS (
  SELECT o.o, o.c, o.d, l, (o.o * 3 + l * 5) % 16 AS p, 1 + (o.o + l) % 6 AS qty,
         (o.o % 25 = 0 AND o.o % 4 <> 0) AS merged
  FROM orders o, LATERAL generate_series(1, 1 + o.o % 4) AS l
)
INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, product_price, quantity)
SELECT 'demo',
       'S-' || lpad(ln.o::text, 4, '0'),
       ln.d,
       c.name,
       c.email,
       CASE WHEN c.name = 'Lahore Traders' AND ln.d >= DATE '2025-08-01' THEN 'Gujrat' ELSE c.city END,
       CASE WHEN ln.merged AND ln.l = 1 THEN p.name || '; ' || p2.name ELSE p.name END,
       p.category,
       CASE WHEN ln.merged AND ln.l = 1 THEN NULL
            ELSE round(p.price * CASE WHEN p.category = 'Grocery' AND ln.d >= DATE '2025-07-01' THEN 1.10 ELSE 1 END, 2) END,
       ln.qty
FROM lines ln
JOIN customers c ON c.n = ln.c
JOIN products p ON p.n = ln.p
LEFT JOIN products p2 ON ln.merged AND p2.n = (ln.o * 3 + 2 * 5) % 16
WHERE NOT (ln.merged AND ln.l = 2)
ORDER BY ln.o, ln.l;
