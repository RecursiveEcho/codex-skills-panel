import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, "plugins/skills-panel/dist");
await fs.mkdir(dist, { recursive: true });
for (const file of ["translate.py","explain.py","skill_archive.py"]) await fs.copyFile(path.join(root,"src",file),path.join(dist,file));
await build({ absWorkingDir: root, entryPoints: ["src/server.mjs"], outfile: path.join(dist, "server.cjs"),
  platform: "node", target: "node22", format: "cjs", bundle: true, minify: true, legalComments: "eof" });
const client = await build({ absWorkingDir: root, entryPoints: ["src/panel.mjs"], platform: "browser",
  target: "chrome125", format: "iife", bundle: true, minify: true, write: false, legalComments: "eof" });
const template = await fs.readFile(path.join(root, "src/panel.html"), "utf8");
const script = client.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
await fs.writeFile(path.join(dist, "panel.html"), template.replace("<!-- PANEL_SCRIPT -->", () => "<script>" + script + "</script>"));
