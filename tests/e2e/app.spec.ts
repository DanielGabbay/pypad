import { expect, test } from "@playwright/test";
import { boot, consoleText, gutterLine, pausedAt, setCode, status, toolsReady, typeInput, variable, wordPoint } from "./helpers";

test("boots cross-origin isolated and runs the sample with input()", async ({ page }) => {
  const errors = await boot(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.getByTestId("run").click();
  await expect(consoleText(page)).toContainText("What is your name?");
  await expect(page.getByTestId("status")).toContainText("Waiting for input");
  await typeInput(page, "Daniel");
  await expect(consoleText(page)).toContainText("Hello, Daniel!");
  await expect(consoleText(page)).toContainText("Finished in");
  await status(page, "idle");
  expect(errors).toEqual([]);
});

test("breakpoints, stepping, variables, inline values and editing a variable", async ({ page }) => {
  await boot(page);
  await setCode(page, ["def add(a, b):", "    total = a + b", "    return total", "", "x = add(2, 3)", "y = add(x, 10)", "print('y is', y)"].join("\n"));
  await gutterLine(page, 5).click();
  await expect(page.locator(".cm-bp-gutter .cm-bp-normal")).toHaveCount(1);
  await page.getByTestId("debug").click();
  await pausedAt(page, 5);
  await expect(page.locator(".cm-debug-line")).toContainText("x = add(2, 3)");

  await page.getByRole("button", { name: "Step into" }).click();
  await pausedAt(page, 2);
  await expect(variable(page, "a")).toContainText("2");
  await expect(page.locator(".frame")).toHaveCount(2);
  await page.getByRole("button", { name: "Step over" }).click();
  await pausedAt(page, 3);
  await expect(variable(page, "total")).toContainText("5");
  await expect(page.locator(".cm-inline-value", { hasText: "total = 5" }).first()).toBeVisible();

  await page.getByRole("button", { name: "Step out" }).click();
  await pausedAt(page, 6);
  await expect(variable(page, "x")).toContainText("5");

  // Change x to 100 while paused; the program must see the new value.
  await variable(page, "x").getByRole("button", { name: "Edit x" }).click();
  await page.locator(".var-edit").fill("100");
  await page.locator(".var-edit").press("Enter");
  await expect(variable(page, "x")).toContainText("100");

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(consoleText(page)).toContainText("y is 110");
  await status(page, "idle");
});

test("conditional breakpoint, watch expression and debug console", async ({ page }) => {
  await boot(page);
  await setCode(page, ["total = 0", "for i in range(50):", "    total += i", "print(total)"].join("\n"));
  await gutterLine(page, 3).click({ button: "right" });
  await page.getByPlaceholder(/i == 7/).fill("i == 42");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".cm-bp-conditional")).toHaveCount(1);

  await page.getByTestId("debug").click();
  await pausedAt(page, 3);
  await expect(variable(page, "i")).toContainText("42");

  await page.getByRole("button", { name: "Add watch expression" }).click();
  await page.getByPlaceholder("len(items)").fill("total * 2");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(variable(page, "total * 2")).toContainText("1722");

  await typeInput(page, "i + 1000");
  await expect(consoleText(page)).toContainText("1042");
  await typeInput(page, "total = -5");
  await expect(variable(page, "total").first()).toContainText("-5");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(consoleText(page)).toContainText("Finished in");
  await expect(consoleText(page)).toContainText(String(-5 + 42 + 43 + 44 + 45 + 46 + 47 + 48 + 49));
});

test("uncaught exception pauses post-mortem and traceback lines are clickable", async ({ page }) => {
  await boot(page);
  await setCode(page, ["def boom(n):", "    d = n - n", "    return 1 / d", "", "boom(3)"].join("\n"));
  await page.getByTestId("debug").click();
  await pausedAt(page, 3);
  await expect(page.locator(".exception-card")).toContainText("ZeroDivisionError");
  await expect(page.locator(".cm-debug-line-exception")).toHaveCount(1);
  await expect(variable(page, "d")).toContainText("0");
  await page.getByRole("button", { name: "Continue" }).click();
  await status(page, "idle");
  await expect(consoleText(page)).toContainText("ZeroDivisionError: division by zero");
  await expect(consoleText(page)).not.toContainText("pypad_rt");
  await page.locator(".cl-link", { hasText: "line 3" }).click();
  await expect(page.locator(".cm-activeLine")).toContainText("return 1 / d");
});

