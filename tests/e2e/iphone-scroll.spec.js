const { test, expect, devices } = require("@playwright/test");

test.use({ ...devices["iPhone 15"], serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await page.route("**/api/public-config.js", route => route.fulfill({
    contentType: "application/javascript", body: ""
  }));
  await page.addInitScript(() => {
    localStorage.clear();
    window.testViewport = { height: innerHeight, offsetTop: 0 };
    for (const key of ["height", "offsetTop"]) {
      Object.defineProperty(visualViewport, key, { get: () => window.testViewport[key] });
    }
  });
  await page.goto("/?e2e=1&workspace=shift");
  const editor = page.locator("#notepad-editor");
  await expect(editor).toBeVisible();
  await editor.evaluate(element => {
    element.innerHTML = Array.from({ length: 65 }, (_, i) => `<div>Sample note line ${i + 1}</div>`).join("");
    element.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
});

async function scrollAndMeasure(page, y) {
  await page.evaluate(y => window.scrollTo(0, y), y);
  await expect.poll(() => page.evaluate(() => Math.round(scrollY))).toBe(y);
  // Observe multiple frames, not just the eventual settled position.
  return page.evaluate(async () => {
    const samples = [];
    for (let i = 0; i < 12; i++) {
      await new Promise(requestAnimationFrame);
      const dock = document.querySelector("[data-mobile-tag-dock]");
      samples.push({ top: dock.getBoundingClientRect().top, y: parseFloat(dock.style.getPropertyValue("--mobile-tag-y")) || 0 });
    }
    return samples;
  });
}

test("iPhone Tags stays pinned while scrolling with Safari chrome changing", async ({ page }, testInfo) => {
  const toggle = page.locator("[data-mobile-tag-toggle]");
  await expect(toggle).toBeVisible();
  const initial = await page.locator('[data-mobile-tag-dock]').boundingBox();
  for (const y of [200, 700, 350, 0]) {
    // Browser chrome/overscroll can briefly disagree with the layout viewport;
    // this is not a keyboard and must not move an already fixed button.
    await page.evaluate(y => {
      window.testViewport.height = innerHeight - (y ? 60 : 0);
      window.testViewport.offsetTop = y ? 16 : 0;
      visualViewport.dispatchEvent(new Event("resize"));
    }, y);
    const samples = await scrollAndMeasure(page, y);
    expect(samples.every(sample => sample.y === 0)).toBe(true);
    expect(samples.every(sample => Math.abs(sample.top - initial.y) <= 1)).toBe(true);
  }
  await scrollAndMeasure(page, 700);
  await toggle.tap();
  await expect(page.locator(".mobile-tag-tray")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: testInfo.outputPath("iphone-scrolled-tags.png"), scale: "css" });
  await page.locator('[data-mobile-tag="todo"]').tap();
  await page.keyboard.type("scroll check");
  await expect(page.locator("#notepad-editor")).toContainText("scroll check");
});

test("iPhone keyboard offset does not accumulate during scroll or dismissal", async ({ page }, testInfo) => {
  const editor = page.locator("#notepad-editor");
  await editor.tap({ position: { x: 20, y: 20 } });
  await expect(editor).toBeFocused();
  await page.evaluate(() => {
    window.testViewport.height = 470;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  const dock = page.locator("[data-mobile-tag-dock]");
  const toolbar = page.locator(".mobile-editor-toolbar");
  const bottom = () => toolbar.evaluate(el => el.getBoundingClientRect().bottom);
  // Finish the opening pan before starting an independent scroll gesture.
  await expect.poll(() => page.evaluate(() => uiState.editorVisibleHeight)).toBe(470);
  for (const y of [200, 600, 300, 0]) {
    await scrollAndMeasure(page, y);
    expect(await bottom()).toBeLessThanOrEqual(470 - 44);
    expect(await bottom()).toBeGreaterThan(470 - 90);
  }
  const panSamples = await page.evaluate(() => {
    const samples = [];
    // Pan positions measured in Safari while the real keyboard remained open.
    for (const pan of [156, 116, 76, 0, 22, 82, 165, 0, 178, 0]) {
      window.testViewport.offsetTop = pan;
      visualViewport.dispatchEvent(new Event("scroll"));
      const bar = document.querySelector(".mobile-editor-toolbar").getBoundingClientRect();
      samples.push(visualViewport.height + pan - bar.bottom);
    }
    return samples;
  });
  for (const gap of panSamples) {
    expect(gap).toBeGreaterThanOrEqual(44);
    expect(Math.abs(gap - panSamples[0])).toBeLessThanOrEqual(1);
  }
  await page.evaluate(() => {
    window.testViewport.offsetTop = 0;
    window.testViewport.height = 470;
    visualViewport.dispatchEvent(new Event("scroll"));
    const keyboard = document.createElement("div");
    keyboard.textContent = "Simulated iPhone keyboard";
    Object.assign(keyboard.style, {
      position: "fixed", top: "470px", bottom: "0", left: "0", right: "0",
      background: "#d1d3d9", color: "#242529", textAlign: "center", padding: "30px 10px", zIndex: "9999"
    });
    const assistant = document.createElement("div");
    assistant.textContent = "Keyboard controls";
    Object.assign(assistant.style, {
      position: "absolute", top: "-44px", left: "0", width: "100%", height: "44px",
      background: "#dee1e5", display: "grid", placeItems: "center"
    });
    keyboard.append(assistant);
    keyboard.id = "test-keyboard";
    document.body.appendChild(keyboard);
  });
  await page.locator("[data-mobile-tag-toggle]").tap();
  await expect(page.locator(".mobile-tag-tray")).toHaveCSS("opacity", "1");
  const tray = await page.locator(".mobile-tag-tray").boundingBox();
  expect(tray.y).toBeGreaterThanOrEqual(0);
  expect(tray.y + tray.height).toBeLessThan(470);
  await page.screenshot({ path: testInfo.outputPath("iphone-keyboard-tags.png"), scale: "css" });
  await page.locator("[data-mobile-tag-toggle]").tap();
  await page.evaluate(() => {
    document.activeElement.blur();
    document.querySelector("#test-keyboard").remove();
    window.testViewport.height = innerHeight;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect.poll(() => dock.evaluate(el => parseFloat(el.style.getPropertyValue("--mobile-tag-y")))).toBe(0);
  expect((await scrollAndMeasure(page, 500)).every(sample => sample.y === 0)).toBe(true);
});

test("iPhone toolbar uses only the keyboard offset Safari has not already applied", async ({ page }) => {
  const editor = page.locator("#notepad-editor");
  const toolbar = page.locator(".mobile-editor-toolbar");
  const bottom = () => toolbar.evaluate(el => Math.round(el.getBoundingClientRect().bottom));
  const restingBottom = await bottom();
  const restingInset = await page.evaluate(() => innerHeight) - restingBottom;
  await editor.locator(":scope > div").first().tap();
  await page.evaluate(() => {
    window.testViewport.height = 470;
    // Model Safari moving the fixed container during its keyboard animation.
    document.querySelector("#mobile-tag-root").style.bottom = "100px";
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect.poll(bottom).toBe(470 - restingInset - 44);
  await page.evaluate(() => {
    document.querySelector("#mobile-tag-root").style.bottom = `${innerHeight - 470 + 42}px`;
  });
  await expect.poll(bottom).toBe(470 - restingInset - 44);
  await editor.evaluate(el => {
    el.blur();
    document.querySelector("#mobile-tag-root").style.bottom = "";
    // The keyboard has gone, but the last visual viewport reading is stale.
  });
  await expect.poll(bottom).toBe(restingBottom);
});

test("standalone iPhone keeps the toolbar above an unreported input accessory", async ({ page }, info) => {
  const editor = page.locator("#notepad-editor");
  const toggle = page.locator("[data-mobile-tag-toggle]");
  const dock = page.locator("[data-mobile-tag-dock]");
  await page.evaluate(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(editor).not.toBeFocused();
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  const line = editor.locator(":scope > div").first();
  await line.tap({ position: { x: 56, y: 8 } });
  await expect(editor).toBeFocused();
  await page.evaluate(() => {
    const strip = document.createElement("div");
    strip.id = "test-input-accessory";
    strip.textContent = "Simulated iOS keyboard controls";
    Object.assign(strip.style, {
      position: "fixed", left: "10px", right: "10px", bottom: "8px", height: "48px",
      background: "#dedfe3", borderRadius: "24px", display: "grid", placeItems: "center", zIndex: "9999"
    });
    document.body.appendChild(strip);
  });
  await expect(dock).toHaveAttribute("data-mobile-tag-mode", "input-accessory");
  const toolbar = await page.locator(".mobile-editor-toolbar").boundingBox();
  const strip = await page.locator("#test-input-accessory").boundingBox();
  expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(strip.y - 6);

  const offset = await dock.evaluate(el => parseFloat(el.style.getPropertyValue("--mobile-tag-y")));
  await expect.poll(() => page.evaluate(() => uiState.editorTapScroll)).toBeNull();
  const dockTop = (await dock.boundingBox()).y;
  expect((await scrollAndMeasure(page, 400)).every(sample =>
    sample.y === offset && Math.abs(sample.top - dockTop) <= 1
  )).toBe(true);
  await scrollAndMeasure(page, 0);
  const more = await toggle.boundingBox();
  await editor.evaluate(el => el.blur());
  await expect(editor).not.toBeFocused();
  await toggle.dispatchEvent("click", { clientX: more.x + more.width / 2, clientY: more.y + more.height / 2 });
  await expect(editor).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".mobile-tag-tray")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: info.outputPath("iphone-input-accessory.png"), scale: "css" });
  const close = await toggle.boundingBox();
  await editor.evaluate(el => el.blur());
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.dispatchEvent("click", { clientX: close.x + close.width / 2, clientY: close.y + close.height / 2 });
  await expect(editor).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.locator('[data-mobile-tag="io"]').tap();
  await expect(line.locator('[data-tag="io"]')).toHaveCount(1);
  await page.locator(".mobile-editor-toolbar [data-editor-undo]").tap();
  await expect(line).toHaveText("Sample note line 1");
  await page.locator(".mobile-editor-toolbar [data-editor-redo]").tap();
  await expect(line.locator('[data-tag="io"]')).toHaveCount(1);

  await editor.evaluate(el => {
    el.blur();
    document.querySelector("#test-input-accessory").remove();
  });
  await expect(dock).toHaveAttribute("data-mobile-tag-mode", "native-fixed");
  expect((await scrollAndMeasure(page, 500)).every(sample => sample.y === 0)).toBe(true);
});

test("deep iPhone edit keeps Bed and More I/O reachable above the native keyboard strip", async ({ page }, info) => {
  const editor = page.locator("#notepad-editor");
  const toolbar = page.locator(".mobile-editor-toolbar");
  const more = page.locator("[data-mobile-tag-toggle]");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "standalone", { value: true });
    // The native accessory in the recording overlaps the reported visual viewport.
    window.testViewport.height = 410;
    const keyboard = document.createElement("div");
    keyboard.id = "keyboard-and-strip";
    keyboard.textContent = "Keyboard controls";
    Object.assign(keyboard.style, {
      position: "fixed", inset: "366px 0 0", zIndex: "9999", background: "#ccd0d6",
      textAlign: "center", padding: "10px", font: "14px system-ui"
    });
    document.body.append(keyboard);
    visualViewport.dispatchEvent(new Event("resize"));
  });
  const line = editor.locator(":scope > div").nth(60);
  await line.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 245));
  await line.tap({ position: { x: 75, y: 10 } });
  await page.keyboard.press("End");
  await page.keyboard.type(" practice");
  const assertEditingVisible = async () => {
    await expect(editor).toBeFocused();
    await expect.poll(() => toolbar.evaluate(el => {
      const bar = el.getBoundingClientRect();
      const caret = getCurrentEditorLine()?.getBoundingClientRect();
      const visibleTop = Math.max(visualViewport.offsetTop, document.querySelector(".top-control-stack").getBoundingClientRect().bottom);
      return Boolean(caret && caret.top >= visibleTop && caret.bottom <= bar.top &&
        bar.bottom <= document.querySelector("#keyboard-and-strip").getBoundingClientRect().top);
    })).toBe(true);
  };
  await assertEditingVisible();
  await page.keyboard.press("Enter");
  await page.locator("[data-mobile-direct-tag=bed]").tap();
  await page.keyboard.type("72");
  await assertEditingVisible();
  await page.keyboard.press("Enter");
  await expect(editor.locator("[data-tag=bed]")).toHaveText("Bed 72");
  const beforeMenu = await page.evaluate(() => ({ top: getCurrentEditorLine().getBoundingClientRect().top, id: getCurrentEditorLine().dataset.lineId }));
  // The physical mirrored iPhone sends this mouse prelude to <html> before
  // the real touch. Allowing its default action dismisses the keyboard.
  await page.evaluate(() => {
    const options = { bubbles: true, cancelable: true, clientX: -1, clientY: -scrollY - 1 };
    const html = document.documentElement;
    const pointerAllowed = html.dispatchEvent(new PointerEvent("pointerdown", { ...options, pointerType: "mouse" }));
    if (pointerAllowed && html.dispatchEvent(new MouseEvent("mousedown", options))) document.activeElement.blur();
  });
  await expect(editor).toBeFocused();
  await more.tap();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await assertEditingVisible();
  await expect.poll(() => page.locator(".mobile-tag-tray").evaluate(el =>
    el.getBoundingClientRect().top >= getCurrentEditorLine().getBoundingClientRect().bottom
  )).toBe(true);
  await page.screenshot({ path: info.outputPath("deep-more.png"), scale: "css" });
  await page.locator("[data-mobile-tag=io]").tap();
  await page.keyboard.type(" practice output");
  await assertEditingVisible();
  const ioLine = editor.locator(":scope > div").filter({ has: page.locator("[data-tag=io]") });
  await expect(ioLine).toHaveAttribute("data-line-id", beforeMenu.id);
  await expect(ioLine).toContainText("practice output");
  expect(Math.abs((await ioLine.boundingBox()).y - beforeMenu.top)).toBeLessThan(45);
  await page.screenshot({ path: info.outputPath("deep-io.png"), scale: "css" });
});

