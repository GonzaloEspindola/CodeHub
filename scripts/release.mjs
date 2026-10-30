// Prepara una versión nueva: `npm run release -- 1.0.1` (agregá `--push` para subirla ya).
//
// 1. Cambia la versión en package.json, package-lock.json, tauri.conf.json, Cargo.toml y Cargo.lock.
// 2. En CHANGELOG.md, lo que está en «Sin publicar» pasa a ser la sección de esta versión.
// 3. Hace el commit y la etiqueta vX.Y.Z. Al subir la etiqueta, GitHub Actions publica la versión y la app instalada
//    la ofrece como actualización.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const args = process.argv.slice(2);
const version = args.find((a) => !a.startsWith("--"));
const push = args.includes("--push");

const fail = (message) => {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
};
const run = (cmd) => execSync(cmd, { cwd: root, stdio: "inherit" });
const read = (path) => readFileSync(new URL(path, root), "utf8");
const write = (path, text) => writeFileSync(new URL(path, root), text);

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) fail("Indicá la versión: npm run release -- 1.0.1");

const current = JSON.parse(read("package.json")).version;
// Mayor = el primer número que difiere (mayor, menor, parche) es más grande.
const [a, b] = [version, current].map((v) => v.split(".").map(Number));
const i = a.findIndex((n, k) => n !== b[k]);
if (i < 0 || a[i] < b[i]) fail(`La versión nueva (${version}) tiene que ser mayor que la actual (${current}).`);

if (execSync("git status --porcelain", { cwd: root }).toString().trim()) {
  fail("Hay cambios sin commitear. Commitealos (o descartalos) antes de sacar una versión.");
}

// Notas: «Sin publicar» → esta versión. Sin notas no se publica.
const changelog = read("CHANGELOG.md");
const pending = /^## \[Sin publicar\]\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(changelog);
if (!pending || !pending[1].trim()) fail("Anotá los cambios en la sección «## [Sin publicar]» de CHANGELOG.md.");
const today = new Date().toISOString().slice(0, 10);
write("CHANGELOG.md", changelog.replace(pending[0], `## [Sin publicar]\n\n## [${version}] - ${today}\n\n${pending[1].trim()}\n\n`));

// Versión en todos los archivos.
const json = (path, edit) => {
  const data = JSON.parse(read(path));
  edit(data);
  write(path, JSON.stringify(data, null, 2) + "\n");
};
json("package.json", (p) => (p.version = version));
json("package-lock.json", (p) => {
  p.version = version;
  if (p.packages?.[""]) p.packages[""].version = version;
});
json("src-tauri/tauri.conf.json", (c) => (c.version = version));
write("src-tauri/Cargo.toml", read("src-tauri/Cargo.toml").replace(/^version = ".*"$/m, `version = "${version}"`));
write(
  "src-tauri/Cargo.lock",
  read("src-tauri/Cargo.lock").replace(/(name = "codehub"\r?\nversion = ")[^"]*"/, `$1${version}"`),
);

run(`git add CHANGELOG.md package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock`);
run(`git commit -m "Versión ${version}"`);
run(`git tag v${version}`);

if (push) {
  run("git push");
  run(`git push origin v${version}`);
  console.log(`\n✓ v${version} subida: GitHub Actions la está publicando.\n`);
} else {
  console.log(`\n✓ v${version} lista. Para publicarla:\n\n  git push && git push origin v${version}\n`);
}
