// Copia o mapa e a fonte para public/vendor, para o site não depender de CDN.
import { copyFileSync, mkdirSync } from "node:fs";
mkdirSync("public/vendor", { recursive: true });
const map = "node_modules/maplibre-gl/";
for (const f of ["maplibre-gl.mjs", "maplibre-gl-worker.mjs", "maplibre-gl.css"])
  copyFileSync(`${map}dist/${f}`, `public/vendor/${f}`);
copyFileSync(`${map}LICENSE.txt`, "public/vendor/maplibre-LICENSE.txt");
const font = "node_modules/@fontsource-variable/bricolage-grotesque/";
copyFileSync(`${font}files/bricolage-grotesque-latin-wght-normal.woff2`, "public/vendor/bricolage.woff2");
copyFileSync(`${font}LICENSE`, "public/vendor/bricolage-LICENSE.txt");
