import {
  fetchPublishedPrices,
  withPublishedPrices,
  type Rates,
} from "./published-prices";
import embed, { type Result } from "vega-embed";
import { chartSpec, priceDomain, PRICE_COLOURS } from "./chart";
import {
  forRegion,
  chartDays,
  dayTitle,
  londonDay,
  parseForecast,
  type Forecast,
} from "./data";
import "./style.css";
import { attachPriceScrubber } from "./price-scrubber";
import { setupInstall } from "./install";
import { setupAnalytics } from "./analytics";

setupAnalytics();
setupInstall();

const compactLayout = window.matchMedia("(max-width: 600px)");
const views: Result[] = [];
const scrubberCleanups: (() => void)[] = [];
let current: Forecast | undefined;
let renderedDay: string | undefined;
let renderVersion = 0;
const published = new Map<string, Rates>();
const checked = new Map<string, number>();
const pendingPrices = new Set<string>();
async function refreshPublished() {
  if (current?.mode !== "live" || document.visibilityState !== "visible")
    return;
  const region = (byId("region") as HTMLSelectElement).value;
  if (
    pendingPrices.has(region) ||
    Date.now() - (checked.get(region) ?? 0) < 5 * 60 * 1000
  )
    return;
  pendingPrices.add(region);
  checked.set(region, Date.now());
  try {
    const rates = await fetchPublishedPrices(region);
    const saved = published.get(region) ?? new Map<number, number>();
    for (const [time, price] of rates) saved.set(time, price);
    published.set(region, saved);
    if (
      current &&
      (byId("region") as HTMLSelectElement).value === region
    )
      await render(current);
  } catch {
    // Keep saved prices and estimates; never erase them on an API failure.
  } finally {
    pendingPrices.delete(region);
  }
}
const byId = (id: string) => document.getElementById(id)!;
function element(tag: string, className: string, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function updateNotice(f: Forecast) {
  const notice = byId("notice");
  const ageHours = (Date.now() - Date.parse(f.issued_at)) / 3600000;
  notice.className =
    "notice" + (f.mode !== "live" || ageHours > 2 ? " caution" : "");
  const label =
    f.mode === "demo"
      ? "Demonstration"
      : f.mode === "replay"
        ? "Historical replay"
        : ageHours > 2
          ? "Stale forecast"
          : "Latest forecast";
  const description =
    f.mode === "demo"
      ? "Made-up data"
      : f.mode === "replay"
        ? "Saved historical example"
        : "";
  const minutes = Math.max(0, Math.floor(ageHours * 60));
  const ago =
    minutes < 1
      ? "just now"
      : minutes < 60
        ? `${minutes}m ago`
        : ageHours < 24
          ? `${Math.floor(ageHours)}h ago`
          : `${Math.floor(ageHours / 24)}d ago`;
  const time = element("time", "issue-time", `issued ${ago}`);
  time.setAttribute("datetime", f.issued_at);
  time.title =
    new Date(f.issued_at).toLocaleString("en-GB", {
      timeZone: "Europe/London",
    }) + " London";
  notice.replaceChildren(
    element("span", "notice-label", label),
    document.createTextNode(" "),
    time,
  );
  if (description) notice.append(document.createTextNode(` · ${description}`));
}

async function render(f: Forecast) {
  const version = ++renderVersion;
  scrubberCleanups.splice(0).forEach((cleanup) => cleanup());
  views.forEach((view) => view.finalize());
  views.length = 0;
  updateNotice(f);
  const region = (byId("region") as HTMLSelectElement).value;
  f = withPublishedPrices(forRegion(f, region), published.get(region));
  const now = f.mode === "live" ? new Date() : new Date(f.issued_at);
  const reference = londonDay(now);
  renderedDay = reference;
  const eligible =
    f.mode === "live" ? f.slots.filter((s) => s.day >= reference) : f.slots;
  const normalise = (byId("normalise-prices") as HTMLInputElement).checked;
  const domain = priceDomain(eligible);
  const days = chartDays(eligible);
  const showPast = (byId("show-past-prices") as HTMLInputElement).checked;
  const container = byId("days");
  container.replaceChildren();
  if (f.mode === "live" && !days.length) {
    container.append(
      element("p", "day-coverage", "No forecast data for today or later. Waiting for an update."),
    );
  }
  for (const day of days) {
    const isToday = day === reference;
    const slots = eligible.filter(
      (s) =>
        s.day === day &&
        (!isToday || showPast || Date.parse(s.end) > now.getTime()),
    );
    const section = element("section", "day-card");
    section.id = `day-${day}`;
    const heading = element("div", "day-heading");
    heading.append(element("h2", "day-title", dayTitle(day, reference)));
    section.append(heading);
    const chart = element("div", "price-chart");
    chart.setAttribute(
      "aria-label",
      `${dayTitle(day, reference)} electricity prices`,
    );
    section.append(chart);
    const missing = slots.filter((s) => s.status === "unavailable").length;
    if (missing)
      section.append(
        element(
          "p",
          "day-coverage",
          `${missing} ${missing === 1 ? "half-hour" : "half-hours"} unavailable — gaps are left blank`,
        ),
      );
    if (new Set(slots.map((s) => s.utc_offset_minutes)).size > 1)
      section.append(
        element(
          "p",
          "clock-note",
          "Clocks change on this day. Repeated times share a half-hour position side by side; hover to distinguish BST and GMT.",
        ),
      );
    container.append(section);
    const result = await embed(
      chart,
      chartSpec(
        slots,
        normalise ? domain : priceDomain(slots, true),
        undefined,
        [],
        compactLayout.matches,
        !normalise,
      ),
      {
        actions: false,
        renderer: "svg",
        tooltip: false,
      },
    );
    if (version !== renderVersion) {
      result.finalize();
      return;
    }
    views.push(result);
    scrubberCleanups.push(
      attachPriceScrubber(
        chart,
        result.view,
        slots,
        compactLayout.matches,
        isToday ? now : undefined,
      ),
    );
  }
}

async function load() {
  try {
    const response = await fetch(
      `${import.meta.env.BASE_URL}data/forecast.json`,
      { cache: "no-cache" },
    );
    if (!response.ok)
      throw new Error("The forecast file is not available yet.");
    const next = parseForecast(await response.json());
    const select = byId("region") as HTMLSelectElement;
    let selected = select.value;
    if (!current) {
      try {
        selected = localStorage.getItem("agile-region") ?? "G";
      } catch {}
    }
    select.replaceChildren(
      ...Object.entries(
        next.regions ?? { G: { name: "North West England" } },
      ).map(([code, region]) => {
        const option = document.createElement("option");
        option.value = code;
        option.textContent = region.name;
        return option;
      }),
    );
    select.value = next.regions?.[selected] ? selected : "G";
    select.disabled = select.options.length < 2;
    current = next;
    await render(next);
    void refreshPublished();
  } catch (error) {
    if (current) {
      updateLiveDate();
      updateNotice(current);
      return;
    }
    byId("notice").className = "notice caution";
    byId("notice").textContent =
      `${error instanceof Error ? error.message : "Unable to load forecast."} Please try again later.`;
  }
}

byId("region").addEventListener("change", () => {
  try {
    localStorage.setItem(
      "agile-region",
      (byId("region") as HTMLSelectElement).value,
    );
  } catch {}
  if (current) void render(current);
  void refreshPublished();
});

const gradient = element("div", "price-gradient");
const firstPrice = PRICE_COLOURS[0].price;
const lastPrice = PRICE_COLOURS[PRICE_COLOURS.length - 1].price;
gradient.style.backgroundImage = `linear-gradient(to right, ${PRICE_COLOURS.map(
  (stop) =>
    `${stop.color} ${(100 * (stop.price - firstPrice)) / (lastPrice - firstPrice)}%`,
).join(", ")})`;
const colourLabels = element("div", "price-scale-labels");
colourLabels.append(
  ...PRICE_COLOURS.map((stop) => {
    const label = element("span", "", stop.label);
    label.style.left = `${(100 * (stop.price - firstPrice)) / (lastPrice - firstPrice)}%`;
    return label;
  }),
);
byId("price-legend").replaceChildren(gradient, colourLabels);
for (const id of ["show-past-prices", "normalise-prices"]) {
  byId(id).addEventListener("change", () => {
    if (current) void render(current);
  });
}

compactLayout.addEventListener("change", () => {
  if (current) void render(current);
});

function updateLiveDate() {
  if (
    current?.mode === "live" &&
    renderedDay !== londonDay(new Date())
  )
    void render(current);
}

void load();
setInterval(updateLiveDate, 60 * 1000);
setInterval(
  () => {
    if (current) updateNotice(current);
    if (current?.mode === "live" && document.visibilityState === "visible")
      void load();
  },
  10 * 60 * 1000,
);

setInterval(() => void refreshPublished(), 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    updateLiveDate();
    void refreshPublished();
    if (current?.mode === "live") void load();
  }
});
