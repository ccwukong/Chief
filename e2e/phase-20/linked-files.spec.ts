import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, fake, test } from "../helpers";

/** Phase 20.7: files linked in Chief bot. */

test("E20.7-1 a linked file is named to the bot, readable by it alone, kept for the conversation, and refused where it is protected", async ({ chief }) => {
  const notes = realpathSync(chief.file("notes/plan.md", "# Plan\n"));
  const srv = await chief.serve();
  try {
    const ask = (question: string, files?: unknown) => srv.api("POST", "/api/assistant", { question, ...(files !== undefined ? { files } : {}) });
    const first = await ask(`what does it say? ${fake({ text: "It is a plan." }, { text: "Still a plan." })}`, [chief.dir + "/notes/../notes/plan.md"]);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const call = chief.calls().at(-1)!;
    expect(call.prompt).toContain("## Files the person linked");
    expect(call.prompt).toContain(`- ${notes} (7 bytes)`);
    const allowed = call.argv.slice(call.argv.indexOf("--allowedTools") + 1);
    expect(allowed, "that file and no other outside the folder").toContain(`Read(/${notes})`);
    expect(allowed.filter((a: string) => a.includes(chief.dir + "/"))).toEqual([`Read(/${notes})`]);
    const user = first.body.conversation.find((t: any) => t.role === "user");
    expect(user.text, "the question as typed").toBe(`what does it say? ${fake({ text: "It is a plan." }, { text: "Still a plan." })}`);
    expect(user.meta.files).toEqual([{ path: notes, size: 7, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);

    // Asked again with the file unchanged: the session goes on, and the file is still linked.
    const second = await ask("and the heading?");
    expect(second.body).toMatchObject({ answer: "Still a plan.", resumed: true });
    expect(chief.calls().at(-1)!.argv).toContain(`Read(/${notes})`);

    // Changed: a fresh session, told about the file again.
    writeFileSync(notes, "# Plan, changed\n");
    const third = await ask(`now? ${fake({ text: "Changed." })}`);
    expect(third.body).toMatchObject({ answer: "Changed.", resumed: false });
    expect(chief.calls().at(-1)!.prompt).toContain(`- ${notes} (16 bytes)`);

    // Refused: a protected place outside Chief's directory, a folder, a missing file; and linking when the bot has no tools.
    for (const [path, said] of [[join(homedir(), ".ssh", "not-real"), "never given files in this place"], [chief.dir, "not a file"], [join(chief.dir, "nope.md"), "no such file"]]) {
      const r = await ask("read this", [path]);
      expect(r.status).toBe(400);
      expect(r.body.error).toContain(said);
    }
    expect((await ask("read this", "plan.md")).body.error).toContain("must be a list of paths");
    mkdirSync(join(chief.dir, "many"), { recursive: true });
    const eleven = Array.from({ length: 11 }, (_, i) => chief.file(`many/${i}.md`, "x"));
    expect((await ask("read these", eleven)).body.error).toContain("at most 10");
    await srv.api("PUT", "/api/settings", { "assistant-tools": "none" });
    expect((await ask("read this", [notes])).body.error).toContain("has no tools");
  } finally {
    await srv.stop();
  }
});

test("E20.7-2 Link a file in the bot panel: the path is linked to the question and shown on it", async ({ chief, page }) => {
  const notes = realpathSync(chief.file("plan.md", "# Plan\n"));
  const srv = await chief.serve();
  const tid = (id: string) => page.getByTestId(id);
  try {
    await page.goto(`${srv.url}/#/runs`);
    await tid("nav-assistant").click();
    await tid("assistant-link").click();
    await tid("assistant-link-path").fill(notes);
    await tid("assistant-link-path").press("Enter");
    await expect(tid("assistant-link-chip")).toHaveText(new RegExp(notes.replace(/[/.]/g, "\\$&")));
    await tid("assistant-question").fill(`summarise it ${fake({ text: "A plan." })}`);
    await tid("assistant-send").click();
    await expect(tid("assistant-turn-assistant")).toContainText("A plan.");
    await expect(tid("assistant-turn-files")).toHaveText(`linked: ${notes}`);
    await expect(tid("assistant-link-chip"), "sent with the question").toHaveCount(0);
    expect(chief.calls().at(-1)!.prompt).toContain(notes);

    // A refused path keeps the question and the link, and says why.
    await tid("assistant-link").click();
    await tid("assistant-link-path").fill(join(homedir(), ".ssh", "not-real"));
    await tid("assistant-link-path").press("Enter");
    await tid("assistant-question").fill("and this?");
    await tid("assistant-send").click();
    await expect(page.getByText("never given files in this place")).toBeVisible();
    await expect(tid("assistant-question")).toHaveValue("and this?");
    await expect(tid("assistant-link-chip")).toHaveCount(1);
  } finally {
    await srv.stop();
  }
});
