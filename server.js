/**
 * Roblox Pixel Painting Backend
 * --------------------------------
 * POST /pixelate
 * body: { "assetId": "123456789", "size": 64 }
 *
 * Flow:
 *  1. Resolve a renderable image for the given Roblox asset ID via Roblox's
 *     public thumbnails API (works for decals, images, and most catalog assets).
 *  2. Download the resulting PNG.
 *  3. Resize it to a gridSize x gridSize grid and strip alpha.
 *  4. Return { width, height, pixels } where pixels is a flat, row-major
 *     array of [r, g, b] values.
 *
 * Run:
 *   npm install
 *   API_KEY=your-secret PORT=3000 node server.js
 */

const express = require("express");
const axios = require("axios");
const sharp = require("sharp");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || "change-me"; // shared secret with your Roblox server script

const MIN_SIZE = 8;
const MAX_SIZE = 128; // keep an eye on part counts in Roblox before going bigger

// Very small in-memory cache so re-requesting the same asset ID doesn't
// re-hit Roblox + re-download + re-process every time. Swap for Redis/DB
// in production if you run multiple instances.
const cache = new Map();
const CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour

function cacheKey(assetId, gridSize) {
  return `${assetId}:${gridSize}`;
}

app.post("/pixelate", async (req, res) => {
  try {
    const auth = req.headers["x-api-key"];
    if (auth !== API_KEY) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { assetId, size } = req.body || {};
    const gridSize = Math.min(Math.max(parseInt(size, 10) || 64, MIN_SIZE), MAX_SIZE);

    if (!assetId || !/^\d+$/.test(String(assetId))) {
      return res.status(400).json({ error: "assetId must be a numeric Roblox asset/decal ID" });
    }

    const key = cacheKey(assetId, gridSize);
    const cached = cache.get(key);
    if (cached && Date.now() - cached.time < CACHE_TTL_MS) {
      return res.json(cached.payload);
    }

    // 1. Resolve a renderable thumbnail URL for the asset.
    const thumbRes = await axios.get("https://thumbnails.roblox.com/v1/assets", {
      params: {
        assetIds: assetId,
        size: "420x420",
        format: "Png",
        isCircular: false,
      },
      timeout: 10000,
    });

    const thumbData = thumbRes.data && thumbRes.data.data && thumbRes.data.data[0];
    if (!thumbData || thumbData.state !== "Completed" || !thumbData.imageUrl) {
      return res.status(404).json({
        error: "Could not resolve an image for this asset ID. It may be invalid, moderated, or not a visual asset.",
      });
    }

    // 2. Download the actual rendered image.
    const imgRes = await axios.get(thumbData.imageUrl, {
      responseType: "arraybuffer",
      timeout: 10000,
    });
    const imageBuffer = Buffer.from(imgRes.data);

    // 3. Resize down to the target grid and read raw RGB pixels.
    const { data, info } = await sharp(imageBuffer)
      .resize(gridSize, gridSize, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    // 4. Build a flat, row-major pixel array: [[r,g,b], [r,g,b], ...]
    const pixels = [];
    const channels = info.channels; // 3 after removeAlpha()
    for (let i = 0; i < data.length; i += channels) {
      pixels.push([data[i], data[i + 1], data[i + 2]]);
    }

    const payload = {
      width: info.width,
      height: info.height,
      pixels,
    };

    cache.set(key, { time: Date.now(), payload });

    res.json(payload);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Internal error", details: err.message });
  }
});

app.get("/health", (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Pixel painting backend running on port ${PORT}`);
});
