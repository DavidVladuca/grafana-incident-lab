-- Schema and seed of the shop database. The operator runs this once into the template database "shop_seed"; every run then gets
-- a fresh copy (CREATE DATABASE shop TEMPLATE shop_seed). Object names are neutral on purpose: they show up in logs and spans.
CREATE TABLE products (id int PRIMARY KEY, name text NOT NULL, price int NOT NULL);
INSERT INTO products SELECT g, 'Item ' || g, 40 + g % 200 FROM generate_series(1, 400) g;

CREATE TABLE inventory (sku int PRIMARY KEY, quantity bigint NOT NULL DEFAULT 100000000, reserved bigint NOT NULL DEFAULT 0);
INSERT INTO inventory (sku) SELECT g FROM generate_series(1, 5000) g;

-- Availability on the new release is one query on reservations(sku, status). Without the composite index it is a sequential scan;
-- the table size makes that cost tens of milliseconds on an idle database.
CREATE TABLE reservations (id bigserial PRIMARY KEY, sku int NOT NULL, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
INSERT INTO reservations (sku, status, created_at)
  SELECT 1 + (g::bigint * 7919 % 5000)::int, (ARRAY['confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'released', 'held'])[1 + g % 10], now() - (g % 86400) * interval '1 second'
  FROM generate_series(1, :reservations) g;

CREATE TABLE orders (id bigserial PRIMARY KEY, sku int NOT NULL, status text NOT NULL, checkout_id text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE cart_items (id bigserial PRIMARY KEY, cart text NOT NULL, sku int NOT NULL, quantity int NOT NULL, created_at timestamptz NOT NULL DEFAULT now());

ANALYZE;
