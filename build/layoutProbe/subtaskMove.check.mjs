/**
 * Subtask moves in a real headless Chrome (Subtask-Move-Spec §9): drags that
 * start in the Details panel and land on the canvas, through zoom, with the
 * real components. Run: node build/layoutProbe/subtaskMove.check.mjs
 */
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DIST = path.join(ROOT, ".probe-dist");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };


execFileSync("npx", ["vite", "build", "-c", path.join(import.meta.dirname, "vite.probe.config.ts")], { stdio: "inherit", cwd: ROOT });

const server = createServer(async (req, res) => {
  const rel = (req.url ?? "/").split("?")[0].replace(/^\//, "") || "probe.html";
  try {
    const body = await readFile(path.join(DIST, rel));
    res.writeHead(200, { "content-type": TYPES[path.extname(rel)] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});
await new Promise((r) => server.listen(0, r));
const url = `http://127.0.0.1:${server.address().port}/build/layoutProbe/probe.html?t=${Date.now()}`;

const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
  "--remote-debugging-port=0", `--user-data-dir=${path.join(ROOT, ".probe-chrome-subtask")}`, url,
]);
process.on("exit", () => chrome.kill());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(1));

const PORT = await new Promise((resolve, reject) => {
  let buf = "";
  const timer = setTimeout(() => reject(new Error("no debugging port")), 30000);
  chrome.stderr.on("data", (d) => {
    buf += d;
    const m = buf.match(/ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (m) { clearTimeout(timer); resolve(Number(m[1])); }
  });
});

let page;
for (let i = 0; i < 60 && !page; i++) {
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    page = list.find((t) => t.type === "page" && t.url === url);
  } catch { /* not up yet */ }
  if (!page) await new Promise((r) => setTimeout(r, 250));
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let nextId = 1;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  // Surface what the page threw: a scene that fails to render is otherwise
  // just a blank screenshot and a column of "missing element".
  if (m.method === "Runtime.exceptionThrown") console.error("  page threw:", m.params.exceptionDetails?.exception?.description?.split("\n").slice(0, 4).join(" | "));
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") console.error("  console.error:", m.params.args.map((x) => x.value ?? x.description).join(" ").slice(0, 300));
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
};
const send = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++; pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result.value;

const WIDTH = 1280;
const HEIGHT = 760;
const OUT = path.join(ROOT, ".probe-shots");
await mkdir(OUT, { recursive: true });
await send("Input.enable", {}).catch(() => {});
await send("Runtime.enable", {});
await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
for (let i = 0; i < 80; i++) {
  if (await evaluate("!!window.__probe && window.__probe.ready")) break;
  await new Promise((r) => setTimeout(r, 250));
}
await evaluate(`window.__probe.show("subtaskMove", "en", "Q3")`);
const settle = (ms = 400) => evaluate(`new Promise(r => setTimeout(r, ${ms}))`);
await settle(800);

let failed = 0;
const assert = (cond, msg) => (cond ? console.log("  ✓", msg) : (failed++, console.error("  ✗", msg)));
const kids = () => evaluate("window.__children()");
const moves = () => evaluate("(window.__moves || []).length");
const shot = async (name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(OUT, `subtaskMove-${name}.png`), Buffer.from(data, "base64"));
};
const rect = (sel) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; })()`);
const PANEL_GRIP = (i) => `[data-probe="panel"] [data-subtask-row="${i}"] button`;
const CANVAS_ROW = (task, i) => `[data-feature-id="${task}"] [data-subtask-row="${i}"]`;
const CANVAS_GRIP = (task, i) => `${CANVAS_ROW(task, i)} [role="button"]`;
const BOX = (task) => `[data-feature-id="${task}"]`;

/** A press, a walk in steps (so the threshold and every pointermove fire), an
 * optional mid-drag hook, then a release. */
const drag = async (from, to, mid) => {
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 10; i++) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1,
      x: Math.round(from.x + ((to.x - from.x) * i) / 10), y: Math.round(from.y + ((to.y - from.y) * i) / 10) });
    await evaluate("new Promise(r => requestAnimationFrame(r))");
  }
  if (mid) await mid();
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", buttons: 0 });
  await settle();
};
const need = async (sel) => {
  const r = await rect(sel);
  if (!r) { console.error(`  ✗ missing element ${sel}`); failed++; }
  return r;
};

console.log(`\nSubtask moves, real drags in a ${WIDTH}x${HEIGHT} window\n`);
const k0 = await kids();
assert(JSON.stringify(k0.A) === '["a1","a2","a3"]' && k0.B.length === 2, `the scene seeded (${JSON.stringify(k0)})`);
await shot("0-initial");

// 1. Reorder in the Details panel.
console.log("\n1. Reorder in the Details panel");
{
  const g = await need(PANEL_GRIP(0));
  const row2 = await need(`[data-probe="panel"] [data-subtask-row="2"]`);
  if (g && row2) await drag(g, { x: g.x + 30, y: row2.bottom - 4 });
  const k = await kids();
  assert(JSON.stringify(k.A) === '["a2","a3","a1"]', `first subtask dropped below the last (${JSON.stringify(k.A)})`);
}

// 2. From the panel onto a canvas box, landing above its first row.
console.log("\n2. From the Details panel onto another task's box");
{
  const g = await need(PANEL_GRIP(0));
  const target = await need(CANVAS_ROW("B", 0));
  if (g && target) {
    await drag(g, { x: target.x, y: target.top + 4 }, async () => {
      const mid = await evaluate(`(() => {
        const ghost = [...document.body.children].find((n) => n.getAttribute && n.getAttribute("aria-hidden") === "true" && /Draft copy/.test(n.textContent || ""));
        const row = document.querySelector(${JSON.stringify(CANVAS_ROW("B", 0))});
        return { ghost: !!ghost, line: row ? getComputedStyle(row).boxShadow : "" };
      })()`);
      assert(mid.ghost, "the ghost row follows the pointer out of the panel");
      assert(/inset/.test(mid.line) || /238, 114, 64/.test(mid.line), `the target row shows the insertion line (${mid.line})`);
      await shot("2-panel-to-canvas-middrag");
    });
  }
  const k = await kids();
  assert(JSON.stringify(k.A) === '["a3","a1"]', `it left the source (${JSON.stringify(k.A)})`);
  assert(JSON.stringify(k.B) === '["a2","b1","b2"]', `it landed first in B (${JSON.stringify(k.B)})`);
  const toast = await evaluate(`[...document.querySelectorAll('[role="status"]')].map((n) => n.textContent).join("|")`);
  assert(/Moved "Draft copy" to Task B/.test(toast), `the toast confirms it (${toast})`);
  assert(await evaluate(`!!document.querySelector('[data-probe="panel"]') && /Task A/.test(document.querySelector('[data-probe="panel"] input')?.value || document.querySelector('[data-probe="panel"]').textContent)`), "the panel stays on the source task (SM2)");
}

// 3. From the selected canvas box onto a COLLAPSED box: appended.
console.log("\n3. From the selected box's grip onto a collapsed box");
{
  const xBefore = await evaluate(`window.__x("A")`);
  const g = await need(CANVAS_GRIP("A", 0));
  const c = await need(BOX("C"));
  if (g && c) await drag(g, { x: c.x, y: c.y });
  const k = await kids();
  assert(JSON.stringify(k.C) === '["c1","a3"]', `appended to the collapsed task (${JSON.stringify(k.C)})`);
  assert(JSON.stringify(k.A) === '["a1"]', `and gone from A (${JSON.stringify(k.A)})`);
  assert((await evaluate(`window.__x("A")`)) === xBefore, "the grip did not also drag the box itself");
}

// 4. A done task accepts nothing.
console.log("\n4. Onto a done task");
{
  const n = await moves();
  const g = await need(CANVAS_GRIP("A", 0));
  const d = await need(BOX("D"));
  if (g && d) await drag(g, { x: d.x, y: d.y });
  const k = await kids();
  assert(JSON.stringify(k.A) === '["a1"]' && JSON.stringify(k.D) === '["d1"]', "nothing moved");
  assert((await moves()) === n, "and no move was even attempted");
}

// 5. Escape mid-drag cancels.
console.log("\n5. Escape cancels");
{
  const n = await moves();
  const g = await need(PANEL_GRIP(0));
  const b = await need(CANVAS_ROW("B", 1));
  if (g && b) await drag(g, b, async () => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await settle(100);
    assert(!(await evaluate(`[...document.body.children].some((n) => n.getAttribute && n.getAttribute("aria-hidden") === "true" && /Write brief/.test(n.textContent || ""))`)), "the ghost is gone at once");
  });
  assert((await moves()) === n, "and releasing afterwards writes nothing");
}

// 6. Through canvas zoom — the reason targets are hit-tested, not computed.
console.log("\n6. At 60% canvas zoom");
{
  await evaluate("window.__setZoom(0.6)");
  await settle(500);
  const g = await need(PANEL_GRIP(0));
  const b1 = await need(CANVAS_ROW("B", 1));
  if (g && b1) await drag(g, { x: b1.x, y: b1.bottom - 2 });
  const k = await kids();
  assert(JSON.stringify(k.B) === '["a2","b1","a1","b2"]', `landed below B's second row at 60% (${JSON.stringify(k.B)})`);
  await shot("6-zoomed");
  await evaluate("window.__setZoom(1)");
  await settle(500);
}

