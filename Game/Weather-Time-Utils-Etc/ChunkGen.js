/**
 * ChunkGen.js — PickaxeBuild Procedural Chunk, Collider & Structure Engine
 *
 * Features:
 * - Reads `localStorage.getItem("renderDistance")` (or `"pickaxebuild_render_distance"`)
 *   and procedurally loads/unloads chunks around `window.player_x`, `window.player_y`, `window.player_z`.
 * - Tracks chunk state as `"clean"` or `"dirty"` so only modified/newly-loaded chunks rebuild meshes & colliders.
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
  const MIN_Y = -64;                  // Bedrock floor (below -64 is Void)
  const TERRAIN_HEIGHT = 180;         // Y = -64 to +115 (180 blocks)
  const GUARANTEED_AIR = 120;         // Y = +116 to +235 (120 blocks guaranteed air)
  const TOTAL_HEIGHT = TERRAIN_HEIGHT + GUARANTEED_AIR; // 300 blocks tall
  const TERRAIN_MAX_Y = MIN_Y + TERRAIN_HEIGHT - 1;     // Y = 115
  const WORLD_MAX_Y = MIN_Y + TOTAL_HEIGHT - 1;         // Y = 235
  const SEA_LEVEL = 24;
  const STRUCTURE_CHANCE = 0.0005;    // 0.05% probability

  const BLOCK = {
    AIR: 0,
    BEDROCK: 1,
    DEEPSLATE: 2,
    STONE: 3,
    COAL_ORE: 4,
    IRON_ORE: 5,
    DIAMOND_ORE: 6,
    DIRT: 7,
    GRASS: 8,
    SAND: 9,
    SNOW: 10,
    WATER: 11,
    RED_STRUCTURE: 12,
    WOOD: 14,
    LEAVES: 15
  };

  const BLOCK_COLORS = {
    [BLOCK.BEDROCK]: 0x1c1c1e,
    [BLOCK.DEEPSLATE]: 0x3e3f47,
    [BLOCK.STONE]: 0x7d8087,
    [BLOCK.COAL_ORE]: 0x2a2a2e,
    [BLOCK.IRON_ORE]: 0xd8af93,
    [BLOCK.DIAMOND_ORE]: 0x4ee2ec,
    [BLOCK.DIRT]: 0x866043,
    [BLOCK.GRASS]: 0x56a832,
    [BLOCK.SAND]: 0xe5d38a,
    [BLOCK.SNOW]: 0xf4f8ff,
    [BLOCK.WATER]: 0x2f6fe4,
    [BLOCK.RED_STRUCTURE]: 0xef233c,
    [BLOCK.WOOD]: 0x6b4423,
    [BLOCK.LEAVES]: 0x2d7a22
  };

  // Non-solid blocks do not generate physical colliders
  const NON_SOLID_BLOCKS = new Set([BLOCK.AIR, BLOCK.WATER]);

  // ===========================================================================
  // 2. SEEDED NOISE SUITE (WHITE NOISE, 2D/3D PERLIN & COMPLEX WARPED FBM)
  // ===========================================================================
  class NoiseEngine {
    constructor(seed = 2026) {
      this.seed = seed >>> 0;
      this.perm = new Uint8Array(512);
      this.reseed(this.seed);
    }

    reseed(seed) {
      this.seed = seed >>> 0;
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
  // Stores active AABB colliders on `window.WORLD_COLLIDERS` (Array) and fast map lookup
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
      // Fast swap-and-pop removal from window.WORLD_COLLIDERS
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

        // Supports either { structures: [...] } or an array directly
        const list = Array.isArray(data) ? data : data.structures || data.list || [];
        this.entries = list;

        // Dynamically load each structure's JS file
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

      // Built-in default structure: Huge Red Box with unique ID
      return {
        name: "RedBoxStructure",
        builder: buildDefaultRedBoxStructure
      };
    }
  }

  // Default Structure Builder: Huge Red Box with Unique ID spanning nearby chunks
  function buildDefaultRedBoxStructure(ctx) {
    const { originX, baseY, originZ, structureId, setWorldBlock, getWorldBlock } = ctx;
    const halfW = 8;
    const boxHeight = 16;

    for (let sx = -halfW; sx <= halfW; sx++) {
      for (let sz = -halfW; sz <= halfW; sz++) {
        // Foundation pillars down to terrain
        for (let py = baseY - 1; py >= baseY - 12; py--) {
          const existing = getWorldBlock(originX + sx, py, originZ + sz);
          if (existing === BLOCK.AIR || existing === BLOCK.WATER || existing === BLOCK.LEAVES) {
            setWorldBlock(originX + sx, py, originZ + sz, BLOCK.RED_STRUCTURE);
          } else {
            break;
          }
        }
        // Solid Red Box volume
        for (let by = 0; by < boxHeight; by++) {
          setWorldBlock(originX + sx, baseY + by, originZ + sz, BLOCK.RED_STRUCTURE);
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

      // State flag: "dirty" means data changed and needs mesh + collider rebuild;
      // "clean" means mesh & colliders are up-to-date and no reload is required.
      this.state = "dirty";
      this.mesh = null;
      this.waterMesh = null;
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
      if (worldY < MIN_Y) return BLOCK.AIR; // Open Void below -64
      const yIndex = worldY - MIN_Y;
      if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE || yIndex < 0 || yIndex >= TOTAL_HEIGHT) {
        return BLOCK.AIR;
      }
      return this.blocks[this._index(lx, worldY, lz)];
    }

    setBlock(lx, worldY, lz, blockId) {
      const yIndex = worldY - MIN_Y;
      // Top 120 blocks (yIndex >= TERRAIN_HEIGHT) remain guaranteed AIR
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
  // 6. SEPARATE SINGLE-CHUNK GENERATOR FUNCTION
  // ===========================================================================
  function generateSingleChunk(chunkX, chunkZ, noise) {
    const chunk = new ChunkData(chunkX, chunkZ);
    const worldStartX = chunkX * CHUNK_SIZE;
    const worldStartZ = chunkZ * CHUNK_SIZE;
    const surfaceMap = new Int16Array(CHUNK_SIZE * CHUNK_SIZE);

    // Pass 1: Bedrock, Void Rifts, Deepslate/Stone/Ores, Caves, Water & Top 120 Air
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
        const voidRift = noise.perlin2D(wx * 0.075 - 88, wz * 0.075 + 44);
        const isVoidHole = voidRift > 0.72;

        for (let yIndex = 0; yIndex < TERRAIN_HEIGHT; yIndex++) {
          const worldY = MIN_Y + yIndex;
          const white3D = noise.whiteNoise3D(wx, worldY, wz, 42);
          const idx = (yIndex * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;

          // Bedrock (-64 to -60) with Void Rifts
          if (worldY === MIN_Y || (worldY <= MIN_Y + 4 && white3D < (MIN_Y + 5 - worldY) * 0.22)) {
            chunk.blocks[idx] = isVoidHole ? BLOCK.AIR : BLOCK.BEDROCK;
            continue;
          }

          // 3D Perlin Caves
          if (worldY < surfaceY - 2 && worldY > MIN_Y + 4) {
            const caveA = noise.perlin3D(wx * 0.065, worldY * 0.085, wz * 0.065);
            const caveB = noise.perlin3D(wx * 0.12 + 50, worldY * 0.12, wz * 0.12 - 50);
            if (caveA > 0.48 && Math.abs(caveB) < 0.25) {
              chunk.blocks[idx] = BLOCK.AIR;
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
              chunk.blocks[idx] = BLOCK.GRASS;
            }
            continue;
          }

          // Subsoil
          if (worldY >= surfaceY - soilDepth && surfaceY < 74) {
            chunk.blocks[idx] = surfaceY <= SEA_LEVEL + 2 ? BLOCK.SAND : BLOCK.DIRT;
            continue;
          }

          // Deepslate (Y < 0) vs Stone (Y >= 0) + Ores
          const transitionJitter = Math.round((white3D - 0.5) * 6);
          if (worldY < transitionJitter) {
            if (worldY < -36 && white3D > 0.986) {
              chunk.blocks[idx] = BLOCK.DIAMOND_ORE;
            } else if (white3D > 0.972) {
              chunk.blocks[idx] = BLOCK.IRON_ORE;
            } else {
              chunk.blocks[idx] = BLOCK.DEEPSLATE;
            }
          } else {
            if (white3D > 0.968) {
              chunk.blocks[idx] = BLOCK.COAL_ORE;
            } else if (worldY < 45 && white3D < 0.018) {
              chunk.blocks[idx] = BLOCK.IRON_ORE;
            } else {
              chunk.blocks[idx] = BLOCK.STONE;
            }
          }
        }

        // Top 120 blocks guaranteed AIR
        for (let yIndex = TERRAIN_HEIGHT; yIndex < TOTAL_HEIGHT; yIndex++) {
          chunk.blocks[(yIndex * CHUNK_SIZE + lz) * CHUNK_SIZE + lx] = BLOCK.AIR;
        }
      }
    }

    // Pass 2: Trees (Wood + Leaves) on Grass
    for (let lx = 2; lx <= CHUNK_SIZE - 3; lx++) {
      for (let lz = 2; lz <= CHUNK_SIZE - 3; lz++) {
        const wx = worldStartX + lx;
        const wz = worldStartZ + lz;
        const surfaceY = surfaceMap[lz * CHUNK_SIZE + lx];
        if (chunk.getBlock(lx, surfaceY, lz) !== BLOCK.GRASS) continue;

        const forestDensity = noise.perlin2D(wx * 0.04 + 200, wz * 0.04 - 200);
        const treeChance = forestDensity > 0.0 ? 0.045 : 0.012;
        if (noise.whiteNoise2D(wx, wz, 555) < treeChance) {
          const trunkHeight = 4 + Math.floor(noise.whiteNoise2D(wx, wz, 777) * 3);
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
                  chunk.setBlock(lx + dx, ly, lz + dz, BLOCK.LEAVES);
                }
              }
            }
          }

          for (let ty = 1; ty <= trunkHeight; ty++) {
            chunk.setBlock(lx, surfaceY + ty, lz, BLOCK.WOOD);
          }
        }
      }
    }

    chunk.markDirty();
    return chunk;
  }

  // ===========================================================================
  // 7. FACE-CULLED CHUNK MESHER + SHADOW CHECKER + COLLIDER SYNC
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
  // 8. CHUNK GROUP & PROCEDURAL PLAYER-PROXIMITY CHUNK MANAGER
  // ===========================================================================
  class ChunkManager {
    constructor(options = {}) {
      this.seed = options.seed || 2026;
      this.noise = new NoiseEngine(this.seed);
      this.structureRegistry = new StructureRegistry();
      this.chunks = new Map();             // key: "cx,cz" -> ChunkData
      this.evaluatedGroups = new Set();    // Tracks 3x3 chunk-group structure rolls
      this.scene = options.scene || null;
      this.worldGroup = typeof THREE !== "undefined" ? new THREE.Group() : null;

      if (this.scene && this.worldGroup) {
        this.scene.add(this.worldGroup);
      }

      // Initialize global player coordinates if not yet set by main script.js
      if (typeof global.player_x !== "number") global.player_x = 0;
      if (typeof global.player_y !== "number") global.player_y = 64;
      if (typeof global.player_z !== "number") global.player_z = 0;
    }

    async init(scene = null) {
      if (scene && !this.scene) {
        this.scene = scene;
        if (this.worldGroup) this.scene.add(this.worldGroup);
      }
      await this.structureRegistry.loadManifest("Structures/manifest.json");
      this.updateAroundPlayer();
      return this;
    }

    // Reads render distance from localStorage (clamped between 1 and 12 chunks)
    getRenderDistance() {
      const raw =
        localStorage.getItem("renderDistance") ||
        localStorage.getItem("pickaxebuild_render_distance") ||
        localStorage.getItem("render_distance");
      const parsed = parseInt(raw, 10);
      if (!Number.isFinite(parsed) || parsed < 1) return 2; // Default 2 => 5x5 chunk grid
      return Math.min(12, parsed);
    }

    getWorldBlock(wx, worldY, wz) {
      if (worldY < MIN_Y) return BLOCK.AIR;
      const cx = Math.floor(wx / CHUNK_SIZE);
      const cz = Math.floor(wz / CHUNK_SIZE);
      const chunk = this.chunks.get(`${cx},${cz}`);
      if (!chunk) return BLOCK.AIR;
      const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
      const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
      return chunk.getBlock(lx, worldY, lz);
    }

    // Set or replace any block at world coordinates (wx, wy, wz), update collider, and mark dirty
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

      // Update global collider on window
      if (NON_SOLID_BLOCKS.has(blockId)) {
        removeBlockCollider(wx, wy, wz);
      } else {
        addBlockCollider(wx, wy, wz, blockId, key);
      }

      // Mark neighboring chunks dirty if edited on a 16x16 chunk boundary so face culling stays seamless
      if (lx === 0) this.chunks.get(`${cx - 1},${cz}`)?.markDirty();
      if (lx === CHUNK_SIZE - 1) this.chunks.get(`${cx + 1},${cz}`)?.markDirty();
      if (lz === 0) this.chunks.get(`${cx},${cz - 1}`)?.markDirty();
      if (lz === CHUNK_SIZE - 1) this.chunks.get(`${cx},${cz + 1}`)?.markDirty();

      if (autoRebuild) {
        this.rebuildDirtyChunks();
      }
      return true;
    }

    // Remove block & its collider from any part of a chunk
    removeBlockAt(wx, wy, wz, autoRebuild = true) {
      return this.setBlockAt(wx, wy, wz, BLOCK.AIR, autoRebuild);
    }

    // Separate Chunk-Group Function: evaluates 3x3 chunk neighborhood & 0.05% structure spawn
    generateChunkGroup(centerChunkX, centerChunkZ, forceStructure = false) {
      const groupChunks = [];

      // 1. Ensure all 3x3 chunks exist around (centerChunkX, centerChunkZ)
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

      // 2. Roll 0.05% chance once per 3x3 chunk-group anchor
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
            if (b !== BLOCK.AIR && b !== BLOCK.WATER && b !== BLOCK.LEAVES && b !== BLOCK.WOOD) {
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

    // Procedurally load chunks within `renderDistance` around (window.player_x, window.player_z)
    // and unload out-of-range chunks + their colliders
    updateAroundPlayer() {
      const px = Number(global.player_x) || 0;
      const pz = Number(global.player_z) || 0;
      const renderDistance = this.getRenderDistance();

      const playerChunkX = Math.floor(px / CHUNK_SIZE);
      const playerChunkZ = Math.floor(pz / CHUNK_SIZE);

      const neededKeys = new Set();

      // Generate chunk groups covering the player's render distance
      for (let dx = -renderDistance; dx <= renderDistance; dx++) {
        for (let dz = -renderDistance; dz <= renderDistance; dz++) {
          const cx = playerChunkX + dx;
          const cz = playerChunkZ + dz;
          neededKeys.add(`${cx},${cz}`);

          if (!this.chunks.has(`${cx},${cz}`)) {
            this.generateChunkGroup(cx, cz, false);
          }
        }
      }

      // Unload chunks outside renderDistance + 1 buffer & remove their colliders
      for (const [key, chunk] of this.chunks.entries()) {
        const distX = Math.abs(chunk.chunkX - playerChunkX);
        const distZ = Math.abs(chunk.chunkZ - playerChunkZ);
        if (distX > renderDistance + 1 || distZ > renderDistance + 1) {
          this.unloadChunk(key);
        }
      }

      // Only build meshes & colliders for chunks marked "dirty" (skip "clean" chunks!)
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
      }

      removeChunkColliders(key);
      this.chunks.delete(key);
    }

    // Rebuilds ONLY chunks marked `state === "dirty"`, then marks them `"clean"`
    rebuildDirtyChunks() {
      for (const chunk of this.chunks.values()) {
        if (!chunk.isDirty()) continue;
        this._buildChunkMeshAndColliders(chunk);
        chunk.markClean();
      }
    }

    _buildChunkMeshAndColliders(chunk) {
      // Clear old colliders for this chunk before regenerating exposed surface colliders
      removeChunkColliders(chunk.key);

      const startX = chunk.chunkX * CHUNK_SIZE;
      const startZ = chunk.chunkZ * CHUNK_SIZE;

      // Precompute vertical shadow column (checks solid overhead blocks & air directly below)
      const shadowGrid = new Float32Array(CHUNK_SIZE * TERRAIN_HEIGHT * CHUNK_SIZE);
      const sIdx = (lx, wy, lz) => ((wy - MIN_Y) * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;

      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        for (let lz = 0; lz < CHUNK_SIZE; lz++) {
          const wx = startX + lx;
          const wz = startZ + lz;
          let currentShadow = 0.0;

          for (let wy = TERRAIN_MAX_Y; wy >= MIN_Y; wy--) {
            const block = chunk.getBlock(lx, wy, lz);
            const blockBelow = chunk.getBlock(lx, wy - 1, lz);
            shadowGrid[sIdx(lx, wy, lz)] = currentShadow;

            if (block !== BLOCK.AIR && block !== BLOCK.WATER) {
              const hasAirBelow = blockBelow === BLOCK.AIR || blockBelow === BLOCK.WATER;
              const strength = block === BLOCK.LEAVES ? 0.24 : 0.36;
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
      const tmpColor = typeof THREE !== "undefined" ? new THREE.Color() : null;

      const shouldRenderFace = (blockId, neighborId) => {
        if (neighborId === BLOCK.AIR) return true;
        if (blockId === BLOCK.WATER) return neighborId === BLOCK.AIR;
        if (neighborId === BLOCK.WATER) return true;
        if (blockId === BLOCK.LEAVES && neighborId === BLOCK.LEAVES) return false;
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
            const targetBuf = isWater ? waterBuf : opaqueBuf;
            const baseHex = BLOCK_COLORS[blockId] || 0xffffff;
            let hasExposedFace = false;

            for (let f = 0; f < 6; f++) {
              const face = CUBE_FACES[f];
              const nx = wx + face.dir[0];
              const ny = wy + face.dir[1];
              const nz = wz + face.dir[2];

              const neighborId =
                ny < MIN_Y || ny >= MIN_Y + TERRAIN_HEIGHT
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
              const shadowFactor = Math.max(0.28, (1.0 - skyShadow) * undersideBoost);
              const finalLight = Math.min(1.15, face.shade * shadowFactor);

              tmpColor.setHex(baseHex).multiplyScalar(finalLight);
              const vertStart = targetBuf.pos.length / 3;

              for (let c = 0; c < 4; c++) {
                const corner = face.corners[c];
                targetBuf.pos.push(
                  wx + corner[0],
                  wy + corner[1] - (isWater && corner[1] === 1 ? 0.12 : 0),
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

            // Push AABB collider to window.WORLD_COLLIDERS for exposed solid blocks
            if (hasExposedFace && !NON_SOLID_BLOCKS.has(blockId)) {
              addBlockCollider(wx, wy, wz, blockId, chunk.key);
            }
          }
        }
      }

      // Build Three.js meshes if a scene/worldGroup is attached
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

        const createMesh = (buf, transparent, opacity) => {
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
            side: transparent ? THREE.DoubleSide : THREE.FrontSide
          });
          const m = new THREE.Mesh(geo, mat);
          this.worldGroup.add(m);
          return m;
        };

        chunk.mesh = createMesh(opaqueBuf, false, 1.0);
        chunk.waterMesh = createMesh(waterBuf, true, 0.74);
      }
    }
  }

  // ===========================================================================
  // 9. EXPORT TO WINDOW OBJECT
  // ===========================================================================
  const defaultChunkManager = new ChunkManager();

  global.BLOCK_TYPES = BLOCK;
  global.NoiseEngine = NoiseEngine;
  global.ChunkData = ChunkData;
  global.ChunkManager = ChunkManager;
  global.CHUNK_MANAGER = defaultChunkManager;

  // Separate public functions for single chunk, chunk group, block editing & collider removal
  global.generateSingleChunk = generateSingleChunk;
  global.generateChunkGroup = (cx, cz, forceStructure = false) =>
    defaultChunkManager.generateChunkGroup(cx, cz, forceStructure);
  global.updateChunksAroundPlayer = () => defaultChunkManager.updateAroundPlayer();
  global.setBlockAt = (wx, wy, wz, blockId, autoRebuild = true) =>
    defaultChunkManager.setBlockAt(wx, wy, wz, blockId, autoRebuild);
  global.removeBlockAt = (wx, wy, wz, autoRebuild = true) =>
    defaultChunkManager.removeBlockAt(wx, wy, wz, autoRebuild);
  global.removeBlockCollider = removeBlockCollider;
  global.addBlockCollider = addBlockCollider;
})(window);