for (const standalone of [false, true]) {
  test(`iPhone ${standalone ? "home screen" : "Safari"} keeps Tags visible on the first keyboard frame`, async ({ page }) => {
    const gaps = await page.evaluate(standalone => {
      Object.defineProperty(navigator, "standalone", { value: standalone });
      const editor = document.querySelector("#notepad-editor");
      const toolbar = document.querySelector(".mobile-editor-toolbar");
      window.testViewport.height = innerHeight - 64;
      editor.focus({ preventScroll: true });
      // Sample synchronously, before any animation-frame retries can repair the dock.
      const bottomGap = () => visualViewport.offsetTop + visualViewport.height - toolbar.getBoundingClientRect().bottom;
      const samples = [bottomGap()];
      for (const [loss, pan, event] of [[90, 0, "resize"], [322, 0, "resize"], [322, 116, "scroll"]]) {
        window.testViewport.height = innerHeight - loss;
        window.testViewport.offsetTop = pan;
        // A real visual viewport reports pageTop = scrollY + offsetTop.
        Object.defineProperty(visualViewport, "pageTop", { configurable: true, get: () => scrollY + visualViewport.offsetTop });
        visualViewport.dispatchEvent(new Event(event));
        samples.push(bottomGap());
      }
      return samples;
    }, standalone);
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(44);
      expect(gap).toBeLessThan(90);
    }
  });
}

