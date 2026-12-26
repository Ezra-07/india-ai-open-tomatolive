import React, { useState, useEffect, useRef } from "react";
import {
  ChevronRight,
  MapPin,
  Minus,
  Plus,
  ShoppingBag,
  ArrowRight,
  Clock3,
  History,
  Send,
  Star,
  Check,
  Search,
} from "lucide-react";
import {
  Team,
  Order,
  Actor,
  Point,
  api,
  pretty,
  change,
  money,
  number,
  time,
  Action,
  Modal,
  Back,
  Food,
  Entry,
  Items,
  useFeed,
  Empty,
} from "./common";
import { CityMap, Pin } from "./map";
const categories = [
  "Wood-fired pizza · Italian",
  "Burgers · American",
  "Salads · Brunch",
];
const info = [
  "Basil, fior di latte, San Marzano tomatoes",
  "Spicy pepperoni, mozzarella, chilli honey",
  "Genovese pesto, creamy burrata, basil",
  "Slow-roasted garlic, herbs, sea salt",
  "Brioche, cheddar, pickles, house sauce",
  "Golden fried chicken, slaw, garlic mayo",
  "Avocado, crispy garden patty, greens",
  "Crisp potatoes, sea salt, house dip",
  "Chickpeas, greens, avocado, tomatoes",
  "Crushed avocado on toasted sourdough",
  "Fresh basil pesto, parmesan, pine nuts",
  "Seasonal berries, granola, Greek yogurt",
];
export function Customer({ team }: { team: Team }) {
  const user = team.customers[0],
    shops = team.restaurants;
  const [shop, select] = useState<Actor>(),
    [order, track] = useState<string>(),
    [history, show] = useState(false);
  const [search, setSearch] = useState("");
  const feed = useFeed<{ orders: Order[] }>("orders", user, 4500);
  const current = feed.data?.orders.filter((o) => !o.finished_at) || [];
  function view(id: string) {
    track(id);
    show(false);
    window.scrollTo(0, 0);
  }
  if (order)
    return (
      <Tracking
        id={order}
        user={user}
        close={() => {
          track(undefined);
          select(undefined);
          feed.refresh();
        }}
      />
    );
  return (
    <>
      <div className="line sectionTop">
        <div className="eyebrow">
          <MapPin size={16} />
          Bengaluru · Central
        </div>
        <button className="link" onClick={() => show(true)}>
          <History size={17} />
          My orders
        </button>
      </div>
      {feed.error && <p role="alert">{feed.error}</p>}
      {shop ? (
        <Menu
          user={user}
          shop={shop}
          track={view}
          back={() => select(undefined)}
        />
      ) : (
        <>
          {current.map((o) => (
            <button
              className="banner line"
              key={o.id}
              onClick={() => view(o.id)}
            >
              <div>
                <small>
                  {number(o)} · {o.restaurant}
                </small>
                <b>{pretty(o.status)} · Track order</b>
              </div>
              <ChevronRight />
            </button>
          ))}
          <div className="line head">
            <h1>
              What’s cooking<em>?</em>
            </h1>
            <label className="search">
              <Search size={18} />
              <input
                placeholder="Find a restaurant or dish"
                aria-label="Search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          </div>
          <div className="shopgrid">
            {shops.map((s, i) =>
              [s.name, categories[i], ...s.menu.map((m) => m.name)]
                .join(" ")
                .toLowerCase()
                .includes(search.toLowerCase()) ? (
                <button key={s.id} className="shop" onClick={() => select(s)}>
                  <Food id={4 * i} />
                  <div className="line">
                    <h3>{s.name}</h3>
                    <span className="rating">
                      <Star size={13} fill="currentColor" />
                      {[4.8, 4.7, 4.9][i]}
                    </span>
                  </div>
                  <div className="line">
                    <p>{categories[i]}</p>
                    <span className="link">
                      <Clock3 size={15} />
                      25–35 min
                    </span>
                  </div>
                </button>
              ) : null,
            )}
          </div>
          <p className="hint">
            Choose a kitchen to see its menu. All payments in this demo are
            simulated.
          </p>
        </>
      )}
      {history && (
        <Modal title="My orders" close={() => show(false)}>
          {feed.data?.orders.length ? (
            feed.data.orders.map((o) => (
              <button
                key={o.id}
                onClick={() => view(o.id)}
                className="line rowButton"
              >
                <div>
                  <b>{o.restaurant}</b>
                  <small>
                    {number(o)} · {time(o.created_at)} · {pretty(o.status)}
                  </small>
                </div>
                {money(o.total)}
                <ChevronRight size={17} />
              </button>
            ))
          ) : (
            <Empty text="No orders yet." />
          )}
        </Modal>
      )}
    </>
  );
}
function Menu({
  shop,
  user,
  back,
  track,
}: {
  shop: Actor;
  user: Actor;
  back: () => void;
  track: (id: string) => void;
}) {
  const [cart, set] = useState<Record<string, number>>({}),
    [checkout, open] = useState(false),
    [note, edit] = useState("");
  const [address, addr] = useState("Cubbon Road, Bengaluru"),
    [point, pin] = useState<Point>({ lat: user.lat, lng: user.lng });
  const key = useRef(crypto.randomUUID());
  const dishes = shop.menu.filter((m) => cart[m.id] > 0);
  const total = dishes.reduce((s, m) => s + cart[m.id] * m.price, 0);
  function adjust(id: string, n: number) {
    set({ ...cart, [id]: (cart[id] || 0) + n });
    key.current = crypto.randomUUID();
  }
  async function pay() {
    const order = await api(
      "orders",
      user,
      {
        restaurant_id: shop.id,
        items: dishes.map((m, i) => ({
          id: m.id,
          quantity: cart[m.id],
          note: i === 0 ? note : "",
        })),
        address,
        delivery_location: point,
      },
      { "Idempotency-Key": key.current },
    );
    try {
      await api("payments/demo/" + order.id, user, {});
    } finally {
      track(order.id);
    }
  }
  const summary = (
    <>
      {dishes.map((m) => (
        <p key={m.id} className="line">
          <span>
            {cart[m.id]} × {m.name}
          </span>
          {money(m.price * cart[m.id])}
        </p>
      ))}
      <div className="total line">
        Total <b>{money(total)}</b>
      </div>
    </>
  );
  return (
    <Entry>
      <Back go={back} label="All restaurants" />
      <div className="head">
        <h1>{shop.name}</h1>
        <p>{categories[shop.menu[0].image / 4]} · 25–35 min</p>
      </div>
      <div className="split">
        <div className="panel menu">
          {shop.menu.map((m) => (
            <div className="dish" key={m.id}>
              <Food id={m.image} />
              <div>
                <h3>{m.name}</h3>
                <p>{info[m.image]}</p>
                <b>{money(m.price)}</b>
              </div>
              {cart[m.id] ? (
                <div className="qty">
                  <button
                    aria-label={"Remove " + m.name}
                    onClick={() => adjust(m.id, -1)}
                  >
                    <Minus size={16} />
                  </button>
                  {cart[m.id]}
                  <button
                    aria-label={"Add more " + m.name}
                    onClick={() => adjust(m.id, 1)}
                  >
                    <Plus size={16} />
                  </button>
                </div>
              ) : (
                <button
                  className="btn light"
                  aria-label={"Add " + m.name}
                  onClick={() => adjust(m.id, 1)}
                >
                  Add <Plus size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="panel basket">
          <h2>
            <ShoppingBag /> Your bag
          </h2>
          {total ? (
            <>
              {summary}
              <label>
                Kitchen notes
                <input
                  maxLength={200}
                  placeholder="Any special requests?"
                  value={note}
                  onChange={(e) => edit(e.target.value)}
                />
              </label>
              <button className="btn full" onClick={() => open(true)}>
                Checkout <ArrowRight size={18} />
              </button>
            </>
          ) : (
            <Empty text="Add something delicious." />
          )}
        </div>
      </div>
      {checkout && (
        <Modal title="Checkout" close={() => open(false)}>
          {summary}
          <label>
            Delivery address
            <input
              value={address}
              maxLength={250}
              onChange={(e) => addr(e.target.value)}
            />
          </label>
          <p>Tap the map to place the delivery pin.</p>
          <CityMap
            pins={[{ ...point, type: "home", name: "Drop-off" }]}
            choose={pin}
          />
          <p>No real charge. Your payment will be simulated.</p>
          <Action go={pay} disabled={!address.trim()} kind="full">
            Pay {money(total)}
          </Action>
        </Modal>
      )}
    </Entry>
  );
}
function Tracking({
  id,
  user,
  close,
}: {
  id: string;
  user: Actor;
  close: () => void;
}) {
  const [o, set] = useState<Order>(),
    [connected, live] = useState(false);
  const [answered, stamp] = useState("");
  const [answer, reply] = useState(""),
    [question, type] = useState(""),
    [cancel, confirm] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    async function read() {
      try {
        const response = await fetch("/api/orders/" + id + "/track", {
          signal: c.signal,
          headers: { Authorization: "Bearer " + user.token },
        });
        if (!response.ok) throw Error("Disconnected");
        const reader = response
          .body!.pipeThrough(new TextDecoderStream())
          .getReader();
        let pending = "";
        while (!c.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          pending += value;
          const frames = pending.split("\n\n");
          pending = frames.pop()!;
          for (const frame of frames)
            if (frame.startsWith("data: ")) {
              set(JSON.parse(frame.slice(6)));
              live(true);
            }
        }
      } catch {
      } finally {
        if (!c.signal.aborted) {
          live(false);
          setTimeout(() => {
            if (!c.signal.aborted) void read();
          }, 2000);
        }
      }
    }
    void read();
    return () => c.abort();
  }, [id]);
  const ask = async (q: string) => {
    const response = await api("support/ask", user, {
      order_id: id,
      question: q,
    });
    reply(response.answer);
    stamp(new Date().toLocaleTimeString());
    type("");
  };
  if (!o)
    return (
      <>
        <Back label="Restaurants" go={close} />
        <p>Connecting to order…</p>
      </>
    );
  const pins: Pin[] = [
    { lat: o.pickup_lat, lng: o.pickup_lng, type: "shop", name: o.restaurant },
  ];
  if (o.rider_location)
    pins.push({ ...o.rider_location, type: "bike", name: "Rider" });
  pins.push({ lat: o.lat, lng: o.lng, type: "home", name: "Drop-off" });
  const states = [
    "PLACED",
    "ACCEPTED",
    "READY",
    "ASSIGNED",
    "PICKED_UP",
    "DELIVERED",
  ];
  const labels: Record<string, string> = {
    PLACED:
      o.payment === "PAID" ? "Waiting for the kitchen" : "Payment pending",
    ACCEPTED: "In the kitchen",
    READY: o.rider_id ? "Rider assigned" : "Ready for pickup",
    PICKED_UP: "On the way",
    DELIVERED: "Delivered",
    CANCELLED: "Order cancelled",
  };
  return (
    <Entry>
      <div className="line">
        <Back label="Restaurants" go={close} />
        <span className="link">
          <span className={"liveDot " + (connected ? "" : "gray")} />
          {connected ? "Live updates" : "Reconnecting"}
        </span>
      </div>
      <div className="head">
        <small>
          {o.restaurant} · {number(o)}
        </small>
        <h1>{labels[o.status]}</h1>
      </div>
      <div className="split">
        <div className="stack">
          <div className="panel">
            <div className="line">
              <h2>
                {o.eta_minutes
                  ? "About " + o.eta_minutes + " min"
                  : o.finished_at
                    ? pretty(o.status) + " at " + time(o.finished_at)
                    : "ETA pending"}
              </h2>
              <span className="tag">{pretty(o.dispatch)}</span>
            </div>
            <p>
              {o.rider_id && !o.rider_location && !o.finished_at
                ? "Rider signal lost. Waiting for a fresh location."
                : o.address}
            </p>
            <CityMap pins={pins} />
          </div>
          <div className="panel">
            <h2>Ask Tomato</h2>
            {answer && <small>Order update at {answered}</small>}
            <p>{answer || "What would you like to know about this order?"}</p>
            <div className="actions">
              {["Where is my order?", "Why is it late?"].map((q) => (
                <Action kind="soft" key={q} go={() => ask(q)}>
                  {q}
                </Action>
              ))}
            </div>
            <div className="row">
              <input
                placeholder="Ask about this delivery"
                value={question}
                onChange={(e) => type(e.target.value)}
              />
              <Action go={() => ask(question)} disabled={!question.trim()}>
                <Send size={18} />
                Send
              </Action>
            </div>
          </div>
        </div>
        <div className="panel">
          <h2>Order progress</h2>
          {(o.status === "CANCELLED"
            ? o.events.map((e) => e.kind)
            : states
          ).map((s, i) => {
            const e = o.events.find((ev) => ev.kind === s);
            return (
              <div key={s + i} className={"progress " + (e ? "complete" : "")}>
                <i>{e && <Check size={13} />}</i>
                {pretty(s)}
                <small>{e && time(e.at)}</small>
              </div>
            );
          })}
          <Items o={o} />
          <p className="line">
            {pretty(o.payment)} <b>{money(o.total)}</b>
          </p>
          {o.status === "PLACED" && o.payment === "PENDING" && (
            <Action go={() => api("payments/demo/" + o.id, user, {})}>
              Retry payment
            </Action>
          )}
          {["PLACED", "ACCEPTED"].includes(o.status) && (
            <button className="link danger" onClick={() => confirm(true)}>
              Cancel order
            </button>
          )}
          {o.reason && <p>{o.reason}</p>}
        </div>
      </div>
      {cancel && (
        <Modal title="Cancel this order?" close={() => confirm(false)}>
          <p>The kitchen will be notified immediately.</p>
          <Action
            go={async () => {
              await change(user, o, "CANCELLED");
              confirm(false);
            }}
          >
            Confirm cancellation
          </Action>
        </Modal>
      )}
    </Entry>
  );
}
