// node prototype/office-preview/draw-stage-art.cjs
// Generates transparent pixel-art PNG layers for the dynamic office stage,
// faithfully reusing the art recipes from prototype/office-suite/art.js and
// prototype/office-stage/pixels.js for both Web and native React Native.
const { deflateSync, crc32 } = require("node:zlib");
const { writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

const word = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};

function chunk(tag, bytes) {
  const data = Buffer.concat([Buffer.from(tag), bytes]);
  return Buffer.concat([word(bytes.length), data, word(crc32(data))]);
}

function parseHex(color) {
  const hex = color.startsWith("#") ? color.slice(1) : color;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
  return [r, g, b, a];
}

function renderPng(w, h, paint) {
  const bytes = Buffer.alloc((4 * w + 1) * h);
  function rect(x, y, a, b, color) {
    const [sr, sg, sb, sa] = parseHex(color);
    if (sa === 0) return;
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(w, Math.floor(x + a));
    const y1 = Math.min(h, Math.floor(y + b));
    const srcA = sa / 255;
    for (let j = y0; j < y1; j++) {
      const rowOff = j * (4 * w + 1) + 1;
      for (let i = x0; i < x1; i++) {
        const off = rowOff + 4 * i;
        if (sa === 255) {
          bytes[off] = sr;
          bytes[off + 1] = sg;
          bytes[off + 2] = sb;
          bytes[off + 3] = 255;
        } else {
          const dr = bytes[off];
          const dg = bytes[off + 1];
          const db = bytes[off + 2];
          const dstA = bytes[off + 3] / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA > 0) {
            bytes[off] = Math.round((sr * srcA + dr * dstA * (1 - srcA)) / outA);
            bytes[off + 1] = Math.round((sg * srcA + dg * dstA * (1 - srcA)) / outA);
            bytes[off + 2] = Math.round((sb * srcA + db * dstA * (1 - srcA)) / outA);
            bytes[off + 3] = Math.round(outA * 255);
          }
        }
      }
    }
  }
  paint(rect);
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([word(w), word(h), Buffer.from([8, 6, 0, 0, 0])])),
    chunk("IDAT", deflateSync(bytes, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return "data:image/png;base64," + png.toString("base64");
}

let seed = 221;
const rand = (n) => Math.floor(((seed = (seed * 16807) % 2147483647) / 2147483647) * n);

const oak = "542f22";
const dark = "3f361c";
const goldSuite = "ffd27a";

function makeArtHelpers(rect) {
  function box(x, y, w, h, ink, fill) {
    rect(x, y, w, h, ink);
    rect(x + 1, y + 1, w - 2, h - 2, fill);
  }
  function leaf(x, y, n) {
    const shade = ["356335", "568d30", "78a633", "9bbd3f"][rand(4)];
    for (let i = 0; i < n; i++) {
      const w = Math.min(i + 2, n - i, Math.ceil(n * 0.4));
      rect(x - w, y + i, w * 2, 1, dark);
      if (i && i < n - 1) rect(x - w + 1, y + i, w * 2 - 2, 1, i < n * 0.65 ? shade : "40602b");
      if (i > 0 && i < n * 0.5) rect(x - w + 2, y + i, Math.max(1, w - 2), 1, "d3df60");
    }
  }
  function pot(x, y, w, h) {
    for (let i = 0; i < h; i++) {
      const d = Math.floor((i * 3) / h);
      rect(x + d, y + i, w - 2 * d, 1, oak);
      if (i < h - 1) {
        rect(x + d + 1, y + i, w - 2 * d - 2, 1, "b36542");
        rect(x + d + 2, y + i, w - 2 * d - 6, 1, i > 4 ? "e89b5f" : "af5937");
        if (i > 4) rect(x + d + 3, y + i, 2, 1, "ffc585");
      }
    }
    box(x - 1, y - 2, w + 2, 5, oak, "f9ba75");
    rect(x + 2, y - 1, w - 5, 1, "ffe4a6");
  }
  return { box, leaf, pot };
}

// 1. Sprout (26x28)
const sprout = renderPng(26, 28, (rect) => {
  const { leaf, pot } = makeArtHelpers(rect);
  rect(12, 7, 2, 12, dark);
  leaf(7, 6, 10);
  leaf(18, 1, 12);
  pot(6, 18, 14, 9);
});

// 2. Fern (61x90)
const fern = renderPng(61, 90, (rect) => {
  const { leaf, pot } = makeArtHelpers(rect);
  rect(7, 82, 49, 4, "6a381b55");
  for (let i = 0; i < 12; i++) {
    const x = 9 + rand(44);
    const y = 3 + rand(39);
    for (let j = y; j < 66; j++) rect(Math.round(x + ((29 - x) * (j - y)) / (66 - y)), j, 2, 1, dark);
  }
  pot(13, 60, 35, 24);
  for (let i = 0; i < 42; i++) leaf(10 + rand(41), Math.floor(i * 1.1) + 2, 12 + rand(10));
});

// 3. Library bookshelf (92x121)
const library = renderPng(92, 121, (rect) => {
  const { box, leaf, pot } = makeArtHelpers(rect);
  rect(5, 110, 82, 10, oak);
  box(4, 25, 84, 92, oak, "b2703e");
  box(8, 29, 76, 63, oak, "633627");
  for (let row = 0; row < 3; row++) {
    const y = 49 + row * 21;
    for (let x = 10; x < 79; ) {
      const w = 4 + rand(4);
      const h = 11 + rand(8);
      if (x + w > 83) break;
      const color = ["a24f37", "455c70", "dfae68", "607c61", "c77a46", "9d6045"][rand(6)];
      box(x, y - h, w, h, "412424", color);
      rect(x + 1, y - h + 2, w - 2, 1, goldSuite);
      rect(x + 1, y - 4, w - 2, 2, "f7d896");
      rect(x + 1, y - h + 1, 1, h - 2, "ffffff35");
      x += w;
    }
    box(7, y, 78, 5, oak, "cd8647");
    rect(8, y + 1, 76, 1, goldSuite);
  }
  for (const x of [8, 46]) {
    box(x, 97, 37, 17, oak, "c88141");
    rect(x + 1, 98, 35, 1, goldSuite);
    box(x + 14, 103, 9, 5, oak, goldSuite);
  }
  box(1, 23, 90, 7, oak, "c1763f");
  rect(2, 24, 88, 2, goldSuite);
  box(55, 5, 19, 18, oak, "f8cd88");
  rect(58, 8, 13, 12, "83b3be");
  rect(58, 15, 13, 5, "698337");
  rect(65, 10, 3, 3, "fff4ae");
  pot(15, 13, 19, 10);
  for (let i = 0; i < 17; i++) leaf(6 + rand(34), rand(9), 8 + rand(5));
  for (let i = 0; i < 8; i++) leaf(6 + rand(6), 10 + 4 * i, 9);
});

// 4. Carpet (240x106)
const carpet = renderPng(240, 106, (rect) => {
  const sand = "f4d191";
  const teal = "33594a";
  const pine = "254437";
  for (let x = 2; x < 239; x += 3) {
    rect(x, 0, 2, 106, "d4a96d");
    rect(x, 0, 1, 105, sand);
  }
  rect(1, 4, 238, 98, pine);
  rect(3, 6, 234, 94, "487961");
  function ring(d, color) {
    rect(d, d + 3, 240 - 2 * d, 1, color);
    rect(d, 102 - d, 240 - 2 * d, 1, color);
    rect(d, d + 3, 1, 100 - 2 * d, color);
    rect(239 - d, d + 3, 1, 100 - 2 * d, color);
  }
  function gem(x, y, r, color) {
    for (let j = -r; j <= r; j++) {
      const a = r - Math.abs(j);
      rect(x - a, y + j, 2 * a + 1, 1, color);
    }
  }
  ring(4, sand);
  ring(6, pine);
  ring(13, pine);
  ring(15, sand);
  rect(17, 20, 206, 66, teal);
  for (let i = 0; i < 6600; i++) rect(rand(236) + 2, rand(94) + 6, 1 + rand(3), 1, rand(2) ? "ffedb111" : "0a1d2519");
  for (let x = 10; x < 238; x += 10) {
    for (const y of [13, 92]) {
      gem(x, y, 3, sand);
      gem(x, y, 1, "b1663e");
    }
  }
  for (const x of [10, 229]) for (let y = 23; y < 90; y += 10) gem(x, y, 2, sand);
  for (let x = 26; x <= 215; x += 21) {
    for (const y of [29, 76]) {
      gem(x, y, 6, "629278");
      gem(x, y, 4, teal);
      gem(x, y, 1, sand);
    }
  }
});

// Stage-specific palette from prototype/office-stage/pixels.js
const ink = "#43251f";
const wood = "#ae6136";
const honey = "#e49549";
const gold = "#ffdc85";
const cream = "#fff2cb";

function makeStageHelpers(r) {
  function box(x, y, w, h, color, edge = ink, d = 1) {
    r(x, y, w, h, edge);
    r(x + d, y + d, w - d * 2, h - d * 2, color);
  }
  function cushion(x, y, w, h, base, light) {
    box(x, y, w, h, base, ink, 2);
    r(x + 2, y + 2, w - 4, 2, light);
    r(x + 3, y + 4, 2, h - 8, light);
    r(x + 2, y + h - 5, w - 4, 3, "#512b2b55");
  }
  return { box, cushion };
}

// 5. Lounge sofa + coffee table (160x100)
const lounge = renderPng(160, 100, (r) => {
  const { box, cushion } = makeStageHelpers(r);
  r(9, 63, 136, 6, "#73351a55");
  for (const x of [15, 130]) box(x, 51, 9, 15, wood);
  cushion(12, 10, 130, 46, "#a35433", honey);
  for (let j = 0; j < 3; j++) {
    const x = 17 + j * 42;
    cushion(x, 6, 42, 36, "#407463", "#80ac79");
    cushion(x, 38, 42, 17, "#608f72", "#a6bc80");
    r(x + 20, 23, 3, 3, "#2c5446");
    r(x + 20, 26, 3, 1, "#88ae77");
  }
  cushion(22, 22, 24, 22, "#e8a147", gold);
  cushion(110, 22, 24, 22, "#e8a147", gold);
  for (const x of [4, 134]) cushion(x, 30, 17, 30, wood, honey);
  for (const x of [48, 103]) box(x, 73, 6, 17, wood);
  cushion(41, 58, 75, 23, honey, gold);
  box(54, 58, 22, 13, "#56735b");
  r(56, 67, 19, 2, cream);
  box(91, 54, 10, 12, cream);
  box(92, 55, 8, 4, wood);
  box(101, 57, 3, 6, gold);
});

// 6. Folder on desk (42x31)
const folder = renderPng(42, 31, (r) => {
  const { box } = makeStageHelpers(r);
  box(3, 1, 18, 9, "#ffb523", ink, 2);
  box(3, 5, 36, 23, "#dd7e27", ink, 2);
  box(7, 4, 29, 20, cream);
  r(10, 7, 18, 1, "#bc9668");
  r(10, 10, 21, 1, "#bc9668");
  for (let i = 0; i < 17; i++) {
    const x = Math.floor(i / 4);
    r(x, 13 + i, 42 - 2 * x, 1, ink);
    if (i > 1 && i < 15) r(x + 2, 13 + i, 38 - 2 * x, 1, i === 2 ? "#ffff9b" : i > 12 ? "#ed9229" : "#ffc238");
  }
  box(9, 17, 14, 6, cream, "#b66824");
  r(11, 19, 9, 2, "#ab6933");
});

// 7. Boss desk shadow + seated legs (drawn behind desk, over chair) in 300x175 space
const bossLegs = renderPng(300, 175, (r) => {
  const { box } = makeStageHelpers(r);
  r(26, 111, 125, 14, "#25212155");
  box(44, 92, 32, 13, "#383146", ink, 2);
  box(60, 97, 14, 18, "#46415a", ink, 2);
  r(62, 98, 9, 5, "#46415a");
  r(64, 100, 6, 2, "#68617a");
  box(60, 111, 19, 9, "#643d30", ink, 2);
  r(63, 113, 10, 2, "#ae7549");
});

// 8. Boss desk body + top + keyboard + mug (drawn in front of boss) in 300x175 space
const bossDesk = renderPng(300, 175, (r) => {
  const { box } = makeStageHelpers(r);
  box(77, 49, 77, 80, wood, ink, 2);
  for (const x of [78, 142]) box(x, 122, 11, 11, wood);
  box(82, 95, 67, 30, honey);
  box(86, 99, 59, 22, "#c4783b", "#824024");
  box(107, 102, 17, 4, gold);
  r(84, 96, 62, 2, gold);
  r(88, 117, 55, 2, "#a55a34");
  for (const x of [90, 139]) box(x, 104, 3, 3, gold);
  for (let i = 0; i < 65; i++) {
    const x = Math.floor((64 - i) / 6);
    r(70 + x, 35 + i, 91 - 2 * x, 1, ink);
    if (i > 1 && i < 63) r(72 + x, 35 + i, 87 - 2 * x, 1, i < 4 || i === 57 ? gold : i > 57 ? wood : "#efaf61");
  }
  for (let i = 0; i < 30; i++) r(84 + ((i * 19) % 44), 41 + ((i * 13) % 50), 5 + (i % 14), 1, "#ce793638");
  box(78, 62, 14, 25, "#524244");
  for (let x = 80; x < 91; x += 3) for (let y = 64; y < 86; y += 4) r(x, y, 2, 3, "#b3a0a0");
  box(131, 40, 11, 14, cream);
  box(132, 41, 9, 5, wood);
  box(142, 44, 4, 7, cream);
});

// 9. Standing character 8-frame walk-cycle body strips (512x84 = 8 frames of 64x84)
// Matches prototype/office-stage/pixels.js person() body rendering exactly.
const coatPalettes = [
  ["#156759", "#39a788"], // 0: secretary emerald
  ["#ac7654", "#ffdec1"], // 1: tan
  ["#394566", "#7187a3"], // 2: navy
  ["#63862f", "#a1c849"], // 3: olive
  ["#98582e", "#f2bd58"], // 4: amber
];

function renderElainaBody() {
  return renderPng(64 * 8, 84, (r) => {
    const outline = "#291e2a";
    const hairMain = "#d9d8e4";
    const hairShade = "#9896ad";
    const hairHi = "#f4f4fa";
    const robeDark = "#1d1928";
    const robeMain = "#2f2b3d";
    const robeMid = "#443e59";
    const robeHi = "#5a5273";
    const shirtW = "#f7f5fc";
    const shirtS = "#cfd0e0";
    const tieDark = "#24223a";
    const tieMain = "#3b3c66";
    const broochRim = "#b87b1a";
    const broochGold = "#ffd24c";
    const broochHi = "#fff6b8";
    const steps = [0, 3, 6, 3, 0, -3, -6, -3];

    for (let frame = 0; frame < 8; frame++) {
      const ox = frame * 64;
      const step = steps[frame];
      const lift = Math.abs(step) === 6 ? 2 : 0;
      const rect = (x, y, w, h, color) => r(ox + x, y - lift, w, h, color);
      const box = (x, y, w, h, color, edge = outline, d = 1) => {
        rect(x, y, w, h, edge);
        rect(x + d, y + d, w - d * 2, h - d * 2, color);
      };

      // 1. Long silver-gray back hair flowing behind shoulders (seamless with sprite y=0..42)
      const hairSway = Math.round(step * 0.25);
      for (let y = 41; y <= 59; y++) {
        const t = (y - 41) / 18;
        const leftX = 12 + Math.round(t * 2) - Math.round(t * hairSway);
        const rightX = 23 - Math.round(t * 2) - Math.round(t * hairSway);
        const w = Math.max(4, rightX - leftX + 1);
        rect(leftX - 1, y, w + 2, 1, outline);
        if (y < 59) {
          rect(leftX, y, w, 1, hairShade);
          if (w > 3) rect(leftX + 1, y, w - 2, 1, hairMain);
          if (w > 5 && y < 56) rect(leftX + 2, y, 2, 1, hairHi);
        }
      }
      // Right-side silver hair lock peeking behind right shoulder (matches sprite x=42..47 at y=42)
      for (let y = 41; y <= 53; y++) {
        const t = (y - 41) / 12;
        const rx = 42 + Math.round(t * 1);
        const rw = Math.max(3, 6 - Math.round(t * 3));
        rect(rx - 1, y, rw + 2, 1, outline);
        if (y < 53) {
          rect(rx, y, rw, 1, hairShade);
          if (rw > 2) rect(rx + 1, y, rw - 2, 1, hairMain);
          if (rw > 3 && y < 50) rect(rx + 1, y, 1, 1, hairHi);
        }
      }

      // 2. Dark stockings & dark witch ankle boots (same gait as other bodies)
      for (const side of [-1, 1]) {
        const x = 27 + side * 5;
        const stride = side * step;
        const foot = 74 + lift - (stride < 0 ? 3 : 0);
        for (let y = 63; y <= foot + 1; y++) {
          const px = x + Math.round((stride * (y - 63)) / Math.max(1, foot - 62));
          rect(px + 1, y, 9, 1, outline);
          rect(px + 2, y, 7, 1, side > 0 ? "#282438" : "#36314a");
          rect(px + 3, y, 2, 1, "#504a6b");
        }
        // Dark witch short boot
        box(x + stride, foot, 12, 7, "#241f30", outline, 2);
        rect(x + stride + 5, foot + 2, 4, 1, "#4e4663");
        rect(x + stride + 3, foot + 2, 2, 1, broochGold);
      }

      // 3. Black witch robe / skirt & capelet (y=41..68)
      for (let y = 41; y <= 68; y++) {
        const hemSway = y > 54 ? Math.round(((y - 54) / 14) * step * 0.3) : 0;
        let leftEdge, rightEdge;
        if (y < 49) {
          const inset = Math.floor((49 - y) * 0.7);
          leftEdge = 18 + inset;
          rightEdge = 45 - inset;
        } else {
          const flare = Math.floor(((y - 49) * 5) / 19);
          leftEdge = 18 - flare + hemSway;
          rightEdge = 45 + flare + hemSway;
        }
        const width = rightEdge - leftEdge;
        rect(leftEdge, y, width, 1, outline);
        if (y < 67) {
          rect(leftEdge + 2, y, width - 4, 1, robeMain);
          // Deep left shadow & subtle right light fold
          rect(leftEdge + 2, y, Math.max(3, Math.floor(width * 0.25)), 1, robeDark);
          rect(rightEdge - Math.max(4, Math.floor(width * 0.35)), y, Math.max(2, Math.floor(width * 0.25)), 1, robeMid);
          // Skirt pleats below waist
          if (y >= 54 && y < 66) {
            rect(leftEdge + Math.floor(width * 0.38), y, 1, 1, robeDark);
            rect(leftEdge + Math.floor(width * 0.62), y, 2, 1, robeHi);
          }
          // Subtle robe hem trim
          if (y === 65) {
            rect(leftEdge + 2, y, width - 4, 1, robeHi);
          }
        }
      }

      // Curved witch capelet lower hem accent (y=50..53)
      rect(20, 51, 6, 1, robeDark);
      rect(26, 52, 12, 1, robeDark);
      rect(38, 51, 6, 1, robeDark);
      rect(27, 51, 10, 1, robeMid);

      // 4. White collared shirt + dark ribbon + gold star witch brooch
      for (let y = 42; y < 50; y++) {
        const halfW = Math.max(1, Math.ceil((50 - y) / 2));
        rect(36 - halfW, y, halfW * 2, 1, shirtW);
        if (halfW > 1) rect(36 - halfW, y, 1, 1, shirtS);
      }
      // Dark ribbon/cravat bow at collar
      rect(34, 44, 5, 2, tieDark);
      rect(35, 44, 3, 2, tieMain);
      rect(34, 46, 2, 4, tieDark);
      rect(37, 46, 2, 4, tieMain);

      // 5. Near arm: black witch robe sleeve + crisp white cuff + fair hand
      box(19 - step, 56, 8, 7, "#ffe2c8", outline);
      rect(21 - step, 57, 3, 1, "#fff3e6");
      for (let y = 45; y <= 57; y++) {
        const x = 18 - Math.round((step * (y - 45)) / 12);
        const d = y < 48 ? 48 - y : 0;
        rect(x + d, y, 12 - d * 2, 1, outline);
        if (y < 57) {
          rect(x + d + 1, y, 10 - d * 2, 1, robeDark);
          if (y < 55) rect(x + d + 3, y, 7 - d * 2, 1, robeMain);
          if (y < 53) rect(x + d + 5, y, 3 - Math.min(2, d), 1, robeMid);
          // Crisp white shirt cuff at wrist
          if (y >= 55) rect(x + d + 2, y, 8 - d * 2, 1, shirtW);
        }
      }
      rect(22, 47, 3, 2, robeHi);

      // 6. Gold Star Witch Brooch on chest (drawn clear of sleeve, prominent & unmistakable)
      rect(30, 47, 3, 3, broochRim);
      rect(31, 46, 1, 5, broochGold);
      rect(29, 48, 5, 1, broochGold);
      rect(31, 48, 1, 1, broochHi);
    }
  });
}

const personBodies = coatPalettes.map(([darkCoat, lightCoat], index) =>
  index === 0
    ? renderElainaBody()
    : renderPng(64 * 8, 84, (r) => {
    const outline = "#291e2a";
    const steps = [0, 3, 6, 3, 0, -3, -6, -3];
    for (let frame = 0; frame < 8; frame++) {
      const ox = frame * 64;
      const step = steps[frame];
      const lift = Math.abs(step) === 6 ? 2 : 0;
      const rect = (x, y, w, h, color) => r(ox + x, y - lift, w, h, color);
      const box = (x, y, w, h, color, edge = outline, d = 1) => {
        rect(x, y, w, h, edge);
        rect(x + d, y + d, w - d * 2, h - d * 2, color);
      };
      for (const side of [-1, 1]) {
        const x = 27 + side * 5;
        const stride = side * step;
        const foot = 74 + lift - (stride < 0 ? 3 : 0);
        for (let y = 60; y <= foot + 1; y++) {
          const px = x + Math.round((stride * (y - 60)) / (foot - 59));
          rect(px, y, 11, 1, outline);
          rect(px + 2, y, 7, 1, side > 0 ? "#373046" : "#49435b");
          rect(px + 3, y, 2, 1, "#635c71");
        }
        box(x + stride, foot, 13, 7, "#724436", outline, 2);
        rect(x + stride + 6, foot + 2, 4, 1, "#d99461");
      }
      for (let y = 41; y < 66; y++) {
        const inset = y < 49 ? Math.floor((49 - y) * 0.8) : y > 62 ? y - 62 : 0;
        rect(18 + inset, y, 28 - inset * 2, 1, outline);
        if (y < 64) {
          rect(20 + inset, y, 24 - inset * 2, 1, darkCoat);
          rect(24 + inset, y, 19 - inset * 2, 1, lightCoat);
        }
      }
      rect(36, 49, 1, 14, darkCoat);
      for (let y = 43; y < 53; y++) {
        const width = Math.ceil((53 - y) / 2);
        rect(36 - width, y, width * 2, 1, cream);
      }
      for (const y of [53, 58]) rect(38, y, 2, 2, gold);
      box(19 - step, 56, 9, 8, "#ffcd96", outline);
      for (let y = 45; y <= 58; y++) {
        const x = 18 - Math.round((step * (y - 45)) / 13);
        const d = y < 48 ? 48 - y : 0;
        rect(x + d, y, 12 - d * 2, 1, outline);
        if (y < 58) {
          rect(x + d + 1, y, 10 - d * 2, 1, darkCoat);
          if (y < 55) rect(x + d + 3, y, 8 - d * 2, 1, lightCoat);
        }
      }
      rect(23, 48, 4, 2, "#ffffff66");
    }
  })
);

const out = [
  "// Generated by prototype/office-preview/draw-stage-art.cjs",
  `export const sprout = { uri: "${sprout}" };`,
  `export const fern = { uri: "${fern}" };`,
  `export const library = { uri: "${library}" };`,
  `export const carpet = { uri: "${carpet}" };`,
  `export const lounge = { uri: "${lounge}" };`,
  `export const folder = { uri: "${folder}" };`,
  `export const bossLegs = { uri: "${bossLegs}" };`,
  `export const bossDesk = { uri: "${bossDesk}" };`,
  `export const personBodies = [`,
  ...personBodies.map((uri) => `  { uri: "${uri}" },`),
  `] as const;`,
  "",
].join("\n");

writeFileSync(resolve(__dirname, "../../client/office-stage-art.ts"), out);
console.log("Generated client/office-stage-art.ts (" + out.length + " bytes)");