test("a pending caret correction yields to the next scrolling gesture", async ({ page }) => {
  const editor = page.locator("#notepad-editor");
  const line = editor.locator(":scope > div").nth(40);
  await line.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 240));
  await line.tap({ position: { x: 40, y: 10 } });
  await expect(editor).toBeFocused();
  await expect.poll(() => page.evaluate(() => uiState.editorTapScroll)).toBeNull();
  const drift = await editor.evaluate(async el => {
    const pointer = (type, y) => el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerType: "touch", clientX: 40, clientY: y
    }));
    pointer("pointerdown", 240);
    stabilizeEditorTapScroll(el);
    // A second gesture starts before the first tap's correction frame runs.
    pointer("pointerdown", 260);
    pointer("pointermove", 120);
    scrollBy(0, 110);
    const intended = scrollY;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return scrollY - intended;
  });
  expect(Math.abs(drift)).toBeLessThanOrEqual(1);
});

for (const height of [337, 474]) {
  test(`More reveals the same insertion point after a keyboard-open scroll at ${height}px`, async ({ page }) => {
    const editor = page.locator("#notepad-editor");
    const line = editor.locator(":scope > div").nth(47);
    await line.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 240));
    await line.tap({ position: { x: 41, y: 10 } });
    await page.evaluate(height => {
      window.testViewport.height = height;
      visualViewport.dispatchEvent(new Event("resize"));
    }, height);
    await expect.poll(() => page.evaluate(() => uiState.editorVisibleHeight)).toBe(height);
    const original = await page.evaluate(() => createEditorSelectionBookmark(
      document.querySelector("#notepad-editor"), getSelection().getRangeAt(0)
    ));
    await line.evaluate(el => {
      for (const [type, y] of [["pointerdown", 230], ["pointermove", 410], ["pointercancel", 410]]) {
        el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", clientX: 40, clientY: y }));
      }
      scrollBy(0, -235);
    });
    const gap = () => line.evaluate(el => document.querySelector(".mobile-editor-toolbar").getBoundingClientRect().top - el.getBoundingClientRect().bottom);
    await expect.poll(gap).toBeLessThan(0);
    await page.locator("[data-mobile-tag-toggle]").tap();
    await expect(page.locator("[data-mobile-tag-toggle]")).toHaveAttribute("aria-expanded", "true");
    await expect.poll(gap).toBeGreaterThan(0);
    await expect(editor).toBeFocused();
    expect(await page.evaluate(() => createEditorSelectionBookmark(
      document.querySelector("#notepad-editor"), getSelection().getRangeAt(0)
    ))).toEqual(original);
    await page.locator("[data-mobile-tag=io]").tap();
    // The closing tray must disappear immediately; its desktop grid would cover the line.
    const tray = page.locator(".mobile-tag-tray");
    expect(await tray.evaluate(el => !el.getClientRects().length || getComputedStyle(el).visibility === "hidden")).toBe(true);
    await expect(line.locator("[data-tag=io]")).toHaveCount(1);
  });
}

