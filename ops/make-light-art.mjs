// Make the light-theme versions of the household site's illustrations.
//
// The dark pictures are the sources: the street backdrop (moving and still) and the product
// picture on the demo's shop page. Each light picture is the same drawing with every colour
// swapped through one table, so the two themes never drift apart. Run it again after editing
// a dark picture:
//
//   node ops/make-light-art.mjs            write the light files
//   node ops/make-light-art.mjs --check    fail if a light file is out of date (for CI)
//
// A colour that is not in the table stops the run, so a new colour cannot slip into the light
// pictures unreviewed.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "sites", "household");
const PICTURES = [
  ["solar-district.svg", "solar-district-light.svg"],
  ["solar-district-still.svg", "solar-district-still-light.svg"],
  ["product-home.svg", "product-home-light.svg"],
];

// Dark colour -> light colour. Grouped by what the colour draws.
const LIGHT = {
  // Sky, and the glow around the sun
  "#051622": "#f4f9fc", "#06273c": "#e8f3f8", "#131735": "#ece9f8", "#351435": "#f7e6ef",
  "#ff8953": "#ffb070", "#de5873": "#f59aa8", "#b44789": "#e0a0c8",
  // The dotted sun and the cable to the battery
  "#ffb36b": "#e07f24",
  // Point-cloud landscape
  "#9478ea": "#7a5fd6", "#009ccb": "#0086b0", "#21e2f5": "#0a9fb5", "#7689ff": "#5a6fe0", "#e683ed": "#c050c8",
  // Walls: fill, dot pattern, outline, dashed inner edge, dashed base
  "#092237": "#ffffff", "#5bcbe0": "#2a8ea6", "#46abc9": "#1f7f9c", "#98e4f4": "#4fa9c2", "#22c8e5": "#1594ad",
  // Roof faces and their outlines
  "#0c3052": "#dcebf5", "#68d6ff": "#1f86b5", "#102d4c": "#cfdff0", "#878ad9": "#6a6fd0",
  // Solar panel: glass, frame, grid, shimmer
  "#135488": "#1f6aa5", "#0c3d64": "#17568c", "#146175": "#1c7f95", "#81e6ff": "#0f6f96", "#65cffa": "#a5dcf5", "#5be2ff": "#5be2ff",
  // Lit windows, their bars, the door and its handle
  "#fff0ac": "#ffe38a", "#ffad63": "#ff9f4a", "#bb684d": "#c9683f", "#394659": "#6b4a2c",
  "#152b40": "#3b5d73", "#b1b4be": "#6f7f8a", "#ffcf7d": "#ffcf7d",
  // Trees
  "#60cddc": "#2a8ea6", "#48e3f4": "#12a3b8",
  // Street: verge, road, lane dashes, travelling pulse
  "#082236": "#e3eef4", "#369cbb": "#2b8fae", "#091b32": "#d3e2ea", "#35b1cc": "#2b8fae", "#3683a4": "#6fa9c0", "#81edfa": "#0a9fb5",
  // Drifting markers
  "#5badde": "#3f8fc0", "#bf7ee8": "#9a55c8", "#4ce5ff": "#0a9fb5",
  // Product picture: the plot under the house
  "#061a2b": "#e3eef4",
  // Product picture, flat print style: labels, ground line and dimension marks change; the
  // house, roof, battery and panel colours read on both themes and stay as they are.
  "#b9b2a3": "#5e584d", "#e8e2d4": "#15171d", "#ff7040": "#d9480f",
  "#f6efe2": "#f6efe2", "#13254d": "#13254d", "#ead9c0": "#ead9c0", "#4a5f9c": "#4a5f9c",
  "#4c7cf0": "#4c7cf0", "#2f4682": "#2f4682", "#f2a531": "#f2a531", "#7fa0ff": "#7fa0ff",
};

const check = process.argv.includes("--check");
let stale = 0;
for (const [from, to] of PICTURES) {
  const dark = await readFile(path.join(SITE, from), "utf8");
  const unknown = new Set();
  const light = dark.replace(/#[0-9a-fA-F]{6}\b/g, (colour) => {
    const swapped = LIGHT[colour.toLowerCase()];
    if (!swapped) unknown.add(colour);
    return swapped || colour;
  });
  if (unknown.size) {
    console.error(`${from}: no light colour for ${[...unknown].join(", ")}. Add them to LIGHT in ops/make-light-art.mjs.`);
    process.exit(1);
  }
  const target = path.join(SITE, to);
  if (check) {
    const current = await readFile(target, "utf8").catch(() => "");
    // Compare with LF line endings, so a Windows checkout (CRLF) is not reported as stale.
    if (current.replace(/\r\n/g, "\n") !== light.replace(/\r\n/g, "\n")) {
      console.error(`${to} is out of date. Run: node ops/make-light-art.mjs`);
      stale++;
    }
  } else {
    await writeFile(target, light);
    console.log(`Wrote sites/household/${to}`);
  }
}
if (check) {
  if (stale) process.exit(1);
  console.log("OK: the light pictures match the dark ones.");
}
