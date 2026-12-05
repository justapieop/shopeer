/**
 * Load test for the Shopeer API, written as an outside client: it only talks
 * HTTP (Node's built-in fetch) and imports nothing from this repository.
 *
 * What it does
 *   1. Setup
 *      - checks the API is up,
 *      - opens the "ManUtdStore" shop (registers + logs in a seller) and posts
 *        7 products with a large stock, or reuses them on later runs,
 *      - registers + logs in USERS buyers; each keeps its own session cookie.
 *   2. Load, sent in waves: every WAVE_INTERVAL_MS a wave of WAVE_SIZE requests
 *      is sent, until TOTAL requests are done. Each buyer walks a shopping
 *      journey one request at a time, like a real person in a browser:
 *        browse -> view product -> add 1-3 items -> view cart -> checkout -> orders
 *      Some steps are swapped for a new visitor (register + login) or a re-login.
 *   3. Report: latency/status per endpoint, one line per wave, and a stock check
 *      (stock before - units sold = stock after, never negative).
 *
 * Run the API in production mode first (development mode logs every SQL query
 * and would distort the numbers), then:
 *   node scripts/load-test.mjs
 *
 * Options (environment variables):
 *   BASE_URL            API address                      http://localhost:3001
 *   TOTAL               requests in the load phase       100000
 *   WAVE_SIZE           requests per wave                2000
 *   WAVE_INTERVAL_MS    time from one wave start to next 3500   (0 = no pause)
 *   USERS               simultaneous buyers              200
 *   TIMEOUT_MS          per-request timeout              10000
 *   SETUP_CONCURRENCY   parallel sign-ups during setup   10
 *
 *   PowerShell:  $env:TOTAL=20000; $env:WAVE_SIZE=1000; node scripts/load-test.mjs
 *   Bash:        TOTAL=20000 WAVE_SIZE=1000 node scripts/load-test.mjs
 *
 * Exit code 1 when the load phase saw 5xx / timeouts / network errors or the
 * stock check failed. Press Ctrl+C once to stop after the current wave.
 */

// ---------------------------------------------------------------------------
// 1. Configuration
// ---------------------------------------------------------------------------

