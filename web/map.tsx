import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { Point } from "./common";
export type Pin = Point & { type: "shop" | "home" | "bike"; name: string };
export function CityMap({
  pins,
  choose,
}: {
  pins: Pin[];
  choose?: (p: Point) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const [failed, set] = useState(false);
  useEffect(() => {
    const m = L.map(ref.current!, {
      scrollWheelZoom: false,
      attributionControl: true,
    }).setView([12.9716, 77.5946], 14);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    })
      .on("tileerror", () => set(true))
      .on("tileload", () => set(false))
      .addTo(m);
    const obs = new ResizeObserver(() => m.invalidateSize());
    obs.observe(ref.current!);
    if (choose)
      m.on("click", (e) => choose({ lat: e.latlng.lat, lng: e.latlng.lng }));
    return () => {
      obs.disconnect();
      m.remove();
    };
  }, []);
  const previous = useRef("");
  useEffect(() => {
    if (!layer.current || !map.current) return;
    const group = layer.current;
    group.clearLayers();
    const line: L.LatLngTuple[] = pins.map((p) => [p.lat, p.lng]);
    if (!line.length) return;
    if (pins.some((p) => p.type === "home") && pins.length > 1)
      L.polyline(line, { color: "#ed4431", weight: 3, dashArray: "5 8" }).addTo(
        group,
      );
    pins.forEach((p, i) => {
      const el = document.createElement("span");
      el.textContent = p.name;
      const html =
        p.type === "bike"
          ? '<div class="art"></div>'
          : p.type === "shop"
            ? "P"
            : "D";
      L.marker(line[i], {
        icon: L.divIcon({
          className: "pin " + p.type,
          html,
          iconSize: [32, 32],
        }),
        title: p.name,
      })
        .addTo(group)
        .bindTooltip(el);
    });
    if (
      previous.current !== pins.map((p) => p.type).join() ||
      line.some((p) => !map.current!.getBounds().contains(p))
    ) {
      map.current.fitBounds(L.latLngBounds(line), {
        padding: [42, 42],
        maxZoom: 15,
        animate: false,
      });
      previous.current = pins.map((p) => p.type).join();
    }
  }, [JSON.stringify(pins)]);
  return (
    <div className="mapbox">
      <div ref={ref} className="map" />
      <div className="mapkey">
        {failed ? "Map tiles unavailable · " : ""}
        {pins.length
          ? pins.map((p, i) => (
              <span key={i}>
                <i className={p.type} />
                {p.name}
              </span>
            ))
          : "Waiting for rider locations"}
      </div>
    </div>
  );
}