async function openKeyboard(page, height) {
  await page.evaluate(height => {
    window.testViewport.height = height;
    visualViewport.dispatchEvent(new Event("resize"));
  }, height);
  await expect.poll(() => page.evaluate(() => uiState.editorVisibleHeight)).toBe(height);
}

// Act, then watch every frame of the caret settle period. Opposing corrections
// can end on a good frame, so the final position alone cannot detect them.
async function actAndWatch(page, action) {
  await page.evaluate(() => {
    const watch = window.caretWatch = { on: true, scrolls: [], minKeyboardGap: Infinity };
    const sample = () => {
      if (!watch.on) return;
      watch.scrolls.push(scrollY);
      const bar = document.querySelector(".mobile-editor-toolbar").getBoundingClientRect();
      const gap = visualViewport.offsetTop + visualViewport.height - bar.bottom;
      watch.minKeyboardGap = Math.min(watch.minKeyboardGap, bar.height ? gap : 0);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await action();
  await page.waitForTimeout(550);
  return page.evaluate(() => {
    window.caretWatch.on = false;
    const moves = window.caretWatch.scrolls.map((y, i, all) => i ? Math.sign(Math.round(y - all[i - 1])) : 0).filter(Boolean);
    // Independent of the app's caret measurement: insert, measure and remove a marker.
    const selection = getSelection();
    const saved = selection.getRangeAt(0).cloneRange();
    const marker = document.createElement("span");
    marker.textContent = "​";
    selection.getRangeAt(0).cloneRange().insertNode(marker);
    const caret = marker.getBoundingClientRect();
    marker.remove();
    selection.removeAllRanges();
    selection.addRange(saved);
    return {
      minKeyboardGap: window.caretWatch.minKeyboardGap,
      reversals: moves.filter((move, i) => i && move !== moves[i - 1]).length,
      belowHeader: caret.top - document.querySelector(".top-control-stack").getBoundingClientRect().bottom,
      aboveToolbar: document.querySelector(".mobile-editor-toolbar").getBoundingClientRect().top - caret.bottom
    };
  });
}

function dragNote(page, distance) {
  return page.locator("#notepad-editor").evaluate((el, distance) => {
    for (const [type, y] of [["pointerdown", 230], ["pointermove", 330], ["pointercancel", 330]]) {
      el.children[47].dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", clientX: 40, clientY: y }));
    }
    scrollBy(0, distance);
  }, distance);
}

const wrapped = "Synthetic entry with enough words to wrap over many rows on a phone. ".repeat(6);
const expectSettled = result => {
  expect(result.minKeyboardGap).toBeGreaterThanOrEqual(44);
  expect(result.reversals).toBeLessThanOrEqual(1);
  expect(result.belowHeader).toBeGreaterThanOrEqual(0);
  expect(result.aboveToolbar).toBeGreaterThanOrEqual(0);
};

for (const height of [337, 380, 474]) {
  test(`wrapped note keeps the caret row through Bed 72, More and I/O at ${height}px`, async ({ page }, info) => {
    const editor = page.locator("#notepad-editor");
    const line = editor.locator(":scope > div").nth(47);
    await line.evaluate((el, text) => {
      el.textContent = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      scrollBy(0, el.getBoundingClientRect().top - 240);
    }, wrapped);
    await line.tap({ position: { x: 41, y: 10 } });
    await openKeyboard(page, height);
    await page.locator("[data-mobile-direct-tag=bed]").tap();
    await page.keyboard.type("72");
    expectSettled(await actAndWatch(page, () => page.keyboard.press("Enter")));
    await expect(editor.locator("[data-tag=bed]")).toHaveText("Bed 72");
    const bookmark = () => page.evaluate(() => createEditorSelectionBookmark(
      document.querySelector("#notepad-editor"), getSelection().getRangeAt(0)
    ));
    const more = page.locator("[data-mobile-tag-toggle]");
    for (const distance of [-400, 400]) {
      const original = await bookmark();
      await dragNote(page, distance);
      expectSettled(await actAndWatch(page, () => more.tap()));
      await expect(more).toHaveAttribute("aria-expanded", "true");
      expect(await bookmark()).toEqual(original);
      if (distance < 0) await more.tap();
    }
    await page.screenshot({ path: info.outputPath("wrapped-more.png"), scale: "css" });
    expectSettled(await actAndWatch(page, () => page.locator("[data-mobile-tag=io]").tap()));
    await page.keyboard.type("synthetic output");
    await expect(editor).toBeFocused();
    await expect(editor.locator(":scope > div").filter({ has: page.locator("[data-tag=io]") })).toContainText("synthetic output");
    await page.screenshot({ path: info.outputPath("wrapped-io.png"), scale: "css" });
  });

  test(`More reveals the end of a wrapped line without bouncing at ${height}px`, async ({ page }) => {
    const line = page.locator("#notepad-editor > div").nth(47);
    await line.evaluate((el, text) => {
      el.textContent = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      scrollBy(0, el.getBoundingClientRect().top - 240);
    }, wrapped);
    await line.tap({ position: { x: 41, y: 10 } });
    await openKeyboard(page, height);
    // Between nodes WebKit gives a collapsed range no rectangle of its own.
    await page.evaluate(() => {
      const range = document.createRange();
      const el = document.querySelector("#notepad-editor").children[47];
      range.setStart(el, el.childNodes.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await page.waitForTimeout(100);
    await dragNote(page, -400);
    expectSettled(await actAndWatch(page, () => page.locator("[data-mobile-tag-toggle]").tap()));
  });
}

test("iPhone tag choice stays inside a panned keyboard viewport", async ({ page }, info) => {
  const editor = page.locator("#notepad-editor");
  const line = editor.locator(":scope > div").nth(47);
  await line.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 240));
  await line.tap({ position: { x: 41, y: 10 } });
  await openKeyboard(page, 337);
  const more = page.locator("[data-mobile-tag-toggle]");
  await more.tap();
  await page.locator("[data-mobile-tag=io]").tap();
  await more.tap();
  await page.locator("[data-mobile-tag=io]").tap();
  const card = page.locator(".tag-choice-card");
  await expect(card).toBeVisible();
  for (const pan of [0, 116, 178, 40]) {
    const box = await card.evaluate((el, pan) => {
      window.testViewport.offsetTop = pan;
      visualViewport.dispatchEvent(new Event("scroll"));
      const rect = el.getBoundingClientRect();
      const toolbar = document.querySelector(".mobile-editor-toolbar").getBoundingClientRect();
      return { top: rect.top - pan, gap: toolbar.top - rect.bottom };
    }, pan);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.gap).toBeGreaterThanOrEqual(0);
  }
  await page.screenshot({ path: info.outputPath("panned-choice.png"), scale: "css" });
});

test("a delayed iPhone click cannot rewind the first character before Bed and I/O", async ({ page }) => {
  const line = page.locator("#notepad-editor > div").nth(47);
  await line.evaluate(async el => {
    scrollBy(0, el.getBoundingClientRect().top - 280);
    el.parentElement.focus({ preventScroll: true });
    getSelection().collapse(el.firstChild, 7);
    for (const type of ["pointerdown", "pointerup"]) {
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch" }));
    }
    // Mirrored Safari sent input at offset 8, then hit-tested the original
    // tap at offset 7 again before dispatching its delayed click.
    document.execCommand("insertText", false, "x");
    await new Promise(resolve => setTimeout(resolve, 350));
    getSelection().collapse(el.firstChild, 7);
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const offset = () => line.evaluate(el => {
    const prefix = document.createRange();
    prefix.setStart(el, 0);
    prefix.setEnd(getSelection().anchorNode, getSelection().anchorOffset);
    return prefix.toString().length;
  });
  expect(await offset()).toBe(8);
  await page.locator("[data-mobile-direct-tag=bed]").tap();
  await page.keyboard.type("72");
  await page.keyboard.press("Enter");
  await page.locator("[data-mobile-tag-toggle]").tap();
  await page.locator("[data-mobile-tag=io]").tap();
  await page.keyboard.type("50");
  const edited = page.locator("#notepad-editor > div").filter({ has: page.locator("[data-tag=io]") });
  await expect(edited).toHaveText(/Sample x.*50note line 48/);
  await edited.tap({ position: { x: 3, y: 10 } });
  await page.keyboard.type("Z");
  await expect(edited).toHaveText(/^ZSample/);
});

test("Mirroring cannot turn the first note tap into a Bed press during a pan", async ({ page }) => {
  const editor = page.locator("#notepad-editor");
  const prevented = await editor.evaluate(el => {
    const line = el.children[47];
    scrollBy(0, line.getBoundingClientRect().top - 350);
    const offscreen = new PointerEvent("pointerdown", {
      pointerType: "mouse", clientX: -1, clientY: -scrollY - 1, bubbles: true, cancelable: true
    });
    document.documentElement.dispatchEvent(offscreen);
    for (const type of ["pointerdown", "pointerup"]) {
      line.dispatchEvent(new PointerEvent(type, { pointerType: "touch", bubbles: true }));
    }
    el.focus({ preventScroll: true });
    getSelection().collapse(line.firstChild, 7);
    document.dispatchEvent(new Event("selectionchange"));
    getSelection().collapse(document.querySelector(".top-control-stack"), 0);
    document.dispatchEvent(new Event("selectionchange"));
    const restored = getSelection().anchorNode === line.firstChild && getSelection().anchorOffset === 7;
    scrollBy(0, -412);
    const bed = document.querySelector("[data-mobile-direct-tag=bed]");
    for (const type of ["mousedown", "click"]) {
      bed.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 }));
    }
    return { offscreen: offscreen.defaultPrevented, restored };
  });
  expect(prevented).toEqual({ offscreen: true, restored: true });
  await expect(editor.locator("[data-tag=bed]")).toHaveCount(0);
  await page.locator("[data-mobile-direct-tag=bed]").tap();
  await expect(editor.locator("[data-tag=bed]")).toHaveCount(1);
  await expect(editor).toBeFocused();
});

test("a keyboard already open on the first focused frame reveals the tapped row", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const editor = document.querySelector("#notepad-editor");
    const line = editor.children[47];
    scrollBy(0, line.getBoundingClientRect().top - 350);
    await new Promise(requestAnimationFrame);
    // Safari can finish resizing before any focused frame or delayed click.
    editor.focus({ preventScroll: true });
    getSelection().collapse(line.firstChild, 7);
    window.testViewport.height = 474;
    visualViewport.dispatchEvent(new Event("resize"));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const range = getSelection().getRangeAt(0);
    return {
      gap: document.querySelector(".mobile-editor-toolbar").getBoundingClientRect().top - range.getBoundingClientRect().bottom,
      same: range.startContainer === line.firstChild && range.startOffset === 7
    };
  });
  expect(result.same).toBe(true);
  expect(result.gap).toBeGreaterThanOrEqual(14);
});