function envInt(name, fallback, min) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}, got "${raw}"`);
  }
  return value;
}

const CONFIG = Object.freeze({
  baseUrl: (process.env["BASE_URL"] ?? "http://localhost:3001").replace(/\/+$/, ""),
  total: envInt("TOTAL", 100_000, 1),
  waveSize: envInt("WAVE_SIZE", 2_000, 1),
  waveIntervalMs: envInt("WAVE_INTERVAL_MS", 3_500, 0),
  users: envInt("USERS", 200, 1),
  timeoutMs: envInt("TIMEOUT_MS", 10_000, 1),
  setupConcurrency: envInt("SETUP_CONCURRENCY", 10, 1),
});

/** Share of steps replaced by a brand-new visitor (register + login). */
const NEW_VISITOR_RATE = 0.01;
/** Share of steps replaced by logging in again. */
const RELOGIN_RATE = 0.02;

const BUYER_PASSWORD = "Buyer@123456";
/** Unique per run, so usernames never collide with an earlier run. Alphanumeric only. */
const RUN_ID = Date.now().toString(36);

// ---------------------------------------------------------------------------
// 2. The shop and its products
// ---------------------------------------------------------------------------

const SHOP = Object.freeze({ username: "ManUtdStore", password: "ManUtd@1878!" });
const CATEGORY_ID = "cat-fashion";
const STOCK_PER_PRODUCT = 1_000_000;
/** On a later run, a reused product below this stock gets a new sales period. */
const MIN_STOCK = 100_000;
const SALE_DAYS = 30;

const CATALOG = Object.freeze([
  {
    name: "Áo Đấu Manchester United Sân Nhà 26/27",
    description: "Vải thun lạnh, thấm hút mồ hôi, form chuẩn. Mặc đá phủi hay ngồi quán xem bóng đều hợp.",
    price: 349_000,
    imageUrl: "https://cdn.hstatic.net/products/200000293662/mat-truoc-ao-bong-da-manchester-united-san-nha-26-27-player-ka6868_8385f1998b084eff858db0a2764e4504.jpg",
  },
  {
    name: "Áo Đấu Manchester United Sân Khách",
    description: "Bản sân khách phối màu nhẹ nhàng, dễ mặc đi chơi.",
    price: 329_000,
    imageUrl: "https://cdn.hstatic.net/products/200000293662/88_5746f913879f45bcb766c65d124e35f3_1024x1024.jpg",
  },
  {
    name: "Áo Khoác Gió Red Devils",
    description: "Chống gió nhẹ, có mũ trùm. Đi xe máy đêm về sau trận vẫn ấm.",
    price: 459_000,
    imageUrl: "https://down-vn.img.susercontent.com/file/vn-11134207-820l4-mjj6n0wvy41ycd",
  },
  {
    name: "Khăn Choàng Cổ Động Viên MU",
    description: "Khăn len dệt chữ, dài 1m4, giơ lên khán đài là chuẩn bài.",
    price: 159_000,
    imageUrl: "https://i.ebayimg.com/images/g/CwgAAeSwPGtpRvNR/s-l1600.webp",
  },
  {
    name: "Băng Rôn \"Glory Glory Man United\"",
    description: "Vải dù in sắc nét, kích thước 1m5 × 0m9, kèm dây treo.",
    price: 129_000,
    imageUrl: "https://i.etsystatic.com/41161420/r/il/bf3618/5913202563/il_300x300.5913202563_cwkz.jpg",
  },
  {
    name: "Tất Bóng Đá MU Cổ Cao",
    description: "Đệm gót dày, co giãn tốt. Tất không tuột, còn tỉ số thì shop không hứa.",
    price: 69_000,
    imageUrl: "https://down-vn.img.susercontent.com/file/vn-11134201-7r98o-lm4e3gy1qh27d3",
  },
  {
    name: "Mũ Lưỡi Trai Quỷ Đỏ",
    description: "Thêu logo chữ, khoá chỉnh size phía sau, đi đâu cũng hợp.",
    price: 119_000,
    imageUrl: "https://i.ebayimg.com/images/g/M7QAAeSwp91qNGz0/s-l1600.webp",
  },
]);

// ---------------------------------------------------------------------------
// 3. Small helpers
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick = (items) => items[Math.floor(Math.random() * items.length)];

/** A failed request: no HTTP status at all, or a server error. */
const isError = (status) => typeof status !== "number" || status >= 500;

/** p-th percentile (nearest-rank) of an already sorted array. */
function percentile(sorted, p) {
  if (sorted.length === 0) {
    return 0;
  }
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

const ms = (value) => `${value.toFixed(1)} ms`;

/**
 * Runs task(0..count-1) with at most `concurrency` tasks in flight.
 * `next++` is safe without a lock: JavaScript runs one piece of code at a time
 * and only switches between workers at an `await`.
 */
async function runPool(count, concurrency, task) {
  const results = new Array(count);
  let next = 0;
  async function worker() {
    while (next < count) {
      const index = next++;
      results[index] = await task(index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, count) }, worker));
  return results;
}

// ---------------------------------------------------------------------------
// 4. Measurements
// ---------------------------------------------------------------------------

/** Latencies and status codes, grouped by endpoint. */
class Metrics {
  #endpoints = new Map();

  record(label, status, latencyMs) {
    let entry = this.#endpoints.get(label);
    if (!entry) {
      entry = { latencies: [], statuses: new Map() };
      this.#endpoints.set(label, entry);
    }
    entry.latencies.push(latencyMs);
    entry.statuses.set(status, (entry.statuses.get(status) ?? 0) + 1);
  }

  get requestCount() {
    let count = 0;
    for (const entry of this.#endpoints.values()) {
      count += entry.latencies.length;
    }
    return count;
  }

  get errorCount() {
    let count = 0;
    for (const entry of this.#endpoints.values()) {
      for (const [status, n] of entry.statuses) {
        if (isError(status)) {
          count += n;
        }
      }
    }
    return count;
  }

  /** One row per endpoint, ready for console.table. */
  rows() {
    return [...this.#endpoints].map(([label, { latencies, statuses }]) => {
      const sorted = [...latencies].sort((a, b) => a - b);
      const ok = [...statuses].reduce((sum, [status, n]) => (typeof status === "number" && status < 300 ? sum + n : sum), 0);
      const average = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
      return {
        endpoint: label,
        requests: sorted.length,
        "ok 2xx": `${((ok / sorted.length) * 100).toFixed(1)}%`,
        avg: ms(average),
        p50: ms(percentile(sorted, 50)),
        p95: ms(percentile(sorted, 95)),
        p99: ms(percentile(sorted, 99)),
        max: ms(sorted.at(-1)),
        statuses: [...statuses].map(([status, n]) => `${status}×${n}`).join(", "),
      };
    });
  }
}

/** Numbers for one wave. `claimed` counts requests the users have started. */
class Wave {
  constructor(number, size) {
    this.number = number;
    this.size = size;
    this.claimed = 0;
    this.latencies = [];
    this.errors = 0;
    this.startedAt = performance.now();
    this.durationMs = 0;
  }

  record(status, latencyMs) {
    this.latencies.push(latencyMs);
    if (isError(status)) {
      this.errors++;
    }
  }

  finish() {
    this.durationMs = performance.now() - this.startedAt;
    this.latencies.sort((a, b) => a - b);
  }
}

// ---------------------------------------------------------------------------
// 5. HTTP: one place that sends a request, times it and records the result
// ---------------------------------------------------------------------------

/**
 * Sends one request. Never throws: a timeout or network failure comes back
 * as status "TIMEOUT" or "NETWORK" so the load keeps going and gets counted.
 * Returns the access_token cookie when the server sets one (login).
 */
async function http(method, path, { cookie, body, label, metrics, wave } = {}) {
  const headers = { accept: "application/json" };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (cookie) {
    headers["cookie"] = cookie;
  }

  const started = performance.now();
  let status;
  let payload = null;
  let accessCookie;

  try {
    const response = await fetch(CONFIG.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(CONFIG.timeoutMs),
    });
    const text = await response.text();
    status = response.status;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = text;
    }
    // "access_token=eyJ...; Path=/; HttpOnly; ..." -> "access_token=eyJ..."
    accessCookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("access_token="))
      ?.split(";")[0];
  } catch (error) {
    status = error?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK";
    payload = { error: error?.cause?.code ?? error?.message };
  }

  const latencyMs = performance.now() - started;
  metrics?.record(label ?? `${method} ${path}`, status, latencyMs);
  wave?.record(status, latencyMs);
  return { status, body: payload, cookie: accessCookie };
}

const describe = (result) => `HTTP ${result.status} ${JSON.stringify(result.body)}`;

// ---------------------------------------------------------------------------
// 6. Setup: shop, products, buyers
// ---------------------------------------------------------------------------

async function checkServer(metrics) {
  const result = await http("GET", "/categories", { metrics });
  if (result.status !== 200) {
    throw new Error(`API not reachable at ${CONFIG.baseUrl} (${describe(result)}). Is it running? Is BASE_URL right?`);
  }
  if (!result.body.some((category) => category.categoryId === CATEGORY_ID)) {
    throw new Error(`Category ${CATEGORY_ID} not found. Run \`pnpm db:seed:local\` first.`);
  }
}

