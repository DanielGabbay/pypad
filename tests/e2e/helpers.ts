import { expect, type Page } from "@playwright/test";

export const status = (page: Page, value: string, timeout = 90_000) =>
  expect(page.getByTestId("status")).toHaveAttribute("data-status", value, { timeout });

export async function boot(page: Page, query = "") {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("./" + query);
  await status(page, "idle");
  return errors;
}

export async function toolsReady(page: Page) {
  await expect(page.getByTestId("status")).not.toContainText("loading tools", { timeout: 90_000 });
}

/** Replace the active file's contents. */
export async function setCode(page: Page, code: string) {
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await page.keyboard.insertText(code);
}

export const gutterLine = (page: Page, line: number) =>
  page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${line}$`) });

export const consoleText = (page: Page) => page.getByTestId("console");

export async function typeInput(page: Page, text: string) {
  await page.getByTestId("console-input").fill(text);
  await page.getByTestId("console-input").press("Enter");
}

export const variable = (page: Page, name: string) => page.locator(`.var-row[data-var="${name}"]`).first();

export async function pausedAt(page: Page, line: number) {
  await status(page, "paused");
  await expect(page.getByTestId("status")).toContainText(`:${line}`);
}