test("an iPhone focus loss during More and I/O keeps the pressed button above the keyboard", async ({ page }) => {
  const editor = page.locator("#notepad-editor");
  await editor.evaluate(el => {
    const line = el.children[47];
    scrollBy(0, line.getBoundingClientRect().top - 310);
    el.focus({ preventScroll: true });
    getSelection().collapse(line.firstChild, 7);
  });
  await openKeyboard(page, 474);
  const more = page.locator("[data-mobile-tag-toggle]");
  const io = page.locator("[data-mobile-tag=io]");
  for (const button of [more, io]) {
    const before = await button.boundingBox();
    await button.dispatchEvent("pointerdown", { pointerType: "touch", button: 0 });
    await editor.evaluate(el => el.blur());
    // Hold across the focusout timer. A synthetic click alone could still
    // reach a button that moved under the keyboard or disappeared entirely.
    await page.waitForTimeout(110);
    const during = await button.boundingBox();
    expect(during).not.toBeNull();
    expect(Math.abs(during.y - before.y)).toBeLessThanOrEqual(1);
    expect(during.y + during.height).toBeLessThanOrEqual(474 - 44);
    await button.dispatchEvent("click");
    await expect(editor).toBeFocused();
  }
  await page.keyboard.type("50");
  await expect(editor.locator(":scope > div").nth(47)).toHaveText(/Sample .*I\/O.*50note line 48/);

  await more.dispatchEvent("pointerdown", { pointerType: "touch", button: 0 });
  await editor.evaluate(el => el.blur());
  await more.dispatchEvent("pointercancel", { pointerType: "touch" });
  await expect(page.locator("[data-mobile-tag-dock]")).toHaveAttribute("data-mobile-tag-mode", "native-fixed");
  await expect(editor).not.toBeFocused();
});

