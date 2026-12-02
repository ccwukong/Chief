/**
 * What the window may do with a URL. The window never leaves the server's origin; other http(s)
 * links go to the default browser, and every other scheme opens nothing.
 */
export type Decision =
  | { action: "allow" }
  | { action: "external"; url: string }
  | { action: "refuse"; reason: string };
const parse = (url: string): URL | null => { try { return new URL(url); } catch { return null; } };
export function decideNavigation(url: string, appOrigin: string): Exclude<Decision, { action: "external" }> {
  const u = parse(url);
  if (!u) return { action: "refuse", reason: "not a URL" };
  if (u.origin === appOrigin) return { action: "allow" };
  return { action: "refuse", reason: `the window stays on ${appOrigin}; ${u.protocol}//${u.host} is outside it` };
}
export function decideWindowOpen(url: string, appOrigin: string): Decision {
  const u = parse(url);
  if (!u) return { action: "refuse", reason: "not a URL" };
  if (u.origin === appOrigin) return { action: "allow" };
  if (u.protocol === "http:" || u.protocol === "https:") return { action: "external", url: u.toString() };
  return { action: "refuse", reason: `${u.protocol} links are not opened` };
}
/** Decodes a `data:` URL; the designer's Download hands over a workflow this way. */
export function readDataUrl(url: string): Buffer | null {
  const m = /^data:([^,]*?),(.*)$/s.exec(url);
  if (!m) return null;
  return /;base64$/i.test(m[1]) ? Buffer.from(m[2], "base64") : Buffer.from(decodeURIComponent(m[2]), "utf8");
}