// 7. Keyboard: arrow keys on a focused grip.
console.log("\n7. Keyboard reorder");
{
  await evaluate(`window.__select("B")`);
  await settle(300);
  await evaluate(`document.querySelector(${JSON.stringify(PANEL_GRIP(0))}).focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await settle();
  const k = await kids();
  assert(JSON.stringify(k.B) === '["b1","a2","a1","b2"]', `ArrowDown moved it one slot (${JSON.stringify(k.B)})`);
  const live = await evaluate(`[...document.querySelectorAll('[aria-live]')].map((n) => n.textContent).join("|")`);
  assert(/position 2 of 4/.test(live), `and it was announced (${live})`);
}

// 8. The picker.
console.log("\n8. Move-to-task picker");
{
  {
    const LONG = "Hero image for the landing page, approved by legal";
    const inp = await evaluate(`(() => { const el = [...document.querySelectorAll('[data-probe="panel"] input')].find((n) => n.value === ${JSON.stringify(LONG)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2) }; })()`);
    if (inp) {
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [inp] });
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await settle(300);
      const t = await evaluate(`[...document.querySelectorAll('[role="tooltip"]')].map((n) => n.textContent).join("|")`);
      assert(t === LONG, `on touch, tapping the title field shows it whole (${t})`);
      await shot("9-touch-tip");
      await evaluate("document.activeElement && document.activeElement.blur()");
      await settle(100);
    } else assert(false, "the long-titled subtask is in the panel at phone width");
  }
  const btn = await need(`[data-probe="panel"] [data-subtask-row="0"] button[aria-haspopup="dialog"]`);
  if (btn) {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: btn.x, y: btn.y, button: "left", clickCount: 1, buttons: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: btn.x, y: btn.y, button: "left", buttons: 0 });
    await settle();
    const listed = await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].map((b) => b.textContent)`);
    assert(listed.some((t) => /Task A/.test(t)) && listed.some((t) => /Task C/.test(t)), `lists the other open tasks (${listed.length})`);
    assert(!listed.some((t) => /Task B/.test(t)), "not the source task");
    assert(!listed.some((t) => /Task D/.test(t)), "not a done task");
    await shot("8-picker");
    const c = await rect(`[role="dialog"] button:nth-of-type(1)`);
    const pick = await evaluate(`(() => { const b = [...document.querySelectorAll('[role="dialog"] button')].find((x) => /Task C/.test(x.textContent)); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pick.x, y: pick.y, button: "left", clickCount: 1, buttons: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pick.x, y: pick.y, button: "left", buttons: 0 });
    await settle();
    const k = await kids();
    assert(JSON.stringify(k.C) === '["c1","a3","b1"]', `appended to the picked task (${JSON.stringify(k.C)})`);
    void c;
  }
}

// 10 (run before the phone step, at desktop width). The full title on hover.
console.log("\n10. Full subtask title on hover");
{
  const LONG = "Hero image for the landing page, approved by legal";
  const hoverAt = async (pt) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 700, buttons: 0 });
    await settle(100);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, buttons: 0 });
    await settle(450);
    return evaluate(`[...document.querySelectorAll('[role="tooltip"]')].map((n) => n.textContent).join("|")`);
  };
  const owner = Object.entries(await kids()).find(([, ids]) => ids.includes("b2"))?.[0];
  await evaluate(`window.__select(${JSON.stringify(owner)})`);
  await settle(300);
  const span = await evaluate(`(() => { const el = [...document.querySelectorAll('[data-feature-id] span')].find((n) => n.textContent === ${JSON.stringify(LONG)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2), clipped: el.scrollWidth > el.clientWidth }; })()`);
  assert(span && span.clipped, `the long title is truncated on the canvas row (${JSON.stringify(span)})`);
  if (span) {
    const t = await hoverAt(span);
    assert(t === LONG, `hovering the canvas row shows it whole (${t})`);
    await shot("10-canvas-tip");
  }
  const input = await evaluate(`(() => { const el = [...document.querySelectorAll('[data-probe="panel"] input')].find((n) => n.value === ${JSON.stringify(LONG)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2) }; })()`);
  assert(!!input, "the panel shows the same subtask");
  if (input) {
    const t = await hoverAt(input);
    assert(t === LONG, `hovering the panel's title field shows it whole (${t})`);
    await shot("10-panel-tip");
  }
  const short = await evaluate(`(() => { const el = [...document.querySelectorAll('[data-feature-id] span')].find((n) => n.textContent === "Old item"); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 5), y: Math.round(r.top + r.height / 2) }; })()`);
  assert((await hoverAt(short)) === "", "a title that fits gets no tip");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 700, buttons: 0 });
  await settle(100);
  assert((await evaluate(`document.querySelectorAll('[role="tooltip"]').length`)) === 0, "and the tip goes when the pointer leaves");
}

