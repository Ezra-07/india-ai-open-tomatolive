-- Reconstruct historical slot occupancy for each complete simulation from committed rows.
-- Count closures before openings when timestamps tie.
WITH changes AS (
  SELECT rider_id, created_at AS moment, 1 AS delta FROM offers
  UNION ALL
  SELECT rider_id, closed_at, -1 FROM offers WHERE closed_at IS NOT NULL
), occupancy AS (
  SELECT rider_id, sum(delta) OVER (PARTITION BY rider_id ORDER BY moment, delta ROWS UNBOUNDED PRECEDING) AS occupied
  FROM changes
), rider_load AS (
  SELECT a.space, max(o.occupied) AS peak, count(*) FILTER (WHERE o.occupied>a.capacity) AS over_capacity
  FROM occupancy o JOIN actors a ON a.id=o.rider_id GROUP BY a.space
), order_history AS (
  SELECT o.space, o.created_at, o.id, o.status, o.ready_at,
    (SELECT min(created_at) FROM offers WHERE order_id=o.id) AS first_offer,
    (SELECT count(*) FROM events WHERE order_id=o.id AND kind='ASSIGNED') AS assigned,
    EXISTS(SELECT 1 FROM offers f JOIN offers g ON f.order_id=g.order_id AND f.id<g.id
           WHERE f.order_id=o.id AND tstzrange(f.created_at,f.closed_at) && tstzrange(g.created_at,g.closed_at)) AS duplicate
  FROM orders o
)
SELECT min(h.created_at) AS started, count(*) AS orders, count(*) FILTER (WHERE status='DELIVERED') AS delivered,
 count(*) FILTER (WHERE h.assigned>1) AS multi_assigned, count(*) FILTER (WHERE duplicate) AS overlapping_offers,
 r.peak, r.over_capacity,
 round((percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM h.first_offer-h.ready_at)*1000))::numeric,1) AS offer_p95_ms
FROM order_history h JOIN rider_load r USING (space)
GROUP BY h.space,r.peak,r.over_capacity HAVING count(*)>=200 ORDER BY started DESC;