test("a staged iPhone keyboard resize cannot scroll to Safari's temporary first-line caret", async ({ page }) => {
  const positions = await page.locator("#notepad-editor").evaluate(async editor => {
    const line = editor.children[47];
    const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    scrollBy(0, line.getBoundingClientRect().top - 310);
    await frames();
    const start = scrollY;
    line.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", clientX: 40, clientY: 320 }));
    editor.focus({ preventScroll: true });
    getSelection().collapse(editor.firstChild.firstChild, 0);
    await frames();
    const samples = [];
    for (const height of [560, 474]) {
      window.testViewport.height = height;
      visualViewport.dispatchEvent(new Event("resize"));
      for (let frame = 0; frame < 2; frame++) {
        await new Promise(requestAnimationFrame);
        samples.push(scrollY - start);
      }
    }
    getSelection().collapse(line.firstChild, 7);
    line.click();
    await frames();
    return { samples, same: getSelection().anchorNode === line.firstChild && getSelection().anchorOffset === 7 };
  });
  expect(positions.same).toBe(true);
  expect(Math.max(...positions.samples.map(Math.abs))).toBeLessThanOrEqual(1);
});

for (const height of [337, 474]) {
  test(`More clears the first word on a new wrapped row after Bed at ${height}px`, async ({ page }) => {
    const line = page.locator("#notepad-editor > div").nth(47);
    const point = await line.evaluate((el, text) => {
      el.textContent = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      scrollBy(0, el.getBoundingClientRect().top - 220);
      const range = document.createRange();
      range.selectNodeContents(el);
      const row = range.getClientRects()[1];
      return { x: row.left + 1, y: row.top + 8 };
    }, wrapped);
    await page.touchscreen.tap(point.x, point.y);
    const offset = await page.evaluate(() => getSelection().anchorOffset);
    expect(offset).toBeGreaterThan(0);
    await openKeyboard(page, height);
    await page.locator("[data-mobile-direct-tag=bed]").tap();
    await page.keyboard.type("72");
    await page.keyboard.press("Enter");
    await expect(page.locator("#notepad-editor [data-tag=bed]")).toHaveText("Bed 72");
    await dragNote(page, -400);
    await page.locator("[data-mobile-tag-toggle]").tap();
    // Measure the first printed character after the caret, even if WebKit
    // has split the text into two nodes at the wrap boundary.
    await expect.poll(() => page.evaluate(() => {
      const range = getSelection().getRangeAt(0).cloneRange();
      const line = document.querySelector("#notepad-editor").children[48];
      range.setEnd(line, line.childNodes.length);
      const word = range.getClientRects()[0];
      const toolbar = document.querySelector(".mobile-editor-toolbar").getBoundingClientRect();
      const header = document.querySelector(".top-control-stack").getBoundingClientRect();
      return Math.min(word.top - header.bottom, toolbar.top - word.bottom, visualViewport.height - 44 - toolbar.bottom);
    })).toBeGreaterThanOrEqual(0);
    await page.locator("[data-mobile-tag=io]").tap();
    await page.keyboard.type("50");
    const edited = page.locator("#notepad-editor > div").nth(48);
    await expect(edited).toContainText(wrapped.slice(0, offset).trimEnd());
    await expect(edited).toContainText("50" + wrapped.slice(offset, offset + 8));
  });
}

test("a cancelled iPhone tag press closes the menu only when editing has ended", async ({ page }, info) => {
  const editor = page.locator("#notepad-editor");
  const dock = page.locator("[data-mobile-tag-dock]");
  const more = page.locator("[data-mobile-tag-toggle]");
  const io = page.locator("[data-mobile-tag=io]");
  await editor.evaluate(el => {
    const line = el.children[47];
    scrollBy(0, line.getBoundingClientRect().top - 310);
    el.focus({ preventScroll: true });
    getSelection().collapse(line.firstChild, 7);
  });
  await openKeyboard(page, 474);
  await more.tap();
  await expect(more).toHaveAttribute("aria-expanded", "true");

  // Swiping the tag row while still editing must leave the menu usable.
  await io.dispatchEvent("pointerdown", { pointerType: "touch", button: 0 });
  await io.dispatchEvent("pointercancel", { pointerType: "touch" });
  await expect(editor).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "true");

  await io.dispatchEvent("pointerdown", { pointerType: "touch", button: 0 });
  await editor.evaluate(el => el.blur());
  // Outlast the focusout timer, which keeps the menu open for this press.
  await page.waitForTimeout(110);
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await io.dispatchEvent("pointercancel", { pointerType: "touch" });
  await page.evaluate(() => {
    window.testViewport.height = innerHeight;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(dock).toHaveAttribute("data-mobile-tag-mode", "native-fixed");
  await expect(editor.locator("[data-tag=io]")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("cancelled-press.png"), scale: "css" });

  // With no editing session, a cancelled swipe keeps the menu the user opened.
  await more.tap();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await io.dispatchEvent("pointerdown", { pointerType: "touch", button: 0 });
  await io.dispatchEvent("pointercancel", { pointerType: "touch" });
  await expect(more).toHaveAttribute("aria-expanded", "true");
});