test("an infinite loop can be stopped and paused", async ({ page }) => {
  await boot(page);
  await setCode(page, ["n = 0", "while True:", "    n += 1"].join("\n"));
  await page.getByTestId("run").click();
  await status(page, "running");
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "Stop" }).click();
  await status(page, "idle", 10_000);
  await expect(consoleText(page)).toContainText("Stopped");

  await page.getByTestId("debug").click();
  await status(page, "running");
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "Pause" }).click();
  await status(page, "paused");
  await expect(page.locator(".frame")).toHaveCount(1);
  // If Pause landed before the first line ran, n does not exist yet: step once.
  await page.getByRole("button", { name: "Step over" }).click();
  await status(page, "paused");
  await expect(variable(page, "n")).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await status(page, "idle", 10_000);

  // The interpreter is still healthy afterwards.
  await setCode(page, "print('still alive')");
  await page.getByTestId("run").click();
  await expect(consoleText(page)).toContainText("still alive");
});

test("interactive console keeps state and handles multi-line blocks", async ({ page }) => {
  await boot(page);
  await typeInput(page, "x = 21");
  await typeInput(page, "x * 2");
  await expect(consoleText(page)).toContainText("42");
  await typeInput(page, "def twice(v):");
  await typeInput(page, "    return v * 2");
  await typeInput(page, "");
  await typeInput(page, "twice(x) + 1");
  await expect(consoleText(page)).toContainText("43");
  await typeInput(page, "1/0");
  await expect(consoleText(page)).toContainText("ZeroDivisionError");
  await status(page, "idle");
});

test("works through the service-worker relay when SharedArrayBuffer is unavailable", async ({ page }) => {
  await boot(page, "?nosab");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator(".about")).toContainText("Service worker relay");
  await page.keyboard.press("Escape");
  await page.locator(".popover-backdrop").click({ position: { x: 5, y: 400 } });

  await setCode(page, ["name = input('Who? ')", "greeting = 'Hi ' + name", "print(greeting)", "while True:", "    pass"].join("\n"));
  await gutterLine(page, 3).click();
  await page.getByTestId("debug").click();
  await expect(consoleText(page)).toContainText("Who?");
  await typeInput(page, "relay");
  await pausedAt(page, 3);
  await expect(variable(page, "greeting")).toContainText("Hi relay");
  await page.getByRole("button", { name: "Step over" }).click();
  await pausedAt(page, 4);
  await expect(consoleText(page)).toContainText("Hi relay");
  await page.getByRole("button", { name: "Continue" }).click();
  await status(page, "running");
  await page.getByRole("button", { name: "Stop" }).click();
  await status(page, "idle", 30_000);
});

test("asyncio programs run and can be debugged", async ({ page }) => {
  await boot(page);
  await setCode(page, [
    "import asyncio", "", "async def work(n):", "    await asyncio.sleep(0.01)", "    return n * n", "",
    "async def main():", "    results = await asyncio.gather(work(2), work(3))", "    print('results', results)", "", "asyncio.run(main())",
  ].join("\n"));
  await gutterLine(page, 9).click();
  await page.getByTestId("debug").click();
  await pausedAt(page, 9);
  await expect(variable(page, "results")).toContainText("[4, 9]");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(consoleText(page)).toContainText("results [4, 9]");
  await status(page, "idle");
});

test("live diagnostics, completion and formatting", async ({ page }) => {
  await boot(page);
  await toolsReady(page);
  await setCode(page, "import math\nprint(undefined_thing)\n");
  await expect(page.locator(".cm-lintRange-error")).toHaveCount(1);
  await page.getByRole("tab", { name: /Problems/ }).click();
  await expect(page.locator(".problem")).toHaveCount(2);
  await expect(page.locator(".problem.error")).toContainText("undefined name 'undefined_thing'");
  await expect(page.locator(".problem.warning")).toContainText("'math' imported but unused");

  await setCode(page, "import math\nmath.sq");
  await page.keyboard.press("Control+Space");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("sqrt");
  await page.keyboard.press("Escape");

  await setCode(page, "x=[1,2,\n 3]\nprint( x )");
  await page.getByRole("button", { name: "Format with Black" }).click();
  await expect(page.locator(".cm-content")).toContainText("x = [1, 2, 3]");
  await expect(page.locator(".cm-content")).toContainText("print(x)");
});

