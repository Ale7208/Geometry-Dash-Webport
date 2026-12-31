const { test, expect } = require("@playwright/test");

test("the webport serves its main page", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });

  await expect(page).toHaveTitle("Geometry Dash Webport");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator('meta[name="viewport"]')).toHaveCount(1);
  await expect(page.locator("body")).toBeVisible();
});
