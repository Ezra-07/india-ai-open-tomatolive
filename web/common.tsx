import React, { useEffect, useState, useRef } from "react";
import { ArrowLeft, X } from "lucide-react";
import { motion } from "motion/react";
export type Point = { lat: number; lng: number };
export type Dish = { id: string; name: string; image: number; price: number };
export type Actor = Point & {
  id: string;
  token: string;
  name: string;
  menu: Dish[];
  capacity: number;
};
export type Team = {
  customers: Actor[];
  restaurants: Actor[];
  riders: Actor[];
  admins: Actor[];
};
export type Order = Point & {
  id: string;
  status: string;
  restaurant: string;
  restaurant_id: string;
  total: number;
  dispatch: string;
  payment: string;
  address: string;
  created_at: string;
  assigned_at: string;
  ready_at: string;
  pickup_lat: number;
  pickup_lng: number;
  finished_at: string;
  rider_location: Point | null;
  rider_id: string;
  delay_reason: string;
  eta_minutes: number | null;
  items: { name: string; quantity: number; note: string; unit_price: number }[];
  events: { kind: string; at: string }[];
  promised_at: string;
  reason: string;
};
export type Offer = Point & {
  offer_id: string;
  order_id: string;
  expires_at: string;
  restaurant: string;
  pickup_lat: number;
  pickup_lng: number;
};
export const money = (v: number) =>
  "₹" + (v / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const number = (o: Order) => "#" + o.id.slice(0, 6).toUpperCase();
export const time = (date: string) =>
  new Date(date).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });
export const pretty = (s: string) =>
  s
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());
export async function api(
  path: string,
  user?: Actor,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const r = await fetch("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(user ? { Authorization: "Bearer " + user.token } : {}),
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) {
    if (r.status === 401 && localStorage.getItem("tomato")) {
      localStorage.removeItem("tomato");
      location.hash = "home";
      location.reload();
    }
    throw Error(data.error?.message || "Could not complete this request.");
  }
  return data;
}
export const change = (
  user: Actor,
  o: Order,
  status: string,
  reason?: string,
) => api("orders/" + o.id + "/status", user, { status, reason });
export function useFeed<T>(path: string, user: Actor, interval = 2200) {
  const [data, set] = useState<T>();
  const [error, err] = useState("");
  const [v, bump] = useState(0);
  const source = useRef("");
  useEffect(() => {
    let closed = false,
      timeout: number;
    if (source.current !== path + user.id) {
      set(undefined);
      source.current = path + user.id;
    }
    const read = async () => {
      try {
        const value = await api(path, user);
        if (!closed) {
          set(value);
          err("");
        }
      } catch (e: any) {
        if (!closed) err(e.message);
      }
      if (!closed) timeout = window.setTimeout(read, interval);
    };
    void read();
    return () => {
      closed = true;
      clearTimeout(timeout);
    };
  }, [path, user.id, interval, v]);
  return { data, error, refresh: () => bump((x) => x + 1) };
}
export function Action({
  go,
  children,
  kind = "",
  disabled = false,
}: {
  go: () => Promise<unknown>;
  children: React.ReactNode;
  kind?: string;
  disabled?: boolean;
}) {
  const [busy, set] = useState(false);
  return (
    <button
      disabled={disabled || busy}
      className={"btn " + kind}
      onClick={async () => {
        if (busy) return;
        set(true);
        try {
          await go();
        } catch (e: any) {
          notify(e.message);
        } finally {
          set(false);
        }
      }}
    >
      {busy ? "Working…" : children}
    </button>
  );
}
export function notify(msg: string) {
  window.dispatchEvent(new CustomEvent("tomato-notice", { detail: msg }));
}
export function Notice() {
  const [msg, set] = useState("");
  useEffect(() => {
    let t: number;
    function show(e: any) {
      set(e.detail);
      clearTimeout(t);
      t = window.setTimeout(() => set(""), 5000);
    }
    window.addEventListener("tomato-notice", show);
    return () => {
      window.removeEventListener("tomato-notice", show);
      clearTimeout(t);
    };
  }, []);
  return msg ? (
    <div className="notice" role="alert">
      {msg}
      <button onClick={() => set("")}>
        <X size={16} />
      </button>
    </div>
  ) : null;
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="dialogInner">
        <div className="line">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Back({ label, go }: { label: string; go: () => void }) {
  return (
    <button className="link" onClick={go}>
      <ArrowLeft size={17} />
      {label}
    </button>
  );
}
export function Food({ id }: { id: number }) {
  return (
    <div className="food">
      <i
        style={{
          left: -(id % 4) * 100 + "%",
          top: -Math.floor(id / 4) * 100 + "%",
        }}
      />
    </div>
  );
}
export function IconArt({ id }: { id: number }) {
  return (
    <div
      className="art"
      style={{
        backgroundPosition:
          (id % 2) * 100 + "% " + Math.floor(id / 2) * 100 + "%",
      }}
    />
  );
}
export function Empty({ text, icon = 0 }: { text: string; icon?: number }) {
  return (
    <div className="empty">
      <IconArt id={icon} />
      {text}
    </div>
  );
}
export const Entry = ({ children }: { children: React.ReactNode }) => (
  <motion.div
    initial={{ opacity: 0, y: 8 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ duration: 0.28 }}
  >
    {children}
  </motion.div>
);
export function Items({ o }: { o: Order }) {
  return (
    <div>
      {o.items.map((i, k) => (
        <div key={k} className="item">
          <b>
            {i.quantity} × {i.name}
          </b>
          {i.note && <small>{i.note}</small>}
        </div>
      ))}
    </div>
  );
}