test("file management and files written by the program", async ({ page }) => {
  await boot(page);
  await page.getByRole("button", { name: "New file" }).click();
  await page.getByRole("dialog", { name: "New file" }).locator("input").fill("data/writer.py");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".tab.on")).toContainText("writer.py");
  await setCode(page, "with open('out.txt', 'w') as f:\n    f.write('written by python')\nprint(open('out.txt').read())");
  await page.getByTestId("run").click();
  await expect(consoleText(page)).toContainText("written by python");
  await status(page, "idle");
  await expect(page.locator('.tree-row[data-path="data/out.txt"]')).toBeVisible();
  await page.locator('.tree-row[data-path="data/out.txt"]').click();
  await expect(page.locator(".cm-content")).toContainText("written by python");

  await page.locator('.tree-row[data-path="data/out.txt"]').getByRole("button").click();
  await page.getByRole("button", { name: "Rename…" }).click();
  await page.getByRole("dialog", { name: "Rename file" }).locator("input").fill("data/result.txt");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.locator('.tree-row[data-path="data/result.txt"]')).toBeVisible();

  await page.locator('.tree-row[data-path="data/result.txt"]').getByRole("button").click();
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.locator('.tree-row[data-path="data/result.txt"]')).toHaveCount(0);

  // Search across files finds the sample module.
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByLabel("Search in all files").fill("NotImplementedError");
  await page.locator(".search-hit").first().click();
  await expect(page.locator(".tab.on")).toContainText("shapes.py");
});

test("code and breakpoints persist across reloads, and the app works offline", async ({ page, context }) => {
  await boot(page);
  await setCode(page, "print('persisted ' + 'code')\nvalue = 1\n");
  await gutterLine(page, 2).click();
  await toolsReady(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator(".about")).toContainText("Ready to use without internet", { timeout: 90_000 });
  await page.waitForTimeout(600); // debounced save

  await context.setOffline(true);
  await page.reload();
  await status(page, "idle");
  await expect(page.locator(".cm-content")).toContainText("persisted");
  await expect(page.locator(".cm-bp-gutter .cm-bp-normal")).toHaveCount(1);
  await page.getByTestId("run").click();
  await expect(consoleText(page)).toContainText("persisted code");
});

test("matplotlib figures appear in the Plots tab", async ({ page }) => {
  test.slow();
  await boot(page);
  await page.locator('.tree-row[data-path="plot_demo.py"]').click();
  await page.getByTestId("run").click();
  await expect(page.locator(".plots img")).toHaveCount(1, { timeout: 110_000 });
  await status(page, "idle");
});

test("touch: tapping the gutter toggles a breakpoint exactly once", async ({ page }) => {
  await boot(page);
  // The breakpoint gutter only renders elements for lines that have markers,
  // so aim by coordinates: the gutter's column, level with line 4.
  const gutter = await page.locator(".cm-bp-gutter").boundingBox();
  const line = await gutterLine(page, 4).boundingBox();
  const x = gutter!.x + gutter!.width / 2;
  const y = line!.y + line!.height / 2;
  await page.touchscreen.tap(x, y);
  await expect(page.locator(".cm-bp-gutter .cm-bp-normal")).toHaveCount(1);
  await page.touchscreen.tap(x, y);
  await expect(page.locator(".cm-bp-gutter .cm-bp-normal")).toHaveCount(0);
  // Line numbers are a tap target too.
  await gutterLine(page, 6).tap();
  await expect(page.locator(".cm-bp-gutter .cm-bp-normal")).toHaveCount(1);
});

test("coding key row inserts text without stealing editor focus", async ({ page }) => {
  await boot(page, "?keyrow");
  await setCode(page, "items = ");
  await expect(page.locator(".key-row")).toBeVisible();
  await page.getByRole("button", { name: "[", exact: true }).tap();
  await page.keyboard.insertText("1");
  await expect(page.locator(".cm-content")).toContainText("items = [1]");
  await page.getByRole("button", { name: "Undo" }).tap();
  await page.getByRole("button", { name: "Undo" }).tap();
  await expect(page.locator(".cm-content")).not.toContainText("[1]");
});

