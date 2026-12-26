CREATE TABLE actors (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), space uuid NOT NULL,
 role text NOT NULL CHECK(role IN ('customer','restaurant','rider','admin')),
 name text NOT NULL, capacity int NOT NULL DEFAULT 0 CHECK(capacity BETWEEN 0 AND 10),
 lat float8 NOT NULL, lng float8 NOT NULL, menu jsonb NOT NULL DEFAULT '[]',
 demo boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX actor_space ON actors(space,role);
CREATE TABLE locations(
 rider_id uuid PRIMARY KEY REFERENCES actors, space uuid NOT NULL,
 lat float8 NOT NULL, lng float8 NOT NULL, seen_at timestamptz NOT NULL,
 sample_at timestamptz NOT NULL, online boolean NOT NULL
) WITH (fillfactor=80);
CREATE INDEX active_locations ON locations(space,seen_at) WHERE online;
CREATE TABLE slots(
 rider_id uuid REFERENCES actors, slot int NOT NULL, PRIMARY KEY(rider_id,slot)
);
CREATE TABLE orders(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), space uuid NOT NULL,
 customer_id uuid NOT NULL REFERENCES actors, restaurant_id uuid NOT NULL REFERENCES actors,
 rider_id uuid REFERENCES actors, status text NOT NULL DEFAULT 'PLACED'
 CHECK(status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
 total int NOT NULL CHECK(total>0), items jsonb NOT NULL, payment text NOT NULL DEFAULT 'PENDING',
 lat float8 NOT NULL,lng float8 NOT NULL, address text NOT NULL, reason text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 promised_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '35 minutes',
 ready_at timestamptz, assigned_at timestamptz, picked_at timestamptz, finished_at timestamptz,
 dispatch text NOT NULL DEFAULT 'IDLE', retries int NOT NULL DEFAULT 0, surge boolean NOT NULL DEFAULT false,
 CHECK(status IN ('PLACED','CANCELLED') OR payment='PAID'),
 CHECK(status NOT IN ('PICKED_UP','DELIVERED') OR rider_id IS NOT NULL)
);
CREATE INDEX kitchen ON orders(restaurant_id,created_at DESC);
CREATE INDEX buyer ON orders(customer_id,created_at DESC);
CREATE INDEX driver ON orders(rider_id,status);
CREATE INDEX overview ON orders(space,created_at DESC);
CREATE INDEX pressure ON orders(space) WHERE status='READY' AND rider_id IS NULL;
CREATE TABLE requests(customer_id uuid REFERENCES actors, key text, body jsonb NOT NULL, result jsonb, PRIMARY KEY(customer_id,key));
CREATE TABLE payments(event_id text PRIMARY KEY, order_id uuid UNIQUE NOT NULL REFERENCES orders, amount int NOT NULL, received_at timestamptz DEFAULT now());
CREATE TABLE offers(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders,
 rider_id uuid NOT NULL, slot int NOT NULL, FOREIGN KEY (rider_id,slot) REFERENCES slots,
 state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','ACCEPTED','EXPIRED','CANCELLED','DONE')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 seconds',
 closed_at timestamptz
);
CREATE UNIQUE INDEX one_active_order ON offers(order_id) WHERE state IN ('PENDING','ACCEPTED');
CREATE UNIQUE INDEX one_slot ON offers(rider_id,slot) WHERE state IN ('PENDING','ACCEPTED');
CREATE INDEX prior_offers ON offers(order_id,rider_id,closed_at);
CREATE INDEX live_rider_offers ON offers(rider_id) WHERE state='PENDING';
CREATE TABLE jobs(order_id uuid PRIMARY KEY REFERENCES orders, due timestamptz NOT NULL DEFAULT clock_timestamp(), failures int DEFAULT 0, last_error text);
CREATE INDEX next_job ON jobs(due);
CREATE TABLE events(id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders, kind text NOT NULL, at timestamptz DEFAULT clock_timestamp());
CREATE INDEX order_history ON events(order_id,id);