/** Registers the account (409 = it already exists, fine) and logs in. Returns the cookie. */
async function signUpAndLogIn(username, password, metrics) {
  const registered = await http("POST", "/auth/register", { body: { username, password }, metrics });
  if (registered.status !== 201 && registered.status !== 409) {
    throw new Error(`Register ${username} failed: ${describe(registered)}`);
  }
  const loggedIn = await http("POST", "/auth/login", { body: { username, password }, metrics });
  if (loggedIn.status !== 201 || !loggedIn.cookie) {
    throw new Error(`Login ${username} failed: ${describe(loggedIn)}`);
  }
  return loggedIn.cookie;
}

async function stockOf(productId, metrics) {
  const result = await http("GET", `/products/${productId}`, { metrics, label: "GET /products/:id" });
  if (result.status !== 200) {
    throw new Error(`Cannot read product ${productId}: ${describe(result)}`);
  }
  return result.body.stock;
}

/** Opens ManUtdStore and makes sure every catalog product exists with plenty of stock. */
async function setUpShop(metrics) {
  const cookie = await signUpAndLogIn(SHOP.username, SHOP.password, metrics);
  const endsAt = new Date(Date.now() + SALE_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const listed = await http("GET", "/seller/products?limit=100", { cookie, metrics, label: "GET /seller/products" });
  if (listed.status !== 200) {
    throw new Error(`Cannot list the shop's products: ${describe(listed)}`);
  }
  const existing = new Map(listed.body.map((product) => [product.name, product.productId]));

  const productIds = [];
  for (const item of CATALOG) {
    let productId = existing.get(item.name);

    if (productId === undefined) {
      const created = await http("POST", "/seller/products", {
        cookie,
        metrics,
        body: { ...item, categoryId: CATEGORY_ID, stock: STOCK_PER_PRODUCT, endsAt },
      });
      if (created.status !== 201) {
        throw new Error(`Cannot post "${item.name}": ${describe(created)}`);
      }
      productId = created.body.productId;
      console.log(`  + posted   ${productId}  ${item.name}`);
    } else if ((await stockOf(productId, metrics)) < MIN_STOCK) {
      // A product from an earlier run that sold out or whose sale ended: open a new sales period.
      const label = "POST /seller/products/:id/periods";
      const topUp = await http("POST", `/seller/products/${productId}/periods`, {
        cookie,
        metrics,
        label,
        body: { additionalStock: STOCK_PER_PRODUCT, endsAt },
      });
      console.log(`  ~ restock  ${productId}  ${topUp.status === 201 ? "ok" : describe(topUp)}`);
    } else {
      console.log(`  = reused   ${productId}  ${item.name}`);
    }
    productIds.push(productId);
  }
  return productIds;
}

const newBuyer = (username) => ({ username, password: BUYER_PASSWORD, cookie: null, step: 0, addsLeft: 0 });

async function setUpBuyers(metrics) {
  return runPool(CONFIG.users, CONFIG.setupConcurrency, async (index) => {
    const buyer = newBuyer(`lt${RUN_ID}b${index}`);
    buyer.cookie = await signUpAndLogIn(buyer.username, buyer.password, metrics);
    return buyer;
  });
}

// ---------------------------------------------------------------------------
// 7. Load: what one buyer does next
// ---------------------------------------------------------------------------

const JOURNEY = ["browse", "view", "add", "cart", "checkout", "orders"];
let visitorCounter = 0;

/**
 * Performs this buyer's next action (usually one request) and moves them along
 * their journey. `run` holds what the whole load phase shares.
 */
async function nextStep(buyer, run, wave) {
  const send = (method, path, options = {}) =>
    http(method, path, { ...options, cookie: buyer.cookie, metrics: run.metrics, wave });

  const roll = Math.random();

  // A new visitor arrives and takes this buyer's place: register, then log in.
  if (roll < NEW_VISITOR_RATE) {
    Object.assign(buyer, newBuyer(`lt${RUN_ID}v${visitorCounter++}`));
    const credentials = { username: buyer.username, password: buyer.password };
    await send("POST", "/auth/register", { body: credentials });
    buyer.cookie = (await send("POST", "/auth/login", { body: credentials })).cookie ?? null;
    return;
  }

  // Log in again (also the way back after a 401 or a failed login).
  if (roll < NEW_VISITOR_RATE + RELOGIN_RATE || !buyer.cookie) {
    const result = await send("POST", "/auth/login", { body: { username: buyer.username, password: buyer.password } });
    buyer.cookie = result.cookie ?? buyer.cookie;
    return;
  }

  let result;
  switch (JOURNEY[buyer.step]) {
    case "browse": {
      const query = Math.random() < 0.5 ? `categoryId=${CATEGORY_ID}&` : "";
      result = await send("GET", `/products?${query}page=1&limit=20`, { label: "GET /products" });
      buyer.step++;
      break;
    }
    case "view": {
      result = await send("GET", `/products/${pick(run.productIds)}`, { label: "GET /products/:id" });
      buyer.addsLeft = randomInt(1, 3);
      buyer.step++;
      break;
    }
    case "add": {
      result = await send("POST", "/cart/items", { body: { productId: pick(run.productIds), quantity: randomInt(1, 2) } });
      buyer.addsLeft--;
      if (buyer.addsLeft <= 0) {
        buyer.step++;
      }
      break;
    }
    case "cart": {
      result = await send("GET", "/cart");
      buyer.step++;
      break;
    }
    case "checkout": {
      result = await send("POST", "/checkout");
      if (result.status === 201) {
        run.orders++;
        for (const item of result.body.items) {
          run.sold.set(item.productId, (run.sold.get(item.productId) ?? 0) + item.quantity);
        }
      } else if (isError(result.status)) {
        // The order may or may not have been saved: we cannot count its units.
        run.unknownCheckouts++;
      }
      buyer.step++;
      break;
    }
    case "orders": {
      result = await send("GET", "/orders?page=1&limit=10");
      buyer.step = 0;
      break;
    }
  }

  if (result.status === 401) {
    buyer.cookie = null; // session lost: the next step logs in again
  }
}

/** One buyer keeps taking steps, one after another, until the wave is used up. */
async function shopUntilWaveEnds(buyer, run, wave) {
  while (wave.claimed < wave.size) {
    wave.claimed++;
    await nextStep(buyer, run, wave);
  }
}

// ---------------------------------------------------------------------------
// 8. Main
// ---------------------------------------------------------------------------

let stopRequested = false;
process.once("SIGINT", () => {
  stopRequested = true;
  console.log("\nCtrl+C: stopping after the current wave (press again to quit now)...");
});

async function main() {
  const waveCount = Math.ceil(CONFIG.total / CONFIG.waveSize);
  console.log("Shopeer load test");
  console.log(`  target    ${CONFIG.baseUrl}`);
  console.log(`  load      ${CONFIG.total} requests = ${waveCount} waves × ${CONFIG.waveSize}, one wave every ${CONFIG.waveIntervalMs} ms`);
  console.log(`  buyers    ${CONFIG.users} (each sends one request at a time), timeout ${CONFIG.timeoutMs} ms\n`);

  // ---- Phase 1: setup ----------------------------------------------------
  const setupMetrics = new Metrics();
  const setupStarted = performance.now();

  console.log("[1/3] Setup");
  await checkServer(setupMetrics);
  const productIds = await setUpShop(setupMetrics);
  console.log(`  registering and logging in ${CONFIG.users} buyers (${CONFIG.setupConcurrency} at a time)...`);
  const buyers = await setUpBuyers(setupMetrics);

  const stockBefore = new Map();
  for (const productId of productIds) {
    stockBefore.set(productId, await stockOf(productId, setupMetrics));
  }
  console.log(`  done in ${((performance.now() - setupStarted) / 1000).toFixed(1)} s\n`);

  // ---- Phase 2: load -----------------------------------------------------
  console.log("[2/3] Load");
  const run = { metrics: new Metrics(), productIds, sold: new Map(), orders: 0, unknownCheckouts: 0 };
  const waves = [];
  let sent = 0;
  const loadStarted = performance.now();

  while (sent < CONFIG.total && !stopRequested) {
    const wave = new Wave(waves.length + 1, Math.min(CONFIG.waveSize, CONFIG.total - sent));
    await Promise.all(buyers.map((buyer) => shopUntilWaveEnds(buyer, run, wave)));
    wave.finish();
    waves.push(wave);
    sent += wave.latencies.length;

    const late = wave.durationMs > CONFIG.waveIntervalMs ? "  (slower than the interval)" : "";
    console.log(
      `  wave ${String(wave.number).padStart(3)}  ${String(wave.latencies.length).padStart(5)} req` +
        `  ${(wave.durationMs / 1000).toFixed(2)} s  p50 ${ms(percentile(wave.latencies, 50))}` +
        `  p95 ${ms(percentile(wave.latencies, 95))}  errors ${wave.errors}${late}`,
    );

    const pause = CONFIG.waveIntervalMs - wave.durationMs;
    if (pause > 0 && sent < CONFIG.total && !stopRequested) {
      await sleep(pause);
    }
  }
  const loadSeconds = (performance.now() - loadStarted) / 1000;
  const firingSeconds = Math.max(0.001, waves.reduce((sum, wave) => sum + wave.durationMs, 0) / 1000);

  // ---- Phase 3: report ---------------------------------------------------
  console.log("\n[3/3] Report\n");
  console.log("Setup requests (sign-ups are slow on purpose: Argon2 password hashing)");
  console.table(setupMetrics.rows());

  console.log("Load requests");
  console.table(run.metrics.rows());

  const allLatencies = waves.flatMap((wave) => wave.latencies).sort((a, b) => a - b);
  const loadErrors = run.metrics.errorCount;
  console.log("Summary");
  console.table({
    "requests sent": run.metrics.requestCount,
    "waves": waves.length,
    "waves slower than the interval": waves.filter((wave) => wave.durationMs > CONFIG.waveIntervalMs).length,
    "load phase duration": `${loadSeconds.toFixed(1)} s`,
    "throughput while sending": `${(run.metrics.requestCount / firingSeconds).toFixed(0)} req/s`,
    "latency p50 / p95 / p99": `${ms(percentile(allLatencies, 50))} / ${ms(percentile(allLatencies, 95))} / ${ms(percentile(allLatencies, 99))}`,
    "errors (5xx, timeout, network)": `${loadErrors} (${((loadErrors / Math.max(1, run.metrics.requestCount)) * 100).toFixed(2)}%)`,
    "orders placed": run.orders,
  });

  // Stock check: every unit sold must have left the stock exactly once.
  console.log("Stock check (stock before - units sold = stock after)");
  const stockRows = [];
  let stockOk = true;
  for (const productId of productIds) {
    const before = stockBefore.get(productId);
    const sold = run.sold.get(productId) ?? 0;
    const after = await stockOf(productId, undefined);
    const passed = after === before - sold && after >= 0;
    stockOk &&= passed;
    stockRows.push({ productId, before, sold, expected: before - sold, after, result: passed ? "PASS" : "FAIL" });
  }
  console.table(stockRows);

  if (!stockOk && run.unknownCheckouts > 0) {
    console.log(`Note: ${run.unknownCheckouts} checkouts timed out or failed without an answer; some of them`);
    console.log("may have been saved, so the stock difference is not necessarily a bug.");
  }
  console.log("Note: the check assumes nobody else bought these products during the test.\n");

  const passed = loadErrors === 0 && stockOk;
  console.log(passed ? "RESULT: PASS" : "RESULT: FAIL (see errors / stock check above)");
  process.exitCode = passed ? 0 : 1;
}

main().catch((error) => {
  console.error(`\nLoad test aborted: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