// iOS 27 Safari shrinks innerHeight together with the visual viewport, so the
// toolbar stays native-fixed instead of using the document-keyboard mode above.
for (const { name, top } of [{ name: "far below", top: 500 }, { name: "just inside", top: 340 }]) {
  test(`a slow page-resizing keyboard reveals a tapped row ${name} its top edge`, async ({ page }) => {
    const height = 384;
    await page.locator("#notepad-editor").evaluate((editor, { height, top }) => {
      const line = editor.children[47];
      const fullHeight = innerHeight;
      scrollBy(0, line.getBoundingClientRect().top - top);
      window.rowStart = scrollY;
      editor.focus({ preventScroll: true });
      getSelection().collapse(line.firstChild, 7);
      line.click();
      addEventListener("resize", () => {
        // Simulator Safari kept the old fixed rectangle for 50-150ms.
        const root = document.querySelector("#mobile-tag-root");
        root.style.bottom = `${height - fullHeight}px`;
        window.testViewport.height = height;
        visualViewport.dispatchEvent(new Event("resize"));
        setTimeout(() => {
          window.rowSettled = scrollY;
          root.style.bottom = "";
        }, 150);
      }, { once: true, capture: true });
    }, { height, top });
    // A cold keyboard arrives after the 400ms post-tap settle period.
    await page.waitForTimeout(700);
    await page.setViewportSize({ width: page.viewportSize().width, height });
    await page.waitForFunction(() => window.rowSettled !== undefined);
    await page.waitForTimeout(500);
    const result = await page.evaluate(height => {
      const toolbar = document.querySelector(".mobile-editor-toolbar");
      const caret = getSelection().getRangeAt(0).getBoundingClientRect();
      const bar = toolbar.getBoundingClientRect();
      return {
        mode: toolbar.closest("[data-mobile-tag-dock]").dataset.mobileTagMode,
        gap: bar.top - caret.bottom,
        keyboardGap: height - bar.bottom,
        moved: scrollY - window.rowStart,
        lateMove: scrollY - window.rowSettled
      };
    }, height);
    expect(result.mode).toBe("native-fixed");
    expect(result.gap).toBeGreaterThanOrEqual(14);
    expect(result.keyboardGap).toBeGreaterThanOrEqual(0);
    expect(result.moved).toBeGreaterThan(0);
    expect(result.lateMove).toBe(0);
  });
}

test("a page-resizing keyboard keeps the caret row through Bed 72, More and I/O", async ({ page }, info) => {
  const editor = page.locator("#notepad-editor");
  const line = editor.locator(":scope > div").nth(47);
  await line.evaluate((el, text) => {
    el.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    scrollBy(0, el.getBoundingClientRect().top - 420);
  }, wrapped);
  await line.tap({ position: { x: 41, y: 60 } });
  await page.setViewportSize({ width: page.viewportSize().width, height: 384 });
  await openKeyboard(page, 384);
  const dock = page.locator("[data-mobile-tag-dock]");
  await expect(dock).toHaveAttribute("data-mobile-tag-mode", "native-fixed");
  // This Safari reserves its own space for the keyboard controls, so the
  // toolbar only has to stay inside the page rather than 44px above it.
  const expectVisible = result => {
    expect(result.minKeyboardGap).toBeGreaterThanOrEqual(0);
    expect(result.reversals).toBeLessThanOrEqual(1);
    expect(result.belowHeader).toBeGreaterThanOrEqual(0);
    expect(result.aboveToolbar).toBeGreaterThanOrEqual(0);
  };
  await page.locator("[data-mobile-direct-tag=bed]").tap();
  await page.keyboard.type("72");
  expectVisible(await actAndWatch(page, () => page.keyboard.press("Enter")));
  await expect(editor.locator("[data-tag=bed]")).toHaveText("Bed 72");
  const more = page.locator("[data-mobile-tag-toggle]");
  for (const distance of [-400, 400]) {
    await dragNote(page, distance);
    expectVisible(await actAndWatch(page, () => more.tap()));
    if (distance < 0) await more.tap();
  }
  expectVisible(await actAndWatch(page, () => page.locator("[data-mobile-tag=io]").tap()));
  await page.keyboard.type("50");
  await expect(editor.locator(":scope > div").filter({ has: page.locator("[data-tag=io]") })).toContainText("50");
  await expect(dock).toHaveAttribute("data-mobile-tag-mode", "native-fixed");
  await page.screenshot({ path: info.outputPath("resized-page-io.png"), scale: "css" });
});

