/**
 * ChunkGen.js — PickaxeBuild Procedural Chunk, Collider & Structure Engine
 *
 * Features:
 * - Reads the world seed set by Minecraft.html (`window.WORLD_SEED`, `window.CURRENT_WORLD?.seed`,
 *   `window.GAME_CONFIG?.world?.seed`, or `localStorage.getItem("pickaxebuild_current_seed")`),
 *   automatically hashing string seeds (e.g. "survival123") into a 32-bit integer seed.
 * - Reads `localStorage.getItem("renderDistance")` (or `"pickaxebuild_render_distance"`)
 *   and procedurally loads/unloads chunks around `window.player_x`, `window.player_y`, `window.player_z`.
 * - Tracks chunk state as `"clean"` or `"dirty"` so only modified/newly-loaded chunks rebuild meshes & colliders.
 * - Uses `pressurised-stone` and `abyssal-slate` strata, standard ore names with `uranium-ore`
 *   (`pressurised-uranium-ore`), 4 tree species (`cherry`, `oak`, `birch`, `spruce`),
 *   and a deadly lava ocean (`deadly-lava`) below `Y = -64` instead of void.
 * - Reads `Structures/manifest.json` to load external `.js` structure builders and picks one randomly
 *   on a 0.05% (`0.0005`) chunk-group roll (with a fallback Huge Red Box + unique Structure ID).
 * - Exposes `window.WORLD_COLLIDERS`, `window.CHUNK_MANAGER`, `window.setBlockAt()`, and `window.removeBlockAt()`
 *   so blocks and their AABB colliders can be added or removed from any chunk at runtime.
 */

