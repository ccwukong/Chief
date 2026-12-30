import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "../helpers";

test("E25.8-1 Chief bot is told to ask for names and look up the rest, on the canvas and off it", async ({ chief }) => {
  const srv = await chief.serve();
  try {
    await srv.api("POST", "/api/assistant", { question: "build me something" });
    await srv.api("POST", "/api/assistant", { question: "build me something here", workflow: { definition: { name: "draft", nodes: [] } } });
    const prompts = chief.calls().map((c) => c.prompt).filter((p) => p.includes("build me something"));
    expect(prompts).toHaveLength(2);
    for (const p of prompts) {
      expect(p).toContain("## Ask for names, look up the rest");
      expect(p).toContain("for an id, a link, an account handle");
      expect(p).toContain("input-fields");
      expect(p).toContain("```chief-run");
      const part = p.slice(p.indexOf("## Ask for names"), p.indexOf("## The workflow format"));
      expect(part, "no service is named").not.toMatch(/slack|jira|github|gmail|notion/i);
    }
  } finally { await srv.stop(); }
});

test("E25.9-1 A server added in Settings is added for every folder, in the command shown and the one that runs", async ({ chief, page }) => {
  const list = [{ id: "files", name: "Files", description: "Reads files.", transport: "stdio", command: "npx", args: ["-y", "files-server"], values: [] }];
  const files = createServer((req, res) => {
    res.writeHead(req.url === "/mcp-presets.json" ? 200 : 404, { "Content-Type": "text/plain" });
    res.end(JSON.stringify({ version: 1, presets: list }));
  });
  await new Promise<void>((ok) => files.listen(0, "127.0.0.1", ok));
  const srv = await chief.serve({ env: { CHIEF_TEMPLATES_RAW: `http://127.0.0.1:${(files.address() as AddressInfo).port}` } });
  try {
    await page.goto(`${srv.url}/#/settings/mcp`);
    await page.getByTestId("mcp-presets-show").click();
    await page.getByTestId("mcp-preset-open-files").click();
    await expect(page.getByTestId("mcp-preset-scope")).toContainText("every workflow can use it");
    await expect(page.getByTestId("mcp-preset-preview")).toContainText("--scope user");
    await page.getByTestId("mcp-preset-add").click();
    await expect(page.getByTestId("mcp-preset-result")).toHaveAttribute("data-ok", "true");
    expect(chief.mcpAdds().at(-1)!.argv.join(" ")).toContain("--scope user");
  } finally { await srv.stop(); files.close(); }
});