// 9. Phone width, touch input: the picker is a bottom sheet, and a finger on
// the grip drags (touch-action: none) instead of scrolling the panel.
console.log("\n9. Phone width, touch");
{
  // mobile: false on purpose — probe.html has no viewport meta, so a "mobile"
  // override lays the page out at Chrome's 980px default and the phone media
  // query never matches. The app's index.html does carry one.
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await settle(600);
  const before = await kids();
  const g = await need(PANEL_GRIP(0));
  const row2 = await need(`[data-probe="panel"] [data-subtask-row="2"]`);
  const scroll0 = await evaluate(`document.querySelector('[data-probe="panel"]').scrollTop`);
  if (g && row2) {
    const to = { x: g.x, y: row2.bottom - 4 };
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: g.x, y: g.y }] });
    for (let i = 1; i <= 10; i++) {
      await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: g.x, y: Math.round(g.y + ((to.y - g.y) * i) / 10) }] });
      await evaluate("new Promise(r => requestAnimationFrame(r))");
    }
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
  }
  const after = await kids();
  const want = [...before.B.slice(1, 3), before.B[0], ...before.B.slice(3)];
  assert(JSON.stringify(after.B) === JSON.stringify(want), `a finger drag on the grip reorders (${JSON.stringify(before.B)} -> ${JSON.stringify(after.B)})`);
  assert((await evaluate(`document.querySelector('[data-probe="panel"]').scrollTop`)) === scroll0, "and the panel did not scroll under it");
  const btn = await need(`[data-probe="panel"] [data-subtask-row="0"] button[aria-haspopup="dialog"]`);
  if (btn) {
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: btn.x, y: btn.y }] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
    const sheet = await evaluate(`(() => { const d = document.querySelector('[role="dialog"]'); if (!d) return null; const r = d.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, rowH: [...d.querySelectorAll("button")][0]?.getBoundingClientRect().height }; })()`);
    assert(sheet && sheet.left === 0 && sheet.right === 390 && Math.abs(sheet.bottom - 844) < 2, `the picker is a full-width bottom sheet (${JSON.stringify(sheet)})`);
    assert(sheet && sheet.rowH >= 44, `with thumb-sized rows (${sheet?.rowH}px)`);
    await shot("9-phone-sheet");
  }
}

ws.close();
chrome.kill();
server.close();
console.log(failed ? `\n${failed} check(s) FAILED\n` : "\nSubtask moves work in a real browser.\n");
process.exit(failed ? 1 : 0);
