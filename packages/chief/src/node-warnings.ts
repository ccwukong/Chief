/**
 * Drops only Node's `node:sqlite` ExperimentalWarning (sqlite is a deliberate choice, dev plan §4); other warnings print.
 * Must be the first import of an entry point: the warning fires while the store loads.
 */
process.removeAllListeners("warning");
process.on("warning", (warning: Error & { name: string }) => {
  if (warning.name === "ExperimentalWarning" && /SQLite is an experimental feature/.test(warning.message)) return;
  process.stderr.write(`${warning.name}: ${warning.message}\n`);
});
