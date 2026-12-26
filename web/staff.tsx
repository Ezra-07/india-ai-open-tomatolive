import React, { useEffect, useState, useRef } from "react";
import {
  ArrowRight,
  Clock,
  Navigation,
  Radio,
  MapPin,
  Power,
  CheckCircle,
  Activity,
  Store,
} from "lucide-react";
import {
  Team,
  Actor,
  Order,
  Offer,
  Point,
  api,
  change,
  time,
  number,
  money,
  pretty,
  Action,
  Entry,
  Empty,
  Items,
  useFeed,
  Modal,
  notify,
} from "./common";
import { CityMap, Pin } from "./map";
function useTime() {
  const [t, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return t;
}
export function Kitchen({ team }: { team: Team }) {
  const [idx, select] = useState(0),
    shop = team.restaurants[idx];
  const { data, error, refresh } = useFeed<{ orders: Order[] }>(
    "orders",
    shop,
    1800,
  );
  const [cancel, set] = useState<Order>(),
    [reason, edit] = useState("Ingredients unavailable");
  const [archive, toggle] = useState(false);
  const t = useTime();
  const orders = data?.orders || [];
  const waiting = orders.filter(
    (o) => o.payment === "PAID" && o.status === "PLACED",
  );
  const cooking = orders.filter((o) => o.status === "ACCEPTED");
  const ready = orders.filter((o) => o.status === "READY");
  const done = orders.filter((o) => o.finished_at || o.status === "PICKED_UP");
  const before = useRef(0);
  useEffect(() => {
    if (!data) return;
    if (waiting.length > before.current) notify("New ticket at " + shop.name);
    before.current = waiting.length;
  }, [data]);
  return (
    <>
      <div className="line sectionTop">
        <div className="eyebrow">
          <Store size={16} />
          Kitchen
        </div>
        <select
          aria-label="Restaurant"
          value={idx}
          onChange={(e) => select(+e.target.value)}
        >
          {team.restaurants.map((s, i) => (
            <option value={i} key={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <div className="line head">
        <h1>{shop.name}</h1>
        <button className="btn soft" onClick={() => toggle(!archive)}>
          {archive ? "Active tickets" : "History · " + done.length}
        </button>
      </div>
      {error && <p>{error}</p>}
      {archive ? (
        <History orders={done} />
      ) : (
        <div className="columns">
          {[waiting, cooking, ready].map((arr, i) => (
            <section key={i} className={"column c" + i}>
              <h3>
                {["Incoming", "Preparing", "Ready"][i]}{" "}
                <span>{arr.length}</span>
              </h3>
              {arr.length === 0 && (
                <Empty
                  icon={i === 2 ? 2 : 1}
                  text={
                    [
                      "No paid orders waiting",
                      "No orders in preparation",
                      "No orders ready",
                    ][i]
                  }
                />
              )}
              {arr.map((o) => (
                <article key={o.id} className="panel ticket">
                  <div className="line">
                    <b>{number(o)}</b>
                    <small>
                      <Clock size={13} />{" "}
                      {Math.max(
                        0,
                        Math.floor((t - Date.parse(o.created_at)) / 60000),
                      )}{" "}
                      min
                    </small>
                  </div>
                  <Items o={o} />
                  <p className="line">
                    Paid <b>{money(o.total)}</b>
                  </p>
                  {i < 2 ? (
                    <Action
                      kind="full"
                      go={async () => {
                        await change(shop, o, i === 0 ? "ACCEPTED" : "READY");
                        refresh();
                      }}
                    >
                      {i === 0 ? "Accept order" : "Mark ready"}
                      <ArrowRight size={16} />
                    </Action>
                  ) : (
                    <span className="tag">{pretty(o.dispatch)}</span>
                  )}
                  <button className="link danger" onClick={() => set(o)}>
                    {i === 0 ? "Reject order" : "Cancel order"}
                  </button>
                </article>
              ))}
            </section>
          ))}
        </div>
      )}
      {cancel && (
        <Modal
          title={"Cancel " + number(cancel) + "?"}
          close={() => set(undefined)}
        >
          <label>
            Reason
            <input
              maxLength={200}
              value={reason}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <Action
            disabled={!reason.trim()}
            go={async () => {
              await change(shop, cancel, "CANCELLED", reason);
              set(undefined);
              refresh();
            }}
          >
            Confirm cancellation
          </Action>
        </Modal>
      )}
    </>
  );
}
function History({ orders }: { orders: Order[] }) {
  return (
    <div className="panel">
      {orders.length ? (
        orders.map((o) => (
          <div key={o.id} className="line rowButton">
            <div>
              <b>
                {number(o)} · {o.restaurant}
              </b>
              <small>
                {time(o.created_at)} · {money(o.total)}
              </small>
            </div>
            <span>{pretty(o.status)}</span>
          </div>
        ))
      ) : (
        <Empty icon={1} text="No completed orders yet." />
      )}
    </div>
  );
}
const pickup = (o: Order | Offer): Pin => ({
  type: "shop",
  name: o.restaurant,
  lat: o.pickup_lat,
  lng: o.pickup_lng,
});
const home = (o: Order): Pin => ({
  type: "home",
  name: number(o) + " drop-off",
  lat: o.lat,
  lng: o.lng,
});
export function Rider({ team }: { team: Team }) {
  const rider = team.riders[0];
  const [online, on] = useState(false),
    [mode, setMode] = useState("sim");
  const [pos, move] = useState<Point>({ lat: rider.lat, lng: rider.lng });
  const [history, show] = useState(false),
    [issue, err] = useState("");
  const clock = useTime();
  const feed = useFeed<{ orders: Order[] }>("orders", rider, 1800);
  const pending = useFeed<{ offers: Offer[] }>(
    "riders/" + rider.id + "/offers",
    rider,
    1100,
  );
  const all = feed.data?.orders || [],
    trips = all
      .filter((o) => !o.finished_at)
      .sort((a, b) => a.assigned_at.localeCompare(b.assigned_at));
  const pickups = trips.filter((o) => o.status === "READY");
  const route = [...pickups.map(pickup), ...trips.map(home)];
  const offers = (pending.data?.offers || []).filter(
    (o) => Date.parse(o.expires_at) > clock,
  );
  const target = useRef<Pin | undefined>(undefined);
  target.current = route[0] || undefined;
  const last = useRef(pos);
  const send = (p: Point, active: boolean) =>
    api("riders/" + rider.id + "/location", rider, {
      lat: p.lat,
      lng: p.lng,
      online: active,
    });
  useEffect(() => {
    if (!online) return;
    let running = true,
      busy = false;
    const update = async () => {
      if (busy) return;
      busy = true;
      try {
        let p = last.current;
        if (mode === "gps") {
          if (!navigator.geolocation)
            throw Error("GPS requires a secure browser connection.");
          const loc = await new Promise<GeolocationPosition>(
            (resolve, reject) =>
              navigator.geolocation.getCurrentPosition(resolve, reject, {
                timeout: 8000,
                enableHighAccuracy: true,
              }),
          );
          p = { lat: loc.coords.latitude, lng: loc.coords.longitude };
        } else if (target.current) {
          const dest = target.current;
          p = {
            lat: p.lat + (dest.lat - p.lat) * 0.26,
            lng: p.lng + (dest.lng - p.lng) * 0.26,
          };
        }
        if (!running) return;
        await send(p, true);
        last.current = p;
        move(p);
        err("");
      } catch (e: any) {
        err(e.message);
        on(false);
      } finally {
        busy = false;
      }
    };
    void update();
    const interval = setInterval(update, 5000);
    return () => {
      running = false;
      clearInterval(interval);
    };
  }, [online, mode]);
  const pins: Pin[] = [
    { ...pos, type: "bike", name: online ? "Your location" : "Last position" },
    ...route,
  ];
  return (
    <>
      <div className="line sectionTop">
        <span className="eyebrow">
          <Navigation size={16} />
          Rider · {rider.name}
        </span>
        <button className="link" onClick={() => show(!history)}>
          {history ? "Back to route" : "Trip history"}
        </button>
      </div>
      <div className="line head">
        <h1>
          {history
            ? "Trip history"
            : online
              ? "You’re online"
              : "Ready to ride?"}
        </h1>
        {!history && (
          <Action
            kind={online ? "dark" : ""}
            go={async () => {
              if (online) await send(last.current, false);
              on(!online);
            }}
          >
            <Power size={17} />
            {online ? "Go offline" : "Go online"}
          </Action>
        )}
      </div>
      {history ? (
        <History orders={all.filter((o) => o.finished_at)} />
      ) : (
        <div className="split">
          <div className="panel">
            <div className="line">
              <select
                aria-label="Location source"
                disabled={online}
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value);
                  last.current = { lat: rider.lat, lng: rider.lng };
                  move(last.current);
                }}
              >
                <option value="sim">Simulated ride</option>
                <option value="gps">Device GPS</option>
              </select>
              <small>
                {trips.length + offers.length} / {rider.capacity} slots in use
              </small>
            </div>
            <p>
              {issue ||
                feed.error ||
                pending.error ||
                (mode === "sim"
                  ? "Demo movement follows the next stop every five seconds."
                  : "Keep this tab open to share your GPS location.")}
            </p>
            <CityMap pins={pins} />
            {route.map((p, i) => (
              <div className="progress complete" key={i}>
                <i>{i + 1}</i>
                {p.type === "shop" ? "Pick up at " : ""}
                {p.name}
              </div>
            ))}
          </div>
          <div className="stack">
            <div className="panel">
              <h2>
                <Radio size={22} /> Offers
              </h2>
              {offers.length ? (
                offers.map((o) => (
                  <div className="offer" key={o.offer_id}>
                    <div className="line">
                      <b>{o.restaurant}</b>
                      <span className="tag">
                        {Math.ceil((Date.parse(o.expires_at) - clock) / 1000)}s
                        left
                      </span>
                    </div>
                    <small>Order #{o.order_id.slice(0, 6).toUpperCase()}</small>
                    <Action
                      kind="full"
                      go={async () => {
                        await api(
                          "riders/" +
                            rider.id +
                            "/offers/" +
                            o.offer_id +
                            "/accept",
                          rider,
                          {},
                        );
                        pending.refresh();
                        feed.refresh();
                      }}
                    >
                      Accept offer
                    </Action>
                  </div>
                ))
              ) : (
                <Empty
                  icon={2}
                  text={
                    online
                      ? "Looking for nearby orders…"
                      : "Go online to receive offers."
                  }
                />
              )}
            </div>
            {trips.map((o) => (
              <div className="panel" key={o.id}>
                <div className="line">
                  <h3>{o.restaurant}</h3>
                  <small>{number(o)}</small>
                </div>
                <p>
                  <MapPin size={14} /> {o.address}
                </p>
                <Items o={o} />
                <Action
                  kind="full"
                  go={async () => {
                    await change(
                      rider,
                      o,
                      o.status === "READY" ? "PICKED_UP" : "DELIVERED",
                    );
                    feed.refresh();
                  }}
                >
                  <CheckCircle size={17} />
                  {o.status === "READY" ? "Confirm pickup" : "Confirm delivery"}
                </Action>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
type Ops = {
  orders: Order[];
  riders: (Point & { name: string; capacity: number; occupied: number })[];
  queued: number;
  failures: number;
};
export function Admin({ team }: { team: Team }) {
  const user = team.admins[0],
    { data, error } = useFeed<Ops>("ops", user);
  const [detail, inspect] = useState<Order>();
  const orders = data?.orders || [],
    riders = data?.riders || [];
  const reasons = orders
    .filter((o) => o.delay_reason)
    .reduce(
      (acc, o) => ({
        ...acc,
        [o.delay_reason]: (acc[o.delay_reason] || 0) + 1,
      }),
      {} as Record<string, number>,
    );
  return (
    <>
      <div className="eyebrow">
        <Activity size={17} />
        Operations · Bengaluru
      </div>
      <div className="head">
        <h1>City overview</h1>
      </div>
      {error && <p>{error}</p>}
      <div className="stats">
        {[
          ["Active orders", orders.filter((o) => !o.finished_at).length],
          ["Online riders", riders.length],
          ["Dispatch jobs", data?.queued || 0],
          ["Delivered", orders.filter((o) => o.status === "DELIVERED").length],
        ].map(([label, n]) => (
          <div key={label} className="panel">
            <small>{label}</small>
            <strong>{n}</strong>
          </div>
        ))}
      </div>
      <div className="split">
        <div className="panel">
          <h2>Fleet map</h2>
          <CityMap
            pins={riders.map((r) => ({
              ...r,
              type: "bike",
              name: r.name + " · " + r.occupied + "/" + r.capacity,
            }))}
          />
        </div>
        <div className="panel">
          <h2>Delay signals</h2>
          {Object.entries(reasons).map(([name, n]) => (
            <p key={name} className="line">
              {pretty(name)}
              <b>{n}</b>
            </p>
          ))}
          {!Object.keys(reasons).length && (
            <Empty icon={3} text="No delay signals" />
          )}
          <small>Queue failures · {data?.failures || 0}</small>
        </div>
      </div>
      <div className="panel ledger">
        <h2>Order activity</h2>
        {orders.length ? (
          orders.map((o) => (
            <button
              className="line rowButton"
              key={o.id}
              onClick={() =>
                api("orders/" + o.id, user)
                  .then(inspect)
                  .catch((e) => notify(e.message))
              }
            >
              <div>
                <b>
                  {number(o)} · {o.restaurant}
                </b>
                <small>
                  {time(o.created_at)} · {pretty(o.dispatch)}{" "}
                  {o.delay_reason && "· " + pretty(o.delay_reason)}
                </small>
              </div>
              <span className="tag">{pretty(o.status)}</span>
            </button>
          ))
        ) : (
          <Empty text="Orders appear here after checkout." />
        )}
      </div>
      {detail && (
        <Modal
          title={"Timeline · " + number(detail)}
          close={() => inspect(undefined)}
        >
          {detail.events.map((e, i) => (
            <div key={i} className="progress complete">
              <i />
              <b>{pretty(e.kind)}</b>
              <small>{time(e.at)}</small>
            </div>
          ))}
          {detail.delay_reason && <p>{pretty(detail.delay_reason)}</p>}
        </Modal>
      )}
    </>
  );
}