(function (global) {
  "use strict";

  // ===========================================================================
  // 1. WORLD & CHUNK CONSTANTS
  // ===========================================================================
  const CHUNK_SIZE = 16;              // 16 x 16 horizontal footprint
  const MIN_Y = -64;                  // Abyssal floor (below -64 is Deadly Lava)
  const TERRAIN_HEIGHT = 180;         // Y = -64 to +115 (180 blocks)
  const GUARANTEED_AIR = 120;         // Y = +116 to +235 (120 blocks guaranteed air)
  const TOTAL_HEIGHT = TERRAIN_HEIGHT + GUARANTEED_AIR; // 300 blocks tall
  const TERRAIN_MAX_Y = MIN_Y + TERRAIN_HEIGHT - 1;     // Y = 115
  const WORLD_MAX_Y = MIN_Y + TOTAL_HEIGHT - 1;         // Y = 235
  const SEA_LEVEL = 24;
  const STRUCTURE_CHANCE = 0.0005;    // 0.05% probability

  const BLOCK = {
    AIR: 0,
    ABYSSAL_SLATE: 1,
    PRESSURISED_STONE: 2,
    STONE: 3,

    // Upper Stone Ores (Uranium replaces Redstone)
    COAL_ORE: 4,
    COPPER_ORE: 5,
    IRON_ORE: 6,
    GOLD_ORE: 7,
    URANIUM_ORE: 8,
    LAPIS_ORE: 9,
    DIAMOND_ORE: 10,
    EMERALD_ORE: 11,

    // Pressurised-Stone Ores
    PRESSURISED_COAL_ORE: 12,
    PRESSURISED_COPPER_ORE: 13,
    PRESSURISED_IRON_ORE: 14,
    PRESSURISED_GOLD_ORE: 15,
    PRESSURISED_URANIUM_ORE: 16,
    PRESSURISED_LAPIS_ORE: 17,
    PRESSURISED_DIAMOND_ORE: 18,
    PRESSURISED_EMERALD_ORE: 19,

    // Terrain & Fluids
    SOIL: 20,
    TURF: 21,
    SAND: 22,
    SNOW: 23,
    WATER: 24,
    MONOLITH_BLOCK: 25,

    // 4 Wood Types (Cherry, Oak, Birch, Spruce)
    CHERRY_WOOD: 26,
    OAK_WOOD: 27,
    BIRCH_WOOD: 28,
    SPRUCE_WOOD: 29,

    // 4 Leaf Types (Cherry, Oak, Birch, Spruce)
    CHERRY_LEAVES: 30,
    OAK_LEAVES: 31,
    BIRCH_LEAVES: 32,
    SPRUCE_LEAVES: 33,

    // Bottom Deadly Lava (replaces Void)
    DEADLY_LAVA: 34
  };

  // Hyphenated PickaxeBuild registry names for every block ID
  const BLOCK_NAMES = {
    [BLOCK.AIR]: "air",
    [BLOCK.ABYSSAL_SLATE]: "abyssal-slate",
    [BLOCK.PRESSURISED_STONE]: "pressurised-stone",
    [BLOCK.STONE]: "stone",

    [BLOCK.COAL_ORE]: "coal-ore",
    [BLOCK.COPPER_ORE]: "copper-ore",
    [BLOCK.IRON_ORE]: "iron-ore",
    [BLOCK.GOLD_ORE]: "gold-ore",
    [BLOCK.URANIUM_ORE]: "uranium-ore",
    [BLOCK.LAPIS_ORE]: "lapis-ore",
    [BLOCK.DIAMOND_ORE]: "diamond-ore",
    [BLOCK.EMERALD_ORE]: "emerald-ore",

    [BLOCK.PRESSURISED_COAL_ORE]: "pressurised-coal-ore",
    [BLOCK.PRESSURISED_COPPER_ORE]: "pressurised-copper-ore",
    [BLOCK.PRESSURISED_IRON_ORE]: "pressurised-iron-ore",
    [BLOCK.PRESSURISED_GOLD_ORE]: "pressurised-gold-ore",
    [BLOCK.PRESSURISED_URANIUM_ORE]: "pressurised-uranium-ore",
    [BLOCK.PRESSURISED_LAPIS_ORE]: "pressurised-lapis-ore",
    [BLOCK.PRESSURISED_DIAMOND_ORE]: "pressurised-diamond-ore",
    [BLOCK.PRESSURISED_EMERALD_ORE]: "pressurised-emerald-ore",

    [BLOCK.SOIL]: "soil",
    [BLOCK.TURF]: "turf",
    [BLOCK.SAND]: "sand",
    [BLOCK.SNOW]: "snow",
    [BLOCK.WATER]: "water",
    [BLOCK.MONOLITH_BLOCK]: "monolith-block",

    [BLOCK.CHERRY_WOOD]: "cherry-wood",
    [BLOCK.OAK_WOOD]: "oak-wood",
    [BLOCK.BIRCH_WOOD]: "birch-wood",
    [BLOCK.SPRUCE_WOOD]: "spruce-wood",

    [BLOCK.CHERRY_LEAVES]: "cherry-leaves",
    [BLOCK.OAK_LEAVES]: "oak-leaves",
    [BLOCK.BIRCH_LEAVES]: "birch-leaves",
    [BLOCK.SPRUCE_LEAVES]: "spruce-leaves",

    [BLOCK.DEADLY_LAVA]: "deadly-lava"
  };

  const BLOCK_COLORS = {
    [BLOCK.ABYSSAL_SLATE]: 0x1c1c1e,
    [BLOCK.PRESSURISED_STONE]: 0x3e3f47,
    [BLOCK.STONE]: 0x7d8087,

    // Upper Stone Ore Colors (Uranium glows radioactive lime-green)
    [BLOCK.COAL_ORE]: 0x2a2a2e,
    [BLOCK.COPPER_ORE]: 0xc96e4b,
    [BLOCK.IRON_ORE]: 0xd8af93,
    [BLOCK.GOLD_ORE]: 0xfcee4b,
    [BLOCK.URANIUM_ORE]: 0x55ff33,
    [BLOCK.LAPIS_ORE]: 0x2455c4,
    [BLOCK.DIAMOND_ORE]: 0x4ee2ec,
    [BLOCK.EMERALD_ORE]: 0x17dd62,

    // Pressurised-Stone Ore Colors
    [BLOCK.PRESSURISED_COAL_ORE]: 0x1f2024,
    [BLOCK.PRESSURISED_COPPER_ORE]: 0xb25b3a,
    [BLOCK.PRESSURISED_IRON_ORE]: 0xc2997e,
    [BLOCK.PRESSURISED_GOLD_ORE]: 0xe5d435,
    [BLOCK.PRESSURISED_URANIUM_ORE]: 0x3ce01e,
    [BLOCK.PRESSURISED_LAPIS_ORE]: 0x1b429e,
    [BLOCK.PRESSURISED_DIAMOND_ORE]: 0x3bc8d4,
    [BLOCK.PRESSURISED_EMERALD_ORE]: 0x11b850,

    // Terrain & Fluids
    [BLOCK.SOIL]: 0x866043,
    [BLOCK.TURF]: 0x56a832,
    [BLOCK.SAND]: 0xe5d38a,
    [BLOCK.SNOW]: 0xf4f8ff,
    [BLOCK.WATER]: 0x2f6fe4,
    [BLOCK.MONOLITH_BLOCK]: 0xef233c,

    // 4 Woods: Cherry, Oak, Birch, Spruce
    [BLOCK.CHERRY_WOOD]: 0x4a2533,
    [BLOCK.OAK_WOOD]: 0x6b4423,
    [BLOCK.BIRCH_WOOD]: 0xd8d5cc,
    [BLOCK.SPRUCE_WOOD]: 0x3b2511,

    // 4 Leaves: Cherry, Oak, Birch, Spruce
    [BLOCK.CHERRY_LEAVES]: 0xf49ac2,
    [BLOCK.OAK_LEAVES]: 0x2d7a22,
    [BLOCK.BIRCH_LEAVES]: 0x5d9c38,
    [BLOCK.SPRUCE_LEAVES]: 0x1e4d2b,

    // Deadly Lava
    [BLOCK.DEADLY_LAVA]: 0xff4500
  };

  const LEAF_BLOCKS = new Set([
    BLOCK.CHERRY_LEAVES,
    BLOCK.OAK_LEAVES,
    BLOCK.BIRCH_LEAVES,
    BLOCK.SPRUCE_LEAVES
  ]);

  const WOOD_BLOCKS = new Set([
    BLOCK.CHERRY_WOOD,
    BLOCK.OAK_WOOD,
    BLOCK.BIRCH_WOOD,
    BLOCK.SPRUCE_WOOD
  ]);

  // Non-solid fluid/air blocks do not generate standard solid wall colliders
  const NON_SOLID_BLOCKS = new Set([BLOCK.AIR, BLOCK.WATER, BLOCK.DEADLY_LAVA]);

  // ===========================================================================
  // 1B. SEED NORMALIZATION HELPER (SUPPORTS NUMERIC OR TEXT SEEDS FROM MENU)
  // ===========================================================================
  function normalizeSeed(rawSeed) {
    if (typeof rawSeed === "number" && Number.isFinite(rawSeed)) {
      return (rawSeed >>> 0) || 2026;
    }
    if (typeof rawSeed === "string" && rawSeed.trim().length > 0) {
      const trimmed = rawSeed.trim();
      if (/^-?\d+$/.test(trimmed)) {
        return (parseInt(trimmed, 10) >>> 0) || 2026;
      }
      // FNV-1a 32-bit string hash so text seeds like "MyWorld" map deterministically
      let hash = 2166136261 >>> 0;
      for (let i = 0; i < trimmed.length; i++) {
        hash ^= trimmed.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      return hash || 2026;
    }
    return 2026;
  }

  function resolveSeedFromWorld() {
    const candidate =
      global.WORLD_SEED ??
      global.CURRENT_WORLD?.seed ??
      global.GAME_CONFIG?.world?.seed ??
      localStorage.getItem("pickaxebuild_current_seed");
    return candidate !== null && candidate !== undefined && candidate !== ""
      ? { raw: candidate, numeric: normalizeSeed(candidate) }
      : { raw: 2026, numeric: 2026 };
  }

  // ===========================================================================
  // 2. SEEDED NOISE SUITE (WHITE NOISE, 2D/3D PERLIN & COMPLEX WARPED FBM)
  // ===========================================================================
  class NoiseEngine {
    constructor(seed = 2026) {
      this.rawSeed = seed;
      this.seed = normalizeSeed(seed);
      this.perm = new Uint8Array(512);
      this.reseed(this.seed);
    }

    reseed(seed) {
      this.rawSeed = seed;
      this.seed = normalizeSeed(seed);
      const p = new Uint8Array(256);
      for (let i = 0; i < 256; i++) p[i] = i;
      let s = this.seed || 1;
      for (let i = 255; i > 0; i--) {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        const j = s % (i + 1);
        const tmp = p[i];
        p[i] = p[j];
        p[j] = tmp;
      }
      for (let i = 0; i < 512; i++) {
        this.perm[i] = p[i & 255];
      }
    }

    whiteNoise2D(x, z, salt = 0) {
      let h =
        Math.imul(x | 0, 374761393) ^
        Math.imul(z | 0, 668265263) ^
        Math.imul(this.seed ^ salt, 1442695041);
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }

    whiteNoise3D(x, y, z, salt = 0) {
      let h =
        Math.imul(x | 0, 374761393) ^
        Math.imul(y | 0, 1103515245) ^
        Math.imul(z | 0, 668265263) ^
        Math.imul(this.seed ^ salt, 1442695041);
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }

    fade(t) {
      return t * t * t * (t * (t * 6 - 15) + 10);
    }

    lerp(a, b, t) {
      return a + t * (b - a);
    }

    grad2(hash, x, z) {
      switch (hash & 7) {
        case 0: return x + z;
        case 1: return -x + z;
        case 2: return x - z;
        case 3: return -x - z;
        case 4: return x;
        case 5: return -x;
        case 6: return z;
        default: return -z;
      }
    }

    grad3(hash, x, y, z) {
      const h = hash & 15;
      const u = h < 8 ? x : y;
      const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
      return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
    }

    perlin2D(x, z) {
      const X = Math.floor(x) & 255;
      const Z = Math.floor(z) & 255;
      const xf = x - Math.floor(x);
      const zf = z - Math.floor(z);
      const u = this.fade(xf);
      const v = this.fade(zf);

      const p = this.perm;
      const aa = p[p[X] + Z];
      const ab = p[p[X] + Z + 1];
      const ba = p[p[X + 1] + Z];
      const bb = p[p[X + 1] + Z + 1];

      const x1 = this.lerp(this.grad2(aa, xf, zf), this.grad2(ba, xf - 1, zf), u);
      const x2 = this.lerp(this.grad2(ab, xf, zf - 1), this.grad2(bb, xf - 1, zf - 1), u);
      return this.lerp(x1, x2, v);
    }

    perlin3D(x, y, z) {
      const X = Math.floor(x) & 255;
      const Y = Math.floor(y) & 255;
      const Z = Math.floor(z) & 255;
      const xf = x - Math.floor(x);
      const yf = y - Math.floor(y);
      const zf = z - Math.floor(z);
      const u = this.fade(xf);
      const v = this.fade(yf);
      const w = this.fade(zf);

      const p = this.perm;
      const A = p[X] + Y;
      const AA = p[A] + Z;
      const AB = p[A + 1] + Z;
      const B = p[X + 1] + Y;
      const BA = p[B] + Z;
      const BB = p[B + 1] + Z;

      const x1 = this.lerp(this.grad3(p[AA], xf, yf, zf), this.grad3(p[BA], xf - 1, yf, zf), u);
      const x2 = this.lerp(this.grad3(p[AB], xf, yf - 1, zf), this.grad3(p[BB], xf - 1, yf - 1, zf), u);
      const y1 = this.lerp(x1, x2, v);

      const x3 = this.lerp(this.grad3(p[AA + 1], xf, yf, zf - 1), this.grad3(p[BA + 1], xf - 1, yf, zf - 1), u);
      const x4 = this.lerp(this.grad3(p[AB + 1], xf, yf - 1, zf - 1), this.grad3(p[BB + 1], xf - 1, yf - 1, zf - 1), u);
      const y2 = this.lerp(x3, x4, v);

      return this.lerp(y1, y2, w);
    }

    complexTerrain2D(x, z) {
      const warpX = this.perlin2D(x * 0.015 + 31.7, z * 0.015 - 12.3) * 14.0;
      const warpZ = this.perlin2D(x * 0.015 - 47.1, z * 0.015 + 22.9) * 14.0;
      const wx = x + warpX;
      const wz = z + warpZ;

      const continental = this.perlin2D(wx * 0.012, wz * 0.012);

      let fbm = 0;
      let amp = 0.5;
      let freq = 0.035;
      for (let o = 0; o < 4; o++) {
        fbm += this.perlin2D(wx * freq, wz * freq) * amp;
        freq *= 2.05;
        amp *= 0.5;
      }

      const r1 = 1.0 - Math.abs(this.perlin2D(wx * 0.022 + 100, wz * 0.022 + 100));
      const ridge = Math.pow(Math.max(0, r1), 2.4);

      return { continental, fbm, ridge };
    }
  }

  // ===========================================================================
  // 3. GLOBAL COLLIDER REGISTRY (PUSHED TO WINDOW & REMOVABLE BY COORD/CHUNK)
  // ===========================================================================
  global.WORLD_COLLIDERS = global.WORLD_COLLIDERS || [];
  global.WORLD_COLLIDER_MAP = global.WORLD_COLLIDER_MAP || new Map();

  function colliderKey(wx, wy, wz) {
    return `${wx},${wy},${wz}`;
  }

  function addBlockCollider(wx, wy, wz, blockId, chunkKey) {
    const key = colliderKey(wx, wy, wz);
    if (global.WORLD_COLLIDER_MAP.has(key)) return global.WORLD_COLLIDER_MAP.get(key);

    const collider = {
      id: key,
      chunkKey,
      blockId,
      blockName: BLOCK_NAMES[blockId] || "unknown",
      x: wx,
      y: wy,
      z: wz,
      minX: wx,
      minY: wy,
      minZ: wz,
      maxX: wx + 1,
      maxY: wy + 1,
      maxZ: wz + 1
    };

    global.WORLD_COLLIDERS.push(collider);
    global.WORLD_COLLIDER_MAP.set(key, collider);
    return collider;
  }

  function removeBlockCollider(wx, wy, wz) {
    const key = colliderKey(wx, wy, wz);
    const existing = global.WORLD_COLLIDER_MAP.get(key);
    if (!existing) return false;

    global.WORLD_COLLIDER_MAP.delete(key);
    const idx = global.WORLD_COLLIDERS.indexOf(existing);
    if (idx !== -1) {
      const last = global.WORLD_COLLIDERS[global.WORLD_COLLIDERS.length - 1];
      global.WORLD_COLLIDERS[idx] = last;
      global.WORLD_COLLIDERS.pop();
    }
    return true;
  }

  function removeChunkColliders(chunkKey) {
    for (let i = global.WORLD_COLLIDERS.length - 1; i >= 0; i--) {
      const c = global.WORLD_COLLIDERS[i];
      if (c.chunkKey === chunkKey) {
        global.WORLD_COLLIDER_MAP.delete(c.id);
        const last = global.WORLD_COLLIDERS[global.WORLD_COLLIDERS.length - 1];
        global.WORLD_COLLIDERS[i] = last;
        global.WORLD_COLLIDERS.pop();
      }
    }
  }

  // ===========================================================================
  // 4. STRUCTURES MANIFEST LOADER (Structures/manifest.json + RANDOM SELECTION)
  // ===========================================================================
  global.REGISTERED_STRUCTURES = global.REGISTERED_STRUCTURES || {};

  class StructureRegistry {
    constructor() {
      this.manifestLoaded = false;
      this.entries = [];
    }

    async loadManifest(manifestPath = "Structures/manifest.json") {
      if (this.manifestLoaded) return this.entries;
      try {
        const res = await fetch(manifestPath);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        const list = Array.isArray(data) ? data : data.structures || data.list || [];
        this.entries = list;

        await Promise.all(
          list.map((entry) => {
            const src = typeof entry === "string" ? entry : entry.script || entry.src || entry.file;
            if (!src) return Promise.resolve();
            return this._injectScript(src);
          })
        );

        this.manifestLoaded = true;
      } catch (err) {
        console.warn("[ChunkGen] Could not load Structures/manifest.json, using built-in Red Box fallback:", err);
        this.manifestLoaded = true;
      }
      return this.entries;
    }

    _injectScript(src) {
      return new Promise((resolve) => {
        if (document.querySelector(`script[src="${src}"]`)) return resolve();
        const s = document.createElement("script");
        s.src = src;
        s.onload = () => resolve();
        s.onerror = () => {
          console.warn(`[ChunkGen] Failed to load structure script: ${src}`);
          resolve();
        };
        document.body.appendChild(s);
      });
    }

    pickRandomStructure(rollFloat) {
      const registeredKeys = Object.keys(global.REGISTERED_STRUCTURES);
      if (registeredKeys.length > 0) {
        const idx = Math.floor(rollFloat * registeredKeys.length) % registeredKeys.length;
        const key = registeredKeys[idx];
        return { name: key, builder: global.REGISTERED_STRUCTURES[key] };
      }

      if (this.entries.length > 0) {
        const idx = Math.floor(rollFloat * this.entries.length) % this.entries.length;
        const entry = this.entries[idx];
        const fnName = typeof entry === "string" ? null : entry.functionName || entry.fn || entry.id;
        if (fnName && typeof global[fnName] === "function") {
          return { name: fnName, builder: global[fnName] };
        }
      }

      return {
        name: "RedBoxStructure",
        builder: buildDefaultRedBoxStructure
      };
    }
  }

  function buildDefaultRedBoxStructure(ctx) {
    const { originX, baseY, originZ, structureId, setWorldBlock, getWorldBlock } = ctx;
    const halfW = 8;
    const boxHeight = 16;

    for (let sx = -halfW; sx <= halfW; sx++) {
      for (let sz = -halfW; sz <= halfW; sz++) {
        for (let py = baseY - 1; py >= baseY - 12; py--) {
          const existing = getWorldBlock(originX + sx, py, originZ + sz);
          if (
            existing === BLOCK.AIR ||
            existing === BLOCK.WATER ||
            existing === BLOCK.DEADLY_LAVA ||
            LEAF_BLOCKS.has(existing)
          ) {
            setWorldBlock(originX + sx, py, originZ + sz, BLOCK.MONOLITH_BLOCK);
          } else {
            break;
          }
        }
        for (let by = 0; by < boxHeight; by++) {
          setWorldBlock(originX + sx, baseY + by, originZ + sz, BLOCK.MONOLITH_BLOCK);
        }
      }
    }

    return {
      id: structureId,
      type: "RedBoxStructure",
      origin: { x: originX, y: baseY, z: originZ },
      bounds: { width: halfW * 2 + 1, height: boxHeight, depth: halfW * 2 + 1 }
    };
  }

  // ===========================================================================
  // 5. SINGLE CHUNK DATA CONTAINER (WITH CLEAN / DIRTY STATE TRACKING)
  // ===========================================================================
  class ChunkData {
    constructor(chunkX, chunkZ) {
      this.chunkX = chunkX;
      this.chunkZ = chunkZ;
      this.key = `${chunkX},${chunkZ}`;
      this.blocks = new Uint8Array(CHUNK_SIZE * TOTAL_HEIGHT * CHUNK_SIZE);

      this.state = "dirty";
      this.mesh = null;
      this.waterMesh = null;
      this.lavaMesh = null;
      this.structures = [];
    }

    markDirty() {
      this.state = "dirty";
    }

    markClean() {
      this.state = "clean";
    }

    isDirty() {
      return this.state === "dirty";
    }

    isClean() {
      return this.state === "clean";
    }

    _index(lx, worldY, lz) {
      const yIndex = worldY - MIN_Y;
      return (yIndex * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;
    }

    getBlock(lx, worldY, lz) {
      // Below Y = -64 is a Deadly Lava ocean instead of Void
      if (worldY < MIN_Y) return BLOCK.DEADLY_LAVA;
      const yIndex = worldY - MIN_Y;
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE || yIndex < 0 || yIndex >= TOTAL_HEIGHT) {
        return BLOCK.AIR;
      }
      return this.blocks[this._index(lx, worldY, lz)];
    }

    setBlock(lx, worldY, lz, blockId) {
      const yIndex = worldY - MIN_Y;
      if (yIndex < 0 || yIndex >= TERRAIN_HEIGHT) return false;
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) return false;

      const idx = this._index(lx, worldY, lz);
      if (this.blocks[idx] === blockId) return false;

      this.blocks[idx] = blockId;
      this.markDirty();
      return true;
    }
  }

  // ===========================================================================
  // 6. ORE STRATIFICATION & 4-SPECIES TREE GENERATORS
  // ===========================================================================
  // Picks any of the 8 ore types in either Stone or Pressurised-Stone form based on Y-level & noise
  function selectOreBlock(wx, worldY, wz, isPressurised, noise) {
    const r = noise.whiteNoise3D(wx, worldY, wz, 108);
    // ~7.5% overall ore frequency inside rock strata, stratified by elevation
    if (r > 0.075) {
      return isPressurised ? BLOCK.PRESSURISED_STONE : BLOCK.STONE;
    }

    const pick = noise.whiteNoise3D(wx, worldY, wz, 209);

    if (isPressurised) {
      // Deep underground (Y < 0): rich in Diamond, Uranium, Lapis, Gold, plus deep Iron/Copper/Coal/Emerald
      if (worldY <= -24 && pick < 0.14) return BLOCK.PRESSURISED_DIAMOND_ORE;
      if (worldY <= -16 && pick < 0.34) return BLOCK.PRESSURISED_URANIUM_ORE;
      if (pick < 0.48) return BLOCK.PRESSURISED_LAPIS_ORE;
      if (pick < 0.64) return BLOCK.PRESSURISED_GOLD_ORE;
      if (pick < 0.80) return BLOCK.PRESSURISED_IRON_ORE;
      if (pick < 0.90) return BLOCK.PRESSURISED_COPPER_ORE;
      if (pick < 0.96) return BLOCK.PRESSURISED_EMERALD_ORE;
      return BLOCK.PRESSURISED_COAL_ORE;
    } else {
      // Upper stone strata (Y >= 0): rich in Coal, Copper, Iron, plus Gold, Lapis, Uranium, Emerald & rare Diamond
      if (pick < 0.30) return BLOCK.COAL_ORE;
      if (pick < 0.54) return BLOCK.COPPER_ORE;
      if (pick < 0.76) return BLOCK.IRON_ORE;
      if (worldY >= 36 && pick < 0.85) return BLOCK.EMERALD_ORE;
      if (pick < 0.91) return BLOCK.GOLD_ORE;
      if (pick < 0.96) return BLOCK.LAPIS_ORE;
      if (pick < 0.99) return BLOCK.URANIUM_ORE;
      return BLOCK.DIAMOND_ORE;
    }
  }

  // Chooses one of the 4 tree species ("cherry", "oak", "birch", "spruce") based on biome noise & elevation
  function selectTreeSpecies(wx, surfaceY, wz, noise) {
    const temp = noise.perlin2D(wx * 0.014 + 410, wz * 0.014 - 310);
    const moisture = noise.perlin2D(wx * 0.016 - 520, wz * 0.016 + 610);
    const variant = noise.whiteNoise2D(wx, wz, 888);

    if (surfaceY >= 56 || temp < -0.22) {
      return {
        species: "spruce",
        wood: BLOCK.SPRUCE_WOOD,
        leaves: BLOCK.SPRUCE_LEAVES
      };
    }
    if (temp > 0.24 && moisture > -0.05) {
      return {
        species: "cherry",
        wood: BLOCK.CHERRY_WOOD,
        leaves: BLOCK.CHERRY_LEAVES
      };
    }
    if (moisture > 0.12 || variant < 0.35) {
      return {
        species: "birch",
        wood: BLOCK.BIRCH_WOOD,
        leaves: BLOCK.BIRCH_LEAVES
      };
    }
    return {
      species: "oak",
      wood: BLOCK.OAK_WOOD,
      leaves: BLOCK.OAK_LEAVES
    };
  }

  function placeTreeInChunk(chunk, lx, surfaceY, lz, wx, wz, noise) {
    const { species, wood, leaves } = selectTreeSpecies(wx, surfaceY, wz, noise);
    const rHeight = noise.whiteNoise2D(wx, wz, 777);

    if (species === "spruce") {
      // Tall conical pine/spruce tree
      const trunkHeight = 6 + Math.floor(rHeight * 4);
      for (let ty = 1; ty <= trunkHeight; ty++) {
        chunk.setBlock(lx, surfaceY + ty, lz, wood);
      }
      const topY = surfaceY + trunkHeight + 1;
      chunk.setBlock(lx, topY, lz, leaves);

      for (let ly = surfaceY + 2; ly <= surfaceY + trunkHeight; ly++) {
        const distFromTop = topY - ly;
        const radius =
          distFromTop % 2 === 1
            ? Math.min(2, Math.ceil(distFromTop / 2))
            : Math.max(1, Math.floor(distFromTop / 3));
        for (let dx = -radius; dx <= radius; dx++) {
          for (let dz = -radius; dz <= radius; dz++) {
            if (dx === 0 && dz === 0 && ly <= surfaceY + trunkHeight) continue;
            if (Math.abs(dx) === radius && Math.abs(dz) === radius && radius > 1) continue;
            if (chunk.getBlock(lx + dx, ly, lz + dz) === BLOCK.AIR) {
              chunk.setBlock(lx + dx, ly, lz + dz, leaves);
            }
          }
        }
      }
      return;
    }

    if (species === "cherry") {
      // Wide, layered pink blossom canopy
      const trunkHeight = 5 + Math.floor(rHeight * 2);
      const canopyStart = surfaceY + trunkHeight - 2;
      const canopyTop = surfaceY + trunkHeight + 2;

      for (let ly = canopyStart; ly <= canopyTop; ly++) {
        const distFromTop = canopyTop - ly;
        const radius = distFromTop === 0 ? 1 : distFromTop >= 3 ? 2 : 3;
        for (let dx = -radius; dx <= radius; dx++) {
          for (let dz = -radius; dz <= radius; dz++) {
            const distSq = dx * dx + dz * dz;
            if (distSq > radius * radius + 1) continue;
            if (chunk.getBlock(lx + dx, ly, lz + dz) === BLOCK.AIR) {
              chunk.setBlock(lx + dx, ly, lz + dz, leaves);
            }
          }
        }
      }
      for (let ty = 1; ty <= trunkHeight; ty++) {
        chunk.setBlock(lx, surfaceY + ty, lz, wood);
      }
      return;
    }

    // Standard rounded canopy for Oak & Birch (Birch slightly taller)
    const trunkHeight = (species === "birch" ? 5 : 4) + Math.floor(rHeight * 3);
    const canopyStart = surfaceY + trunkHeight - 2;
    const canopyTop = surfaceY + trunkHeight + 1;

    for (let ly = canopyStart; ly <= canopyTop; ly++) {
      const distFromTop = canopyTop - ly;
      const radius = distFromTop === 0 ? 1 : distFromTop === 1 ? 1 : 2;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.abs(dx) === radius && Math.abs(dz) === radius) {
            if (distFromTop === 0 || noise.whiteNoise3D(wx + dx, ly, wz + dz, 313) < 0.55) {
              continue;
            }
          }
          if (chunk.getBlock(lx + dx, ly, lz + dz) === BLOCK.AIR) {
            chunk.setBlock(lx + dx, ly, lz + dz, leaves);
          }
        }
      }
    }

    for (let ty = 1; ty <= trunkHeight; ty++) {
      chunk.setBlock(lx, surfaceY + ty, lz, wood);
    }
  }

  // ===========================================================================
  // 7. SEPARATE SINGLE-CHUNK GENERATOR FUNCTION
  // ===========================================================================
  function generateSingleChunk(chunkX, chunkZ, noise) {
    const chunk = new ChunkData(chunkX, chunkZ);
    const worldStartX = chunkX * CHUNK_SIZE;
    const worldStartZ = chunkZ * CHUNK_SIZE;
    const surfaceMap = new Int16Array(CHUNK_SIZE * CHUNK_SIZE);

    // Pass 1: Abyssal-Slate, Deadly Lava Pits, Pressurised-Stone/Stone + All 8 Ores, Caves, Water & Top 120 Air
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      for (let lz = 0; lz < CHUNK_SIZE; lz++) {
        const wx = worldStartX + lx;
        const wz = worldStartZ + lz;

        const { continental, fbm, ridge } = noise.complexTerrain2D(wx, wz);
        const microWhite = (noise.whiteNoise2D(wx, wz, 99) - 0.5) * 1.4;

        const rawHeight = 36 + continental * 26 + fbm * 22 + ridge * 34 + microWhite;
        const surfaceY = Math.max(MIN_Y + 8, Math.min(TERRAIN_MAX_Y - 10, Math.round(rawHeight)));
        surfaceMap[lz * CHUNK_SIZE + lx] = surfaceY;

        const soilDepth = 3 + Math.floor(noise.whiteNoise2D(wx, wz, 7) * 3);
        const lavaFissure = noise.perlin2D(wx * 0.075 - 88, wz * 0.075 + 44);
        const isLavaPool = lavaFissure > 0.72;

        for (let yIndex = 0; yIndex < TERRAIN_HEIGHT; yIndex++) {
          const worldY = MIN_Y + yIndex;
          const white3D = noise.whiteNoise3D(wx, worldY, wz, 42);
          const idx = (yIndex * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;

          // Abyssal-Slate (-64 to -60) with Deadly Lava pools replacing Void
          if (worldY === MIN_Y || (worldY <= MIN_Y + 4 && white3D < (MIN_Y + 5 - worldY) * 0.22)) {
            chunk.blocks[idx] = isLavaPool ? BLOCK.DEADLY_LAVA : BLOCK.ABYSSAL_SLATE;
            continue;
          }

          // Deep magma pockets at Y <= -58
          if (worldY <= MIN_Y + 6 && white3D > 0.965) {
            chunk.blocks[idx] = BLOCK.DEADLY_LAVA;
            continue;
          }

          // 3D Perlin Caves (flooded with Deadly Lava below Y = -54)
          if (worldY < surfaceY - 2 && worldY > MIN_Y + 4) {
            const caveA = noise.perlin3D(wx * 0.065, worldY * 0.085, wz * 0.065);
            const caveB = noise.perlin3D(wx * 0.12 + 50, worldY * 0.12, wz * 0.12 - 50);
            if (caveA > 0.48 && Math.abs(caveB) < 0.25) {
              chunk.blocks[idx] = worldY <= MIN_Y + 10 ? BLOCK.DEADLY_LAVA : BLOCK.AIR;
              continue;
            }
          }

          // Water or Air above surface
          if (worldY > surfaceY) {
            chunk.blocks[idx] = worldY <= SEA_LEVEL ? BLOCK.WATER : BLOCK.AIR;
            continue;
          }

          // Surface block
          if (worldY === surfaceY) {
            if (surfaceY >= 82 + (white3D - 0.5) * 6) {
              chunk.blocks[idx] = BLOCK.SNOW;
            } else if (surfaceY >= 72 && ridge > 0.55) {
              chunk.blocks[idx] = BLOCK.STONE;
            } else if (surfaceY <= SEA_LEVEL + 2) {
              chunk.blocks[idx] = BLOCK.SAND;
            } else {
              chunk.blocks[idx] = BLOCK.TURF;
            }
            continue;
          }

          // Subsoil
          if (worldY >= surfaceY - soilDepth && surfaceY < 74) {
            chunk.blocks[idx] = surfaceY <= SEA_LEVEL + 2 ? BLOCK.SAND : BLOCK.SOIL;
            continue;
          }

          // Pressurised-Stone (Y < 0) vs Stone (Y >= 0) + All 8 Ores (with Uranium)
          const transitionJitter = Math.round((white3D - 0.5) * 6);
          const isPressurised = worldY < transitionJitter;
          chunk.blocks[idx] = selectOreBlock(wx, worldY, wz, isPressurised, noise);
        }

        // Top 120 blocks guaranteed AIR
        for (let yIndex = TERRAIN_HEIGHT; yIndex < TOTAL_HEIGHT; yIndex++) {
          chunk.blocks[(yIndex * CHUNK_SIZE + lz) * CHUNK_SIZE + lx] = BLOCK.AIR;
        }
      }
    }

    // Pass 2: 4-Species Trees (Cherry, Oak, Birch, Spruce) on Turf
    for (let lx = 3; lx <= CHUNK_SIZE - 4; lx++) {
      for (let lz = 3; lz <= CHUNK_SIZE - 4; lz++) {
        const wx = worldStartX + lx;
        const wz = worldStartZ + lz;
        const surfaceY = surfaceMap[lz * CHUNK_SIZE + lx];
        if (chunk.getBlock(lx, surfaceY, lz) !== BLOCK.TURF) continue;

        const forestDensity = noise.perlin2D(wx * 0.04 + 200, wz * 0.04 - 200);
        const treeChance = forestDensity > 0.0 ? 0.055 : 0.015;
        if (noise.whiteNoise2D(wx, wz, 555) < treeChance) {
          placeTreeInChunk(chunk, lx, surfaceY, lz, wx, wz, noise);
        }
      }
    }

    chunk.markDirty();
    return chunk;
  }

  // ===========================================================================
  // 8. FACE-CULLED CHUNK MESHER + SHADOW CHECKER + COLLIDER SYNC
  // ===========================================================================
  const CUBE_FACES = [
    { dir: [1, 0, 0],  shade: 0.84, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { dir: [-1, 0, 0], shade: 0.84, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { dir: [0, 1, 0],  shade: 1.00, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { dir: [0, -1, 0], shade: 0.52, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { dir: [0, 0, 1],  shade: 0.92, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { dir: [0, 0, -1], shade: 0.92, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] }
  ];

  // ===========================================================================
  // 9. CHUNK GROUP & PROCEDURAL PLAYER-PROXIMITY CHUNK MANAGER
  // ===========================================================================
  class ChunkManager {
    constructor(options = {}) {
      const resolved = options.seed !== undefined
        ? { raw: options.seed, numeric: normalizeSeed(options.seed) }
        : resolveSeedFromWorld();

      this.rawSeed = resolved.raw;
      this.seed = resolved.numeric;
      this.noise = new NoiseEngine(this.seed);
      this.structureRegistry = new StructureRegistry();
      this.chunks = new Map();             // key: "cx,cz" -> ChunkData
      this.evaluatedGroups = new Set();    // Tracks 3x3 chunk-group structure rolls
      this.scene = options.scene || null;
      this.worldGroup = typeof THREE !== "undefined" ? new THREE.Group() : null;

      if (this.scene && this.worldGroup) {
        this.scene.add(this.worldGroup);
      }

      if (typeof global.player_x !== "number") global.player_x = 0;
      if (typeof global.player_y !== "number") global.player_y = 64;
      if (typeof global.player_z !== "number") global.player_z = 0;
    }

    setSeed(newSeed, reloadChunks = true) {
      this.rawSeed = newSeed;
      this.seed = normalizeSeed(newSeed);
      this.noise.reseed(this.seed);

      for (const key of Array.from(this.chunks.keys())) {
        this.unloadChunk(key);
      }
      this.evaluatedGroups.clear();

      if (reloadChunks) {
        this.updateAroundPlayer();
      }
      return this.seed;
    }

    syncSeedFromWorld() {
      const resolved = resolveSeedFromWorld();
      if (resolved.numeric !== this.seed || resolved.raw !== this.rawSeed) {
        this.rawSeed = resolved.raw;
        this.seed = resolved.numeric;
        this.noise.reseed(this.seed);
      }
      return this.seed;
    }

    async init(scene = null, explicitSeed = undefined) {
      if (scene && !this.scene) {
        this.scene = scene;
        if (this.worldGroup) this.scene.add(this.worldGroup);
      }

      if (explicitSeed !== undefined && explicitSeed !== null && explicitSeed !== "") {
        this.setSeed(explicitSeed, false);
      } else {
        const resolved = resolveSeedFromWorld();
        if (resolved.numeric !== this.seed) {
          this.setSeed(resolved.raw, false);
        }
      }

      await this.structureRegistry.loadManifest("Structures/manifest.json");
      this.updateAroundPlayer();
      return this;
    }

    getRenderDistance() {
      const raw =
        localStorage.getItem("renderDistance") ||
        localStorage.getItem("pickaxebuild_render_distance") ||
        localStorage.getItem("render_distance");
      const parsed = parseInt(raw, 10);
      if (!Number.isFinite(parsed) || parsed < 1) return 2;
      return Math.min(12, parsed);
    }

    getWorldBlock(wx, worldY, wz) {
      // Anything below Y = -64 is Deadly Lava instead of Void
      if (worldY < MIN_Y) return BLOCK.DEADLY_LAVA;
      const cx = Math.floor(wx / CHUNK_SIZE);
      const cz = Math.floor(wz / CHUNK_SIZE);
      const chunk = this.chunks.get(`${cx},${cz}`);
      if (!chunk) return BLOCK.AIR;
      const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
      const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
      return chunk.getBlock(lx, worldY, lz);
    }

    getWorldBlockName(wx, worldY, wz) {
      const id = this.getWorldBlock(wx, worldY, wz);
      return BLOCK_NAMES[id] || "unknown";
    }

    // Helper for gameplay loop: returns true if the player's position is touching Deadly Lava
    isDeadlyLavaAt(wx, wy, wz) {
      return this.getWorldBlock(Math.floor(wx), Math.floor(wy), Math.floor(wz)) === BLOCK.DEADLY_LAVA;
    }

    setBlockAt(wx, wy, wz, blockId, autoRebuild = true) {
      const cx = Math.floor(wx / CHUNK_SIZE);
      const cz = Math.floor(wz / CHUNK_SIZE);
      const key = `${cx},${cz}`;
      const chunk = this.chunks.get(key);
      if (!chunk) return false;

      const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
      const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;

      const changed = chunk.setBlock(lx, wy, lz, blockId);
      if (!changed) return false;

      if (NON_SOLID_BLOCKS.has(blockId)) {
        removeBlockCollider(wx, wy, wz);
      } else {
        addBlockCollider(wx, wy, wz, blockId, key);
      }

      if (lx === 0) this.chunks.get(`${cx - 1},${cz}`)?.markDirty();
      if (lx === CHUNK_SIZE - 1) this.chunks.get(`${cx + 1},${cz}`)?.markDirty();
      if (lz === 0) this.chunks.get(`${cx},${cz - 1}`)?.markDirty();
      if (lz === CHUNK_SIZE - 1) this.chunks.get(`${cx},${cz + 1}`)?.markDirty();

      if (autoRebuild) {
        this.rebuildDirtyChunks();
      }
      return true;
    }

    removeBlockAt(wx, wy, wz, autoRebuild = true) {
      return this.setBlockAt(wx, wy, wz, BLOCK.AIR, autoRebuild);
    }

    generateChunkGroup(centerChunkX, centerChunkZ, forceStructure = false) {
      const groupChunks = [];

      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const cx = centerChunkX + dx;
          const cz = centerChunkZ + dz;
          const key = `${cx},${cz}`;
          let chunk = this.chunks.get(key);
          if (!chunk) {
            chunk = generateSingleChunk(cx, cz, this.noise);
            this.chunks.set(key, chunk);
          }
          groupChunks.push(chunk);
        }
      }

      const groupAnchorX = Math.floor(centerChunkX / 3);
      const groupAnchorZ = Math.floor(centerChunkZ / 3);
      const groupKey = `${groupAnchorX},${groupAnchorZ}`;

      if (forceStructure || !this.evaluatedGroups.has(groupKey)) {
        this.evaluatedGroups.add(groupKey);
        const roll = this.noise.whiteNoise2D(groupAnchorX, groupAnchorZ, 2026);

        if (forceStructure || roll < STRUCTURE_CHANCE) {
          const idA = Math.floor(this.noise.whiteNoise2D(groupAnchorX, groupAnchorZ, 9001) * 0xffff)
            .toString(16)
            .toUpperCase()
            .padStart(4, "0");
          const idB = Math.floor(this.noise.whiteNoise2D(groupAnchorX, groupAnchorZ, 9002) * 0xffff)
            .toString(16)
            .toUpperCase()
            .padStart(4, "0");
          const structureId = `STRUCT-${idA}-${idB}`;

          const originX = centerChunkX * CHUNK_SIZE + 12;
          const originZ = centerChunkZ * CHUNK_SIZE + 12;

          let baseY = SEA_LEVEL + 2;
          for (let y = TERRAIN_MAX_Y - 24; y >= MIN_Y + 6; y--) {
            const b = this.getWorldBlock(originX, y, originZ);
            if (
              b !== BLOCK.AIR &&
              b !== BLOCK.WATER &&
              b !== BLOCK.DEADLY_LAVA &&
              !LEAF_BLOCKS.has(b) &&
              !WOOD_BLOCKS.has(b)
            ) {
              baseY = y + 1;
              break;
            }
          }

          const pickRoll = this.noise.whiteNoise2D(groupAnchorX, groupAnchorZ, 4242);
          const chosen = this.structureRegistry.pickRandomStructure(pickRoll);

          const meta = chosen.builder({
            structureId,
            originX,
            baseY,
            originZ,
            centerChunkX,
            centerChunkZ,
            noise: this.noise,
            BLOCK,
            BLOCK_NAMES,
            setWorldBlock: (wx, wy, wz, id) => {
              const tcx = Math.floor(wx / CHUNK_SIZE);
              const tcz = Math.floor(wz / CHUNK_SIZE);
              const target = this.chunks.get(`${tcx},${tcz}`);
              if (!target) return;
              const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
              const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
              target.setBlock(lx, wy, lz, id);
            },
            getWorldBlock: (wx, wy, wz) => this.getWorldBlock(wx, wy, wz)
          });

          const centerChunk = this.chunks.get(`${centerChunkX},${centerChunkZ}`);
          if (centerChunk) {
            centerChunk.structures.push(meta || { id: structureId, type: chosen.name });
          }
        }
      }

      return groupChunks;
    }

    updateAroundPlayer() {
      this.syncSeedFromWorld();

      const px = Number(global.player_x) || 0;
      const pz = Number(global.player_z) || 0;
      const renderDistance = this.getRenderDistance();

      const playerChunkX = Math.floor(px / CHUNK_SIZE);
      const playerChunkZ = Math.floor(pz / CHUNK_SIZE);

      for (let dx = -renderDistance; dx <= renderDistance; dx++) {
        for (let dz = -renderDistance; dz <= renderDistance; dz++) {
          const cx = playerChunkX + dx;
          const cz = playerChunkZ + dz;

          if (!this.chunks.has(`${cx},${cz}`)) {
            this.generateChunkGroup(cx, cz, false);
          }
        }
      }

      for (const [key, chunk] of this.chunks.entries()) {
        const distX = Math.abs(chunk.chunkX - playerChunkX);
        const distZ = Math.abs(chunk.chunkZ - playerChunkZ);
        if (distX > renderDistance + 1 || distZ > renderDistance + 1) {
          this.unloadChunk(key);
        }
      }

      this.rebuildDirtyChunks();
    }

    unloadChunk(key) {
      const chunk = this.chunks.get(key);
      if (!chunk) return;

      if (this.worldGroup) {
        if (chunk.mesh) {
          this.worldGroup.remove(chunk.mesh);
          chunk.mesh.geometry.dispose();
          chunk.mesh.material.dispose();
        }
        if (chunk.waterMesh) {
          this.worldGroup.remove(chunk.waterMesh);
          chunk.waterMesh.geometry.dispose();
          chunk.waterMesh.material.dispose();
        }
        if (chunk.lavaMesh) {
          this.worldGroup.remove(chunk.lavaMesh);
          chunk.lavaMesh.geometry.dispose();
          chunk.lavaMesh.material.dispose();
        }
      }

      removeChunkColliders(key);
      this.chunks.delete(key);
    }

    rebuildDirtyChunks() {
      for (const chunk of this.chunks.values()) {
        if (!chunk.isDirty()) continue;
        this._buildChunkMeshAndColliders(chunk);
        chunk.markClean();
      }
    }

    _buildChunkMeshAndColliders(chunk) {
      removeChunkColliders(chunk.key);

      const startX = chunk.chunkX * CHUNK_SIZE;
      const startZ = chunk.chunkZ * CHUNK_SIZE;

      const shadowGrid = new Float32Array(CHUNK_SIZE * TERRAIN_HEIGHT * CHUNK_SIZE);
      const sIdx = (lx, wy, lz) => ((wy - MIN_Y) * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;

      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        for (let lz = 0; lz < CHUNK_SIZE; lz++) {
          let currentShadow = 0.0;

          for (let wy = TERRAIN_MAX_Y; wy >= MIN_Y; wy--) {
            const block = chunk.getBlock(lx, wy, lz);
            const blockBelow = chunk.getBlock(lx, wy - 1, lz);
            shadowGrid[sIdx(lx, wy, lz)] = currentShadow;

            if (block === BLOCK.DEADLY_LAVA) {
              // Deadly Lava emits bright magma glow and clears overhead shadows
              currentShadow = 0.0;
            } else if (block !== BLOCK.AIR && block !== BLOCK.WATER) {
              const hasAirBelow = blockBelow === BLOCK.AIR || blockBelow === BLOCK.WATER;
              const strength = LEAF_BLOCKS.has(block) ? 0.24 : 0.36;
              currentShadow = hasAirBelow
                ? Math.min(0.62, currentShadow + strength)
                : Math.min(0.55, currentShadow + 0.12);
            } else if (block === BLOCK.WATER) {
              currentShadow = Math.min(0.58, currentShadow + 0.035);
            } else {
              currentShadow = Math.max(0.0, currentShadow - 0.018);
            }
          }
        }
      }

      const opaqueBuf = { pos: [], norm: [], col: [], idx: [] };
      const waterBuf = { pos: [], norm: [], col: [], idx: [] };
      const lavaBuf = { pos: [], norm: [], col: [], idx: [] };
      const tmpColor = typeof THREE !== "undefined" ? new THREE.Color() : null;

      const shouldRenderFace = (blockId, neighborId) => {
        if (neighborId === BLOCK.AIR) return true;
        if (blockId === BLOCK.WATER) return neighborId === BLOCK.AIR;
        if (blockId === BLOCK.DEADLY_LAVA) return neighborId === BLOCK.AIR || neighborId === BLOCK.WATER;
        if (neighborId === BLOCK.WATER || neighborId === BLOCK.DEADLY_LAVA) return true;
        if (LEAF_BLOCKS.has(blockId) && LEAF_BLOCKS.has(neighborId)) return false;
        return false;
      };

      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        for (let lz = 0; lz < CHUNK_SIZE; lz++) {
          const wx = startX + lx;
          const wz = startZ + lz;

          for (let wy = MIN_Y; wy < MIN_Y + TERRAIN_HEIGHT; wy++) {
            const blockId = chunk.getBlock(lx, wy, lz);
            if (blockId === BLOCK.AIR) continue;

            const isWater = blockId === BLOCK.WATER;
            const isLava = blockId === BLOCK.DEADLY_LAVA;
            const targetBuf = isWater ? waterBuf : isLava ? lavaBuf : opaqueBuf;
            const baseHex = BLOCK_COLORS[blockId] || 0xffffff;
            let hasExposedFace = false;

            for (let f = 0; f < 6; f++) {
              const face = CUBE_FACES[f];
              const nx = wx + face.dir[0];
              const ny = wy + face.dir[1];
              const nz = wz + face.dir[2];

              const neighborId =
                ny < MIN_Y
                  ? BLOCK.DEADLY_LAVA
                  : ny >= MIN_Y + TERRAIN_HEIGHT
                  ? BLOCK.AIR
                  : this.getWorldBlock(nx, ny, nz);

              if (!shouldRenderFace(blockId, neighborId)) continue;
              hasExposedFace = true;

              if (!this.worldGroup || !tmpColor) continue;

              const nlx = nx - startX;
              const nlz = nz - startZ;
              let skyShadow = 0;
              if (
                nlx >= 0 &&
                nlx < CHUNK_SIZE &&
                nlz >= 0 &&
                nlz < CHUNK_SIZE &&
                ny >= MIN_Y &&
                ny < MIN_Y + TERRAIN_HEIGHT
              ) {
                skyShadow = shadowGrid[sIdx(nlx, ny, nlz)];
              }

              const hasAirDirectlyBelow = f === 3 && neighborId === BLOCK.AIR;
              const undersideBoost = hasAirDirectlyBelow ? 0.86 : 1.0;
              const shadowFactor = isLava ? 1.15 : Math.max(0.28, (1.0 - skyShadow) * undersideBoost);
              const finalLight = isLava ? 1.15 : Math.min(1.15, face.shade * shadowFactor);

              tmpColor.setHex(baseHex).multiplyScalar(finalLight);
              const vertStart = targetBuf.pos.length / 3;

              for (let c = 0; c < 4; c++) {
                const corner = face.corners[c];
                const topDip = (isWater || isLava) && corner[1] === 1 ? 0.12 : 0;
                targetBuf.pos.push(
                  wx + corner[0],
                  wy + corner[1] - topDip,
                  wz + corner[2]
                );
                targetBuf.norm.push(face.dir[0], face.dir[1], face.dir[2]);
                targetBuf.col.push(tmpColor.r, tmpColor.g, tmpColor.b);
              }

              targetBuf.idx.push(
                vertStart,
                vertStart + 1,
                vertStart + 2,
                vertStart,
                vertStart + 2,
                vertStart + 3
              );
            }

            if (hasExposedFace && !NON_SOLID_BLOCKS.has(blockId)) {
              addBlockCollider(wx, wy, wz, blockId, chunk.key);
            }
          }
        }
      }

      if (this.worldGroup && typeof THREE !== "undefined") {
        if (chunk.mesh) {
          this.worldGroup.remove(chunk.mesh);
          chunk.mesh.geometry.dispose();
          chunk.mesh.material.dispose();
          chunk.mesh = null;
        }
        if (chunk.waterMesh) {
          this.worldGroup.remove(chunk.waterMesh);
          chunk.waterMesh.geometry.dispose();
          chunk.waterMesh.material.dispose();
          chunk.waterMesh = null;
        }
        if (chunk.lavaMesh) {
          this.worldGroup.remove(chunk.lavaMesh);
          chunk.lavaMesh.geometry.dispose();
          chunk.lavaMesh.material.dispose();
          chunk.lavaMesh = null;
        }

        const createMesh = (buf, transparent, opacity, emissiveHex = 0x000000) => {
          if (buf.idx.length === 0) return null;
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
          geo.setAttribute("normal", new THREE.Float32BufferAttribute(buf.norm, 3));
          geo.setAttribute("color", new THREE.Float32BufferAttribute(buf.col, 3));
          geo.setIndex(buf.idx);

          const mat = new THREE.MeshLambertMaterial({
            vertexColors: true,
            transparent,
            opacity,
            emissive: emissiveHex,
            emissiveIntensity: emissiveHex ? 0.45 : 0,
            side: transparent ? THREE.DoubleSide : THREE.FrontSide
          });
          const m = new THREE.Mesh(geo, mat);
          this.worldGroup.add(m);
          return m;
        };

        chunk.mesh = createMesh(opaqueBuf, false, 1.0, 0x000000);
        chunk.waterMesh = createMesh(waterBuf, true, 0.74, 0x000000);
        chunk.lavaMesh = createMesh(lavaBuf, false, 1.0, 0xff3b00);
      }
    }
  }

  // ===========================================================================
  // 10. EXPORT TO WINDOW OBJECT
  // ===========================================================================
  const defaultChunkManager = new ChunkManager();

  global.BLOCK_TYPES = BLOCK;
  global.BLOCK_NAMES = BLOCK_NAMES;
  global.NoiseEngine = NoiseEngine;
  global.ChunkData = ChunkData;
  global.ChunkManager = ChunkManager;
  global.CHUNK_MANAGER = defaultChunkManager;

  global.normalizeWorldSeed = normalizeSeed;
  global.setWorldSeed = (seed, reloadChunks = true) => defaultChunkManager.setSeed(seed, reloadChunks);
  global.generateSingleChunk = generateSingleChunk;
  global.generateChunkGroup = (cx, cz, forceStructure = false) =>
    defaultChunkManager.generateChunkGroup(cx, cz, forceStructure);
  global.updateChunksAroundPlayer = () => defaultChunkManager.updateAroundPlayer();
  global.setBlockAt = (wx, wy, wz, blockId, autoRebuild = true) =>
    defaultChunkManager.setBlockAt(wx, wy, wz, blockId, autoRebuild);
  global.removeBlockAt = (wx, wy, wz, autoRebuild = true) =>
    defaultChunkManager.removeBlockAt(wx, wy, wz, autoRebuild);
  global.isDeadlyLavaAt = (wx, wy, wz) => defaultChunkManager.isDeadlyLavaAt(wx, wy, wz);
  global.removeBlockCollider = removeBlockCollider;
  global.addBlockCollider = addBlockCollider;
})(window);
