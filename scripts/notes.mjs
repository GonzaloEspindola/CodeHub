// Imprime la sección de una versión de CHANGELOG.md (sin el título): `node scripts/notes.mjs 1.0.1`.
import { readFileSync } from "node:fs";

const version = process.argv[2];
const text = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = text.search(new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\]`, "m"));
if (start < 0) {
  console.log(`CodeHub ${version}`);
  process.exit(0);
}
const body = text.slice(start).split("\n").slice(1).join("\n");
const end = body.search(/^## /m);
console.log((end < 0 ? body : body.slice(0, end)).trim());
