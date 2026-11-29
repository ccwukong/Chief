import { expect, test } from "../helpers";

/**
 * The product is written "Chief" (15.134): wherever a person reads it as a name. The command a person types is still
 * `chief`, so the CLI's usage line is the control — the rename must not have reached it.
 */
test("E15.134-1 the app is written Chief, and the command is still chief", async ({ chief, page }) => {
  const srv = await chief.serve();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(srv.url + "/#/runs");
    await expect(page).toHaveTitle(/^Chief\b/);
    await expect(page.getByTestId("brand")).toHaveAttribute("title", "Chief");
    await expect(page.getByTestId("brand")).toContainText("Chief");
    await expect(page.getByTestId("nav-assistant")).toHaveAttribute("title", "Chief bot");
    await page.getByTestId("nav-assistant").click();
    await expect(page.getByRole("complementary", { name: "Chief bot" })).toBeVisible();
  } finally {
    await srv.stop();
  }
  const help = chief.run(["--help"]);
  expect(help.stdout + help.stderr).toContain("Usage: chief <command>");
});