// Model the pan suggested by the recording separately from the viewport
// values the positioning code sees. Keep the keyboard strip at a fixed screen Y.
for (const embedded of [true, false]) {
  test(`Home Screen toolbar stays tappable with pan ${embedded ? "inside" : "outside"} client rectangles`, async ({ page }, info) => {
    const frames = await page.evaluate(embedded => {
      Object.defineProperty(navigator, "standalone", { value: true });
      const editor = document.querySelector("#notepad-editor");
      const root = document.querySelector("#mobile-tag-root");
      const bar = document.querySelector(".mobile-editor-toolbar");
      const line = editor.children[47];
      scrollBy(0, line.getBoundingClientRect().top - 315);
      editor.focus({ preventScroll: true });
      getSelection().collapse(line.firstChild, 7);
      window.testViewport.height = 474;
      let pan = 0;
      Object.defineProperty(visualViewport, "pageTop", { get: () => scrollY + pan });
      const keyboard = document.createElement("div");
      keyboard.textContent = "iOS controls";
      keyboard.style.cssText = "position:fixed;inset:430px 0 0;background:#c7ccd0;z-index:9999;text-align:center;padding:16px";
      document.body.append(keyboard);
      visualViewport.dispatchEvent(new Event("resize"));
      const result = [];
      for (pan of [0, 28, 59, 92, 99, 176, 14, 0, 59, 92, 92, 0]) {
        // Either client rectangles move with the visible area, or a separate
        // screen clip lies below the layout viewport's origin.
        const clip = embedded ? 0 : pan;
        root.style.transform = embedded ? `translateY(-${pan}px)` : "";
        keyboard.style.top = 430 + clip + "px";
        window.testViewport.offsetTop = pan;
        visualViewport.dispatchEvent(new Event("scroll"));
        const rect = bar.getBoundingClientRect();
        const hit = [...bar.querySelectorAll("[data-mobile-direct-tag], [data-mobile-tag-toggle]")].every(btn => {
          const r = btn.getBoundingClientRect();
          return btn.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 2));
        });
        result.push({ top: rect.top - clip, gap: keyboard.getBoundingClientRect().top - rect.bottom, hit });
      }
      return result;
    }, embedded);
    expect(frames.every(f => f.hit && f.gap >= 5 && f.gap <= 9 && Math.abs(f.top - frames[0].top) <= 1), JSON.stringify(frames)).toBe(true);
    await page.screenshot({ path: info.outputPath("home-screen-tags.png"), scale: "css" });
  });
}

test("Home Screen ignores a stale pageTop on the first frame of a caret scroll", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 894 });
  const frames = await page.evaluate(() => {
    Object.defineProperty(navigator, "standalone", { value: true });
    const editor = document.querySelector("#notepad-editor");
    editor.style.minHeight = "3500px";
    editor.focus({ preventScroll: true });
    getSelection().collapse(editor.children[47].firstChild, 7);
    const bar = document.querySelector(".mobile-editor-toolbar");
    window.testViewport.height = 506;
    let reported;
    Object.defineProperty(visualViewport, "pageTop", { get: () => reported });
    // Home Screen readings during keyboard opening and line breaks. The
    // keyboard stays still while scrollY changes ahead of pageTop.
    return [[1260, 1028, 388], [1260, 1260, 388], [1199, 1189, 0],
      [1226, 1199, 10], [1226, 1191, 19], [1253, 1226, 54], [1548, 1468, 296],
      [1548, 1548, 376]].map(([y, stale, pan]) => {
      window.testViewport.offsetTop = pan;
      reported = stale;
      window.scrollTo(0, y);
      visualViewport.dispatchEvent(new Event("scroll"));
      const r = bar.getBoundingClientRect();
      return [scrollY === y, Math.round(r.bottom), bar.contains(document.elementFromPoint(55, 430))];
    });
  });
  expect(frames).toEqual(frames.map(() => [true, 456, true]));
});

test("Home Screen keeps Tags reachable after a blur while the keyboard still obscures the note", async ({ page }) => {
  const editor = page.locator("#notepad-editor");
  const more = page.locator("[data-mobile-tag-toggle]");
  await editor.evaluate(el => {
    Object.defineProperty(navigator, "standalone", { value: true });
    const line = el.children[47];
    scrollBy(0, line.getBoundingClientRect().top - 275);
    el.focus({ preventScroll: true });
    getSelection().collapse(line.firstChild, 7);
    rememberEditorSelection(el);
  });
  await openKeyboard(page, 474);
  const misses = await more.evaluate(async button => {
    const before = button.getBoundingClientRect().top;
    document.querySelector("#notepad-editor").blur();
    const start = performance.now();
    const failures = [];
    // Cover the 2.5 s gap in the recording, including time after the last
    // queued dock update. A final-position assertion misses temporary drops.
    let moved = false;
    let reversed = false;
    do {
      await new Promise(requestAnimationFrame);
      if (!moved && performance.now() - start > 430) {
        scrollBy(0, 120);
        moved = true;
        await new Promise(requestAnimationFrame);
      }
      if (!reversed && performance.now() - start > 2200) {
        scrollBy(0, -100);
        reversed = true;
        await new Promise(requestAnimationFrame);
      }
      const r = button.getBoundingClientRect();
      if (Math.abs(r.top - before) > 1 || r.bottom > 430 ||
          !button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
        failures.push([Math.round(performance.now() - start), r.top]);
      }
    } while (performance.now() - start < 2600);
    return failures;
  });
  expect(misses).toEqual([]);
  await more.tap();
  await expect(editor).toBeFocused();
  await page.locator("[data-mobile-tag=io]").tap();
  await page.keyboard.type("50");
  await expect(editor.locator(":scope > div").nth(47)).toHaveText(/Sample .*I\/O.*50note line 48/);
  await editor.evaluate(el => {
    el.blur();
    window.testViewport.height = innerHeight;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect(page.locator("[data-mobile-tag-dock]")).toHaveAttribute("data-mobile-tag-mode", "native-fixed");
});

test("Home Screen uses only one inset after the keyboard resizes the whole page", async ({ page }) => {
  await page.locator("#notepad-editor").evaluate(el => {
    Object.defineProperty(navigator, "standalone", { value: true });
    el.focus({ preventScroll: true });
    window.testViewport.height = 416;
  });
  await page.setViewportSize({ width: page.viewportSize().width, height: 416 });
  const bar = page.locator(".mobile-editor-toolbar");
  await expect.poll(async () => {
    const rect = await bar.boundingBox();
    return Math.round(416 - rect.y - rect.height);
  }, { timeout: 2400 }).toBe(6);
});