test("go to definition, run to line, and stepping into library code", async ({ page }) => {
  await boot(page);
  await toolsReady(page);
  // F12 on `Circle` in the sample jumps to its class in shapes.py.
  await page.locator(".cm-line", { hasText: "from shapes import" }).click();
  await page.keyboard.press("End");
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await expect(page.locator(".tab.on")).toContainText("shapes.py");
  await expect(page.locator(".cm-activeLine")).toContainText("class Circle");

  await page.locator('.tree-row[data-path="main.py"]').click();
  await setCode(page, ["import json", "data = {'a': 1}", "text = json.dumps(data)", "size = len(text)", "print(size)"].join("\n"));
  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator(".setting-row", { hasText: "Just my code" }).locator("input").uncheck();
  await page.locator(".popover-backdrop").click({ position: { x: 5, y: 400 } });

  await gutterLine(page, 2).click();
  await page.getByTestId("debug").click();
  await pausedAt(page, 2);
  await gutterLine(page, 3).click({ button: "right" });
  await page.getByRole("button", { name: "Run to this line" }).click();
  await pausedAt(page, 3);
  await page.getByRole("button", { name: "Step into" }).click();
  await status(page, "paused");
  await expect(page.locator(".tab.on")).toContainText("__init__.py");
  await expect(page.locator(".tab.on")).toContainText("read-only");
  await expect(page.locator(".cm-debug-line")).toBeVisible();
  await expect(page.locator(".frame").first()).toContainText("dumps");
  await page.getByRole("button", { name: "Step out" }).click();
  await pausedAt(page, 4);
  await expect(page.locator(".tab.on")).toContainText("main.py");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(consoleText(page)).toContainText("Finished in");
});

test("value tooltips while paused, restart, and heavy output", async ({ page }) => {
  await boot(page);
  await setCode(page, ["config = {'retries': 3, 'name': 'pypad'}", "count = len(config)", "print('count', count)"].join("\n"));
  await gutterLine(page, 3).click();
  await page.getByTestId("debug").click();
  await pausedAt(page, 3);

  // Mouse / trackpad / Pencil hover shows the value.
  const hoverAt = await wordPoint(page, "count = len(config)", "config");
  await page.mouse.move(hoverAt.x - 3, hoverAt.y);
  await page.mouse.move(hoverAt.x, hoverAt.y);
  await expect(page.locator(".cm-value-tip")).toContainText("'retries': 3");
  await expect(page.locator(".cm-value-tip")).toContainText("dict");
  await page.mouse.move(600, 600);

  // Touch has no hover: tapping the name shows the same tooltip.
  await expect(page.locator(".cm-value-tip")).toHaveCount(0);
  const tapAt = await wordPoint(page, "config = {", "config");
  await page.touchscreen.tap(tapAt.x, tapAt.y);
  await expect(page.locator(".cm-value-tip")).toContainText("'name': 'pypad'");

  await page.getByRole("button", { name: "Restart" }).click();
  await pausedAt(page, 3);
  await expect(consoleText(page)).toContainText("Debugging main.py");
  await page.getByRole("button", { name: "Stop" }).click();
  await status(page, "idle");

  // 60k lines of output must not freeze the UI, and the scrollback stays bounded.
  await setCode(page, "for i in range(60000):\n    print('line', i)\nprint('END')");
  await page.getByTestId("run").click();
  await expect(consoleText(page)).toContainText("END", { timeout: 30_000 });
  await expect(consoleText(page)).toContainText("line 59999");
  expect(await page.locator(".console-out .cl").count()).toBeLessThanOrEqual(6000);
  await status(page, "idle");
});

test("importing files and a zip archive", async ({ page }) => {
  await boot(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import files" }).click();
  await (await chooser).setFiles([
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello from a file") },
    { name: "tool.py", mimeType: "text/x-python", buffer: Buffer.from("VALUE = 41\n") },
  ]);
  await expect(page.locator('.tree-row[data-path="notes.txt"]')).toBeVisible();
  await expect(page.locator('.tree-row[data-path="tool.py"]')).toBeVisible();
  await setCode(page, "import tool\nprint(tool.VALUE + 1, open('notes.txt').read())");
  await page.getByTestId("run").click();
  await expect(consoleText(page)).toContainText("42 hello from a file");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export project" }).click();
  expect((await download).suggestedFilename()).toBe("pypad-project.zip");
});
