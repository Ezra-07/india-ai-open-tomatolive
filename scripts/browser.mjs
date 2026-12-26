import { chromium } from "playwright-core";
import { base } from "./client.mjs";
import { mkdir } from "node:fs/promises";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  headless: true,
});
const folder = process.env.CAPTURES || "captures";
await mkdir(folder, { recursive: true });
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 980 },
});
const errors = [];
ctx.on("page", (p) => {
  p.setDefaultTimeout(13500);
  p.on("pageerror", (e) => {
    console.log(e);
    errors.push(e);
  });
});
const click = (p, text) => p.getByText(text, { exact: true }).first().click();
async function capture(p, name) {
  await p.waitForTimeout(500);
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: folder + "/" + name + ".png", fullPage: true });
  if (await p.evaluate(() => document.body.scrollWidth > innerWidth + 2))
    throw Error(name + " has horizontal overflow");
  console.log(name);
}
try {
  const c = await ctx.newPage();
  await c.goto(base);
  await capture(c, "landing");
  await c.setViewportSize({ width: 390, height: 844 });
  await capture(c, "mobile");
  await click(c, "Customer");
  await c.getByText("Forno Pizza", { exact: true }).first().waitFor();
  await capture(c, "customer");
  await click(c, "Forno Pizza");
  await c.getByLabel("Add Margherita", { exact: true }).click();
  await capture(c, "cart");
  await click(c, "Checkout");
  await c.getByRole("button", { name: /Pay ₹/ }).click();
  await c.getByText("Waiting for the kitchen").first().waitFor();
  const k = await ctx.newPage();
  await k.goto(base + "/#restaurant");
  await k.getByText("Accept order", { exact: true }).first().waitFor();
  await capture(k, "kitchen");
  await click(k, "Accept order");
  const r = await ctx.newPage();
  await r.setViewportSize({ width: 390, height: 844 });
  await r.goto(base + "/#rider");
  await click(r, "Go online");
  await click(k, "Mark ready");
  await r.getByText("Accept offer", { exact: true }).first().waitFor();
  await capture(r, "offer");
  await click(r, "Accept offer");
  await click(r, "Confirm pickup");
  await c.getByRole("heading", { name: "On the way" }).waitFor();
  await click(c, "Where is my order?");
  await c
    .getByText(/Your rider has picked up/)
    .first()
    .waitFor();
  await capture(c, "tracking");
  const op = await ctx.newPage();
  await op.goto(base + "/#admin");
  await op
    .getByText(/Picked up/)
    .first()
    .waitFor();
  await capture(op, "ops");
  await click(r, "Confirm delivery");
  await c.getByRole("heading", { name: "Delivered", exact: true }).waitFor();
  await capture(c, "delivered");
  if (errors.length) throw errors[0];
  console.log("Browser delivery passed.");
} finally {
  await browser.close();
}
