import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUpRight,
  ArrowRight,
  BookOpen,
  ChevronDown,
  CircleHelp,
  MapPin,
  RotateCcw,
  MousePointerClick,
} from "lucide-react";
import "@fontsource-variable/plus-jakarta-sans/index.css";
import "@fontsource/dm-serif-display/latin-400-italic.css";
import "leaflet/dist/leaflet.css";
import "./style.css";
import { api, IconArt, Team, Notice, notify, Modal, Entry } from "./common";
import { Customer } from "./customer";
import { Kitchen, Rider, Admin } from "./staff";
const names = ["Customer", "Restaurant", "Rider", "Admin"];
const text = [
  "Browse menus, order food and track your delivery.",
  "Manage incoming orders and prep for pickup.",
  "Accept offers and deliver orders around the city.",
  "Monitor live orders, riders and delivery delays.",
];
const guide = [
  "Place an order and complete the mock payment.",
  "Select the same restaurant. Accept the ticket and mark it ready.",
  "Go online, accept within 30 seconds, then confirm pickup and delivery.",
  "Follow the trip, review queues and see delay reasons.",
];
function Brand() {
  return (
    <a href="#home" className="brand">
      <img src="/tomato.svg" alt="" />
      Tomato<span>Live</span>
    </a>
  );
}
function Landing({ open }: { open: () => void }) {
  return (
    <Entry>
      <section className="hero">
        <div className="pizza" />
        <div className="wrap heroInner">
          <div className="intro">
            <div className="kicker">
              <i />
              Interactive demo
            </div>
            <h1>
              Food delivery,
              <br />
              <em>in real time.</em>
            </h1>
            <p>
              Follow an order from the first tap to the last mile. Explore every
              side of Tomato Live.
            </p>
          </div>
          <svg
            className="trail"
            aria-hidden="true"
            viewBox="0 0 260 160"
            fill="none"
          >
            <path
              d="M16 34C-10 125 146 152 135 76C128 26 44 94 135 132Q176 150 243 102"
              stroke="#ec4b35"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray="7 9"
            />
            <path
              d="M15 40S1 24 1 16a14 14 0 0 1 28 0q0 9-14 24"
              fill="#ee3928"
            />
            <circle cx="15" cy="16" r="5" fill="white" />
          </svg>
          <div className="floatChip">
            <IconArt id={2} />
            <div>
              <small>
                <span className="liveDot" /> LIVE TRACKING
              </small>
              <b>On the way</b>
            </div>
          </div>
        </div>
      </section>
      <main className="wrap chooser">
        <div className="line">
          <h2>Choose your role</h2>
          <button className="how" onClick={open}>
            <CircleHelp size={16} />
            How it works
          </button>
        </div>
        <div className="roles">
          {names.map((n, i) => (
            <a className={"role role" + i} key={n} href={"#" + n.toLowerCase()}>
              <div className="line">
                <IconArt id={i} />
                <span className="arrow">
                  <ArrowRight size={21} />
                </span>
              </div>
              <h3>{n}</h3>
              <p>{text[i]}</p>
            </a>
          ))}
        </div>
        <div className="single">
          <MousePointerClick size={17} />
          One-click demo accounts. No sign-up needed.
        </div>
      </main>
    </Entry>
  );
}
function current() {
  return names.findIndex((n) => "#" + n.toLowerCase() === location.hash);
}
function App() {
  const [role, setRole] = useState(current);
  const [help, setHelp] = useState(false),
    [reset, setReset] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  const [team, setTeam] = useState<Team | null>(() =>
    JSON.parse(localStorage.getItem("tomato") || "null"),
  );
  const [error, setError] = useState("");
  useEffect(() => {
    const onhash = () => {
      setRole(current());
      setError("");
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onhash);
    const ping = () =>
      api("health")
        .then((d) => setReady(d.status === "ok"))
        .catch(() => setReady(false));
    void ping();
    const timer = setInterval(ping, 30000);
    return () => {
      window.removeEventListener("hashchange", onhash);
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (role < 0 || team) return;
    const load = async () => {
      const session = localStorage.getItem("tomato");
      const data = session
        ? JSON.parse(session)
        : await api("demo", undefined, {});
      localStorage.setItem("tomato", JSON.stringify(data));
      setTeam(data);
    };
    (navigator.locks ? navigator.locks.request("tomato", load) : load()).catch(
      (e) => setError(e.message),
    );
  }, [role, team]);
  return (
    <>
      <header>
        <div className="wrap nav">
          <Brand />
          <div className="right">
            <span className="system">
              <span className={"liveDot " + (ready ? "" : "gray")} />
              {ready === null
                ? "Connecting"
                : ready
                  ? "System online"
                  : "Reconnecting"}
            </span>
            <a className="docs" href="/docs" target="_blank" rel="noreferrer">
              <BookOpen size={16} /> API docs <ArrowUpRight size={15} />
            </a>
            {role >= 0 && (
              <div className="selector">
                <select
                  aria-label="Switch role"
                  value={role}
                  onChange={(e) =>
                    (location.hash =
                      names[Number(e.target.value)]?.toLowerCase() || "home")
                  }
                >
                  <option value={-1}>All roles</option>
                  {names.map((n, i) => (
                    <option key={n} value={i}>
                      {n}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} />
              </div>
            )}
          </div>
        </div>
      </header>
      {role < 0 ? (
        <Landing open={() => setHelp(true)} />
      ) : (
        <main key={role} className="wrap workspace">
          {!team ? (
            <div className="empty">
              {error || "Preparing your demo…"}
              {error && (
                <button className="btn" onClick={() => location.reload()}>
                  Try again
                </button>
              )}
            </div>
          ) : (
            <Entry>
              {role === 0 ? (
                <Customer team={team} />
              ) : role === 1 ? (
                <Kitchen team={team} />
              ) : role === 2 ? (
                <Rider team={team} />
              ) : (
                <Admin team={team} />
              )}
            </Entry>
          )}
        </main>
      )}
      <footer className="wrap line">
        <span>Tomato Live · Bengaluru</span>
        {team ? (
          <button className="link" onClick={() => setReset(true)}>
            <RotateCcw size={14} />
            New demo session
          </button>
        ) : (
          <span>Interactive demo</span>
        )}
      </footer>
      {help && (
        <Modal title="Try a delivery" close={() => setHelp(false)}>
          <p>
            Use the role switcher or open each role in a new tab in this
            browser. They share one private demo session.
          </p>
          {names.map((n, i) => (
            <a
              key={n}
              className="step"
              href={"#" + n.toLowerCase()}
              onClick={() => setHelp(false)}
            >
              <IconArt id={i} />
              <div>
                <b>{n}</b>
                <p>{guide[i]}</p>
              </div>
              <ArrowUpRight />
            </a>
          ))}
        </Modal>
      )}
      {reset && (
        <Modal title="Start a new session?" close={() => setReset(false)}>
          <p>
            You’ll lose access to this browser’s demo orders. Reload any other
            demo tabs to join the new session.
          </p>
          <button
            className="btn"
            onClick={() => {
              localStorage.removeItem("tomato");
              setTeam(null);
              setReset(false);
              location.hash = "home";
              setRole(-1);
              notify("New session ready");
            }}
          >
            Start fresh
          </button>
        </Modal>
      )}
      <Notice />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
