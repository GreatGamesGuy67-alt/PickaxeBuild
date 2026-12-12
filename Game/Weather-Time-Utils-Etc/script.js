/**
 * script.js — PickaxeBuild Main Game Loop, Physics, Renderer & Controls Connector
 *
 * Connects:
 *  - Three.js r128 WebGLRenderer, Scene, Sky/Fog & Lighting
 *  - `player.js` (`window.PLAYER`, `window.PLAYER_CAMERA`, `player.collider`)
 *  - `ChunkGen.js` (`window.CHUNK_MANAGER`, `window.WORLD_COLLIDERS`, `window.removeBlockAt`, `window.setBlockAt`)
 *  - `blocks.json` tool mining speeds (`window.getBlockBreakTimeSeconds`, `window.isBlockBreakable`)
 *  - `Minecraft.html` HUD (`window.setPlayerHealth`, `window.setPlayerHunger`)
 *
 * Controls:
 *  - WASD: Move forward / left / back / right
 *  - Arrow Keys + Mouse (Pointer Lock): Look around (yaw / pitch)
 *  - Space: Jump (or swim upward in water/lava)
 *  - C: Crouch / Sneak (lowers collider & eye height, prevents walking off block ledges)
 *  - E: Interact (trigger nearby interactable blocks/entities or custom interact hook)
 *  - Left-Click or L: Mine / Break targeted block (progressive break time via blocks.json)
 *  - Right-Click or R: Place block / Secondary use
 *  - Keys 1–9 & Mouse Wheel: Select hotbar slot
 */

(function (global) {
  "use strict";

  // ===========================================================================
  // 1. CONSTANTS & INPUT STATE
  // ===========================================================================
  const PHYSICS = Object.freeze({
    gravity: 28.0,
    jumpVelocity: 8.8,
    walkSpeed: 4.5,
    sprintSpeed: 6.4,
    crouchSpeed: 1.8,
    swimSpeed: 3.1,
    terminalVelocity: 52.0,
    reachDistance: 5.5,
    playerStepEpsilon: 0.001
  });

  const keys = Object.create(null);
  const actions = {
    primaryHold: false,      // Mouse Left OR Key 'L'
    mouseLeftDown: false,
    keyLDown: false
  };

  let renderer = null;
  let scene = null;
  let camera = null;
  let player = null;
  let targetHighlightMesh = null;
  let crackIndicatorMesh = null;
  let animationFrameId = null;
  let isRunning = false;
  let lastFrameTime = performance.now();

  // Mining & Hotbar State
  let selectedSlot = 0;
  let currentToolId = "hand";
  const hotbarItems = [
    { id: "diamond_tipped_drill", type: "tool", label: "Drill" },
    { id: "iron_pickaxe", type: "tool", label: "Pickaxe" },
    { id: "iron_axe", type: "tool", label: "Axe" },
    { id: "iron_shovel", type: "tool", label: "Shovel" },
    { id: "stone", type: "block", blockId: 3, label: "Stone" },
    { id: "turf", type: "block", blockId: 5, label: "Turf" },
    { id: "oak-wood", type: "block", blockId: 17, label: "Oak" },
    { id: "cherry-wood", type: "block", blockId: 15, label: "Cherry" },
    { id: "torch", type: "block", blockId: 6, label: "Soil" }
  ];

  const miningState = {
    active: false,
    targetKey: null,
    wx: 0,
    wy: 0,
    wz: 0,
    blockId: 0,
    progressSeconds: 0,
    requiredSeconds: 0
  };

  let lavaDamageTimer = 0;
  let hungerDrainTimer = 0;

  // ===========================================================================
  // 2. VOXEL RAYCASTER (DDA / STEPPED TARGETING FOR SOLID BLOCKS)
  // ===========================================================================
  function getLookDirection(yaw, pitch) {
    const cosPitch = Math.cos(pitch);
    return {
      x: -Math.sin(yaw) * cosPitch,
      y: Math.sin(pitch),
      z: -Math.cos(yaw) * cosPitch
    };
  }

  function raycastTargetBlock(origin, dir, maxDist = PHYSICS.reachDistance) {
    if (!global.CHUNK_MANAGER) return null;

    // Fast 3D DDA Voxel Traversal
    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);

    const stepX = dir.x > 0 ? 1 : dir.x < 0 ? -1 : 0;
    const stepY = dir.y > 0 ? 1 : dir.y < 0 ? -1 : 0;
    const stepZ = dir.z > 0 ? 1 : dir.z < 0 ? -1 : 0;

    const tDeltaX = stepX !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const tDeltaY = stepY !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dir.z) : Infinity;

    let tMaxX =
      stepX > 0
        ? (x + 1 - origin.x) * tDeltaX
        : stepX < 0
        ? (origin.x - x) * tDeltaX
        : Infinity;
    let tMaxY =
      stepY > 0
        ? (y + 1 - origin.y) * tDeltaY
        : stepY < 0
        ? (origin.y - y) * tDeltaY
        : Infinity;
    let tMaxZ =
      stepZ > 0
        ? (z + 1 - origin.z) * tDeltaZ
        : stepZ < 0
        ? (origin.z - z) * tDeltaZ
        : Infinity;

    let normal = { x: 0, y: 0, z: 0 };
    let distance = 0;

    for (let i = 0; i < 64; i++) {
      if (distance > maxDist) break;

      const blockId = global.CHUNK_MANAGER.getWorldBlock(x, y, z);
      const BLOCK = global.BLOCK || { AIR: 0, WATER: 7, DEADLY_LAVA: 26 };

      // Ignore air, water, and deadly-lava so player targets solid blocks
      if (blockId !== BLOCK.AIR && blockId !== BLOCK.WATER && blockId !== BLOCK.DEADLY_LAVA) {
        return {
          wx: x,
          wy: y,
          wz: z,
          blockId,
          normal,
          distance
        };
      }

      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) {
          distance = tMaxX;
          x += stepX;
          tMaxX += tDeltaX;
          normal = { x: -stepX, y: 0, z: 0 };
        } else {
          distance = tMaxZ;
          z += stepZ;
          tMaxZ += tDeltaZ;
          normal = { x: 0, y: 0, z: -stepZ };
        }
      } else {
        if (tMaxY < tMaxZ) {
          distance = tMaxY;
          y += stepY;
          tMaxY += tDeltaY;
          normal = { x: 0, y: -stepY, z: 0 };
        } else {
          distance = tMaxZ;
          z += stepZ;
          tMaxZ += tDeltaZ;
          normal = { x: 0, y: 0, z: -stepZ };
        }
      }
    }

    return null;
  }

  // ===========================================================================
  // 3. AABB COLLISION RESOLUTION AGAINST `window.WORLD_COLLIDERS`
  // ===========================================================================
  function resolvePlayerCollisions(dt) {
    if (!player) return;
    const colliders = global.WORLD_COLLIDERS || [];

    // Helper: test if player's collider overlaps any world collider
    const checkOverlap = () => {
      for (let i = 0; i < colliders.length; i++) {
        if (player.collider.intersectsAABB(colliders[i])) {
          return colliders[i];
        }
      }
      return null;
    };

    // --- X Axis Movement ---
    if (player.velocity.x !== 0) {
      const prevX = player.position.x;
      player.setPosition(prevX + player.velocity.x * dt, player.position.y, player.position.z);

      const hitX = checkOverlap();
      if (hitX) {
        if (player.velocity.x > 0) {
          player.position.x = hitX.minX - player.dimensions.colliderWidth * 0.5 - PHYSICS.playerStepEpsilon;
        } else {
          player.position.x = hitX.maxX + player.dimensions.colliderWidth * 0.5 + PHYSICS.playerStepEpsilon;
        }
        player.velocity.x = 0;
        player.syncBounds();
      } else if (player.isSneaking && player.onGround) {
        // Prevent sneaking player from walking off ledges on X
        player.setPosition(player.position.x, player.position.y - 0.6, player.position.z);
        const groundStillBelow = checkOverlap();
        player.setPosition(player.position.x, player.position.y + 0.6, player.position.z);
        if (!groundStillBelow) {
          player.setPosition(prevX, player.position.y, player.position.z);
          player.velocity.x = 0;
        }
      }
    }

    // --- Z Axis Movement ---
    if (player.velocity.z !== 0) {
      const prevZ = player.position.z;
      player.setPosition(player.position.x, player.position.y, prevZ + player.velocity.z * dt);

      const hitZ = checkOverlap();
      if (hitZ) {
        if (player.velocity.z > 0) {
          player.position.z = hitZ.minZ - player.dimensions.colliderDepth * 0.5 - PHYSICS.playerStepEpsilon;
        } else {
          player.position.z = hitZ.maxZ + player.dimensions.colliderDepth * 0.5 + PHYSICS.playerStepEpsilon;
        }
        player.velocity.z = 0;
        player.syncBounds();
      } else if (player.isSneaking && player.onGround) {
        // Prevent sneaking player from walking off ledges on Z
        player.setPosition(player.position.x, player.position.y - 0.6, player.position.z);
        const groundStillBelow = checkOverlap();
        player.setPosition(player.position.x, player.position.y + 0.6, player.position.z);
        if (!groundStillBelow) {
          player.setPosition(player.position.x, player.position.y, prevZ);
          player.velocity.z = 0;
        }
      }
    }

    // --- Y Axis Movement (Gravity & Grounding) ---
    player.onGround = false;
    if (player.velocity.y !== 0) {
      player.setPosition(player.position.x, player.position.y + player.velocity.y * dt, player.position.z);

      const hitY = checkOverlap();
      if (hitY) {
        if (player.velocity.y < 0) {
          player.position.y = hitY.maxY + PHYSICS.playerStepEpsilon;
          player.onGround = true;
        } else if (player.velocity.y > 0) {
          player.position.y = hitY.minY - player.getCurrentHeight() - PHYSICS.playerStepEpsilon;
        }
        player.velocity.y = 0;
        player.syncBounds();
      }
    }
  }

  // ===========================================================================
  // 4. ACTIONS: INTERACT (E), MINE (LEFT-CLICK / L), PLACE (RIGHT-CLICK / R)
  // ===========================================================================
  function triggerInteract() {
    if (!player || !camera) return;
    const eye = player.getEyePosition();
    const dir = getLookDirection(player.rotation.yaw, player.rotation.pitch);
    const hit = raycastTargetBlock(eye, dir, PHYSICS.reachDistance);

    // Emit custom event so external scripts/blocks/entities can react to E
    const detail = {
      player,
      target: hit,
      position: { ...player.position }
    };
    global.dispatchEvent(new CustomEvent("pickaxebuild:interact", { detail }));

    if (typeof global.onPlayerInteract === "function") {
      global.onPlayerInteract(detail);
    }

    if (hit) {
      const blockName =
        global.CHUNK_MANAGER?.getWorldBlockName(hit.wx, hit.wy, hit.wz) || `block_${hit.blockId}`;
      console.log(`[Interact E] Interacted with ${blockName} at (${hit.wx}, ${hit.wy}, ${hit.wz})`);
    } else {
      console.log("[Interact E] Nothing in reach to interact with.");
    }
  }

  function triggerSecondaryAction() {
    if (!player || !camera || !global.CHUNK_MANAGER) return;
    const eye = player.getEyePosition();
    const dir = getLookDirection(player.rotation.yaw, player.rotation.pitch);
    const hit = raycastTargetBlock(eye, dir, PHYSICS.reachDistance);

    if (!hit) return;

    const activeItem = hotbarItems[selectedSlot];
    if (!activeItem || activeItem.type !== "block") {
      // Allow custom right-click tool action if holding a non-block item
      global.dispatchEvent(
        new CustomEvent("pickaxebuild:secondaryAction", { detail: { player, target: hit, item: activeItem } })
      );
      return;
    }

    const placeX = hit.wx + hit.normal.x;
    const placeY = hit.wy + hit.normal.y;
    const placeZ = hit.wz + hit.normal.z;

    // Prevent placing a block inside the player's own collider
    const candidateBox = {
      minX: placeX,
      minY: placeY,
      minZ: placeZ,
      maxX: placeX + 1,
      maxY: placeY + 1,
      maxZ: placeZ + 1
    };
    if (player.collider.intersectsAABB(candidateBox)) {
      return;
    }

    global.setBlockAt(placeX, placeY, placeZ, activeItem.blockId, true);
  }

  function updateMining(dt) {
    if (!player || !global.CHUNK_MANAGER) return;

    const isMiningHeld = actions.mouseLeftDown || actions.keyLDown;
    const eye = player.getEyePosition();
    const dir = getLookDirection(player.rotation.yaw, player.rotation.pitch);
    const hit = raycastTargetBlock(eye, dir, PHYSICS.reachDistance);

    // Update target wireframe highlight
    if (targetHighlightMesh) {
      if (hit) {
        targetHighlightMesh.visible = true;
        targetHighlightMesh.position.set(hit.wx + 0.5, hit.wy + 0.5, hit.wz + 0.5);
      } else {
        targetHighlightMesh.visible = false;
      }
    }

    if (!isMiningHeld || !hit) {
      miningState.active = false;
      miningState.targetKey = null;
      miningState.progressSeconds = 0;
      if (crackIndicatorMesh) crackIndicatorMesh.visible = false;
      return;
    }

    // Check if block is breakable (blocks.json -> deadly-lava is false)
    if (typeof global.isBlockBreakable === "function" && !global.isBlockBreakable(hit.blockId)) {
      miningState.active = false;
      if (crackIndicatorMesh) crackIndicatorMesh.visible = false;
      return;
    }

    const key = `${hit.wx},${hit.wy},${hit.wz}`;
    if (!miningState.active || miningState.targetKey !== key) {
      const activeItem = hotbarItems[selectedSlot];
      currentToolId = activeItem && activeItem.type === "tool" ? activeItem.id : "hand";

      const breakDuration =
        typeof global.getBlockBreakTimeSeconds === "function"
          ? global.getBlockBreakTimeSeconds(hit.blockId, currentToolId)
          : 0.75;

      if (!isFinite(breakDuration) || breakDuration < 0) {
        miningState.active = false;
        return;
      }

      miningState.active = true;
      miningState.targetKey = key;
      miningState.wx = hit.wx;
      miningState.wy = hit.wy;
      miningState.wz = hit.wz;
      miningState.blockId = hit.blockId;
      miningState.progressSeconds = 0;
      miningState.requiredSeconds = Math.max(0.05, breakDuration);
    }

    miningState.progressSeconds += dt;
    const ratio = Math.min(1, miningState.progressSeconds / miningState.requiredSeconds);

    // Visual break progress box scaling
    if (crackIndicatorMesh) {
      crackIndicatorMesh.visible = true;
      crackIndicatorMesh.position.set(hit.wx + 0.5, hit.wy + 0.5, hit.wz + 0.5);
      const s = 1.004 * (0.25 + 0.75 * ratio);
      crackIndicatorMesh.scale.set(s, s, s);
    }

    if (miningState.progressSeconds >= miningState.requiredSeconds) {
      global.removeBlockAt(hit.wx, hit.wy, hit.wz, true);
      miningState.active = false;
      miningState.targetKey = null;
      miningState.progressSeconds = 0;
      if (crackIndicatorMesh) crackIndicatorMesh.visible = false;
    }
  }

  // ===========================================================================
  // 5. HOTBAR SELECTION & INPUT LISTENERS
  // ===========================================================================
  function selectHotbarSlot(index) {
    selectedSlot = ((index % 9) + 9) % 9;
    const slots = document.querySelectorAll("#hotbar .hotbar-slot");
    slots.forEach((el, idx) => {
      if (idx === selectedSlot) {
        el.classList.add("active");
      } else {
        el.classList.remove("active");
      }
    });
    // Reset current mining progress if switching tools mid-swing
    miningState.active = false;
    miningState.targetKey = null;
  }

  function setupControls(domElement) {
    // Keyboard Down
    window.addEventListener("keydown", (e) => {
      // Ignore controls while typing into menu inputs
      if (document.activeElement && ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
        return;
      }

      const code = e.code;
      keys[code] = true;

      // Prevent browser scrolling on Space and Arrow keys
      if (
        code === "Space" ||
        code === "ArrowUp" ||
        code === "ArrowDown" ||
        code === "ArrowLeft" ||
        code === "ArrowRight"
      ) {
        e.preventDefault();
      }

      // C -> Toggle / Hold Crouch
      if (code === "KeyC" && player) {
        player.setPosture({ sneaking: true, sprinting: false });
      }

      // E -> Interact
      if (code === "KeyE" && !e.repeat) {
        triggerInteract();
      }

      // L -> Left-Click / Mine
      if (code === "KeyL") {
        actions.keyLDown = true;
      }

      // R -> Right-Click / Place Block
      if (code === "KeyR" && !e.repeat) {
        triggerSecondaryAction();
      }

      // 1-9 -> Hotbar Slot Selection
      if (code.startsWith("Digit")) {
        const num = parseInt(code.replace("Digit", ""), 10);
        if (num >= 1 && num <= 9) {
          selectHotbarSlot(num - 1);
        }
      }
    });

    // Keyboard Up
    window.addEventListener("keyup", (e) => {
      const code = e.code;
      keys[code] = false;

      if (code === "KeyC" && player) {
        player.setPosture({ sneaking: false });
      }
      if (code === "KeyL") {
        actions.keyLDown = false;
      }
    });

    // Mouse Clicks (Left-Click = Mine, Right-Click = Place/Secondary)
    domElement.addEventListener("mousedown", (e) => {
      if (document.pointerLockElement !== domElement && domElement.requestPointerLock) {
        domElement.requestPointerLock();
      }
      if (e.button === 0) {
        actions.mouseLeftDown = true;
      } else if (e.button === 2) {
        triggerSecondaryAction();
      }
    });

    window.addEventListener("mouseup", (e) => {
      if (e.button === 0) {
        actions.mouseLeftDown = false;
      }
    });

    // Disable right-click context menu on the game canvas
    domElement.addEventListener("contextmenu", (e) => e.preventDefault());

    // Mouse Look when Pointer Locked
    window.addEventListener("mousemove", (e) => {
      if (!player || document.pointerLockElement !== domElement) return;
      const sensitivity = 0.0022;
      player.setRotation(
        player.rotation.yaw - e.movementX * sensitivity,
        player.rotation.pitch - e.movementY * sensitivity
      );
    });

    // Mouse Wheel Hotbar Scroll
    window.addEventListener(
      "wheel",
      (e) => {
        if (!isRunning) return;
        if (e.deltaY > 0) {
          selectHotbarSlot(selectedSlot + 1);
        } else if (e.deltaY < 0) {
          selectHotbarSlot(selectedSlot - 1);
        }
      },
      { passive: true }
    );

    // Window Resize
    window.addEventListener("resize", () => {
      if (!renderer || !camera) return;
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  // ===========================================================================
  // 6. PER-FRAME PLAYER MOVEMENT, ARROW KEY LOOK & SURVIVAL UPDATE
  // ===========================================================================
  function updatePlayer(dt) {
    if (!player) return;

    // 1. Arrow Keys Camera Look (Yaw & Pitch)
    const lookSpeed = 2.1; // radians/sec
    let dYaw = 0;
    let dPitch = 0;
    if (keys["ArrowLeft"]) dYaw += lookSpeed * dt;
    if (keys["ArrowRight"]) dYaw -= lookSpeed * dt;
    if (keys["ArrowUp"]) dPitch += lookSpeed * dt;
    if (keys["ArrowDown"]) dPitch -= lookSpeed * dt;

    if (dYaw !== 0 || dPitch !== 0) {
      player.setRotation(player.rotation.yaw + dYaw, player.rotation.pitch + dPitch);
    }

    // 2. Check Liquid Hazards (Water / Deadly Lava)
    const feetX = Math.floor(player.position.x);
    const feetY = Math.floor(player.position.y + 0.1);
    const feetZ = Math.floor(player.position.z);
    if (global.CHUNK_MANAGER) {
      const blockAtFeet = global.CHUNK_MANAGER.getWorldBlock(feetX, feetY, feetZ);
      const BLOCK = global.BLOCK || { WATER: 7, DEADLY_LAVA: 26 };
      player.inWater = blockAtFeet === BLOCK.WATER;
      player.inDeadlyLava =
        blockAtFeet === BLOCK.DEADLY_LAVA ||
        (typeof global.isDeadlyLavaAt === "function" && global.isDeadlyLavaAt(feetX, feetY, feetZ));
    }

    // 3. WASD Movement Input Relative to Player Yaw
    let moveForward = 0;
    let moveStrafe = 0;
    if (keys["KeyW"]) moveForward += 1;
    if (keys["KeyS"]) moveForward -= 1;
    if (keys["KeyD"]) moveStrafe += 1;
    if (keys["KeyA"]) moveStrafe -= 1;

    const inputLen = Math.hypot(moveForward, moveStrafe);
    if (inputLen > 0) {
      moveForward /= inputLen;
      moveStrafe /= inputLen;
    }

    const sinY = Math.sin(player.rotation.yaw);
    const cosY = Math.cos(player.rotation.yaw);

    // Forward vector in Three.js (-sinY, -cosY), Right vector (cosY, -sinY)
    const wishX = -sinY * moveForward + cosY * moveStrafe;
    const wishZ = -cosY * moveForward - sinY * moveStrafe;

    let speed = PHYSICS.walkSpeed;
    if (player.isSneaking) {
      speed = PHYSICS.crouchSpeed;
    } else if (player.inWater || player.inDeadlyLava) {
      speed = PHYSICS.swimSpeed;
    } else if ((keys["ShiftLeft"] || keys["ShiftRight"]) && moveForward > 0) {
      speed = PHYSICS.sprintSpeed;
      player.isSprinting = true;
    } else {
      player.isSprinting = false;
    }

    player.velocity.x = wishX * speed;
    player.velocity.z = wishZ * speed;

    // 4. Space Bar Jump / Swim
    if (keys["Space"]) {
      if (player.onGround) {
        player.velocity.y = PHYSICS.jumpVelocity;
        player.onGround = false;
      } else if (player.inWater || player.inDeadlyLava) {
        player.velocity.y = PHYSICS.swimSpeed;
      }
    }

    // 5. Gravity
    const gravityScale = player.inWater || player.inDeadlyLava ? 0.35 : 1.0;
    player.velocity.y = Math.max(
      -PHYSICS.terminalVelocity,
      player.velocity.y - PHYSICS.gravity * gravityScale * dt
    );

    // 6. Resolve Collisions & Update Bounds
    resolvePlayerCollisions(dt);

    // 7. Deadly Lava & Hunger Tick
    if (player.inDeadlyLava) {
      lavaDamageTimer += dt;
      if (lavaDamageTimer >= 0.35) {
        lavaDamageTimer = 0;
        player.health = Math.max(0, player.health - 4);
        if (typeof global.setPlayerHealth === "function") {
          global.setPlayerHealth(player.health);
        }
      }
    } else {
      lavaDamageTimer = 0;
    }

    if (inputLen > 0) {
      hungerDrainTimer += dt * (player.isSprinting ? 2.2 : 0.6);
      if (hungerDrainTimer >= 25.0) {
        hungerDrainTimer = 0;
        player.hunger = Math.max(0, player.hunger - 1);
        if (typeof global.setPlayerHunger === "function") {
          global.setPlayerHunger(player.hunger);
        }
      }
    }
  }

  // ===========================================================================
  // 7. SCENE INITIALIZATION & MAIN RENDER LOOP
  // ===========================================================================
  function findSafeSpawnHeight(wx, wz) {
    if (!global.CHUNK_MANAGER) return 72;
    const BLOCK = global.BLOCK || { AIR: 0, WATER: 7, DEADLY_LAVA: 26 };
    for (let y = 140; y >= -60; y--) {
      const b = global.CHUNK_MANAGER.getWorldBlock(Math.floor(wx), y, Math.floor(wz));
      if (b !== BLOCK.AIR && b !== BLOCK.WATER && b !== BLOCK.DEADLY_LAVA) {
        return y + 1.05;
      }
    }
    return 72;
  }

  async function startPickaxeBuildGame(config = {}) {
    const container = document.getElementById("game-container");
    if (!container) {
      console.error("[script.js] #game-container not found.");
      return;
    }

    // Clean up any previous renderer if relaunching a world
    if (animationFrameId) {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    }
    container.innerHTML = "";

    // 1. Setup Three.js Scene & Sky
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x7ec0ee);
    scene.fog = new THREE.FogExp2(0x7ec0ee, 0.0085);

    // 2. Setup WebGLRenderer with Rough Shadows Enabled
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.BasicShadowMap; // Crisp, rough voxel shadows
    container.appendChild(renderer.domElement);

    // 3. Lighting (Ambient + Directional Sun for Rough Shadows)
    const hemiLight = new THREE.HemisphereLight(0xdff2ff, 0x4d5d42, 0.72);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff6e5, 0.88);
    sunLight.position.set(60, 140, 45);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.width = 1024;
    sunLight.shadow.mapSize.height = 1024;
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 320;
    const dShadow = 65;
    sunLight.shadow.camera.left = -dShadow;
    sunLight.shadow.camera.right = dShadow;
    sunLight.shadow.camera.top = dShadow;
    sunLight.shadow.camera.bottom = -dShadow;
    scene.add(sunLight);
    scene.add(sunLight.target);

    // 4. Target Block Outline & Mining Progress Box
    const targetEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.006, 1.006, 1.006));
    targetHighlightMesh = new THREE.LineSegments(
      targetEdges,
      new THREE.LineBasicMaterial({ color: 0x000000 })
    );
    targetHighlightMesh.visible = false;
    scene.add(targetHighlightMesh);

    crackIndicatorMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        wireframe: true,
        transparent: true,
        opacity: 0.65
      })
    );
    crackIndicatorMesh.visible = false;
    scene.add(crackIndicatorMesh);

    // 5. Connect Player (`player.js`)
    player = global.PLAYER || new global.Player({ id: "player_x", isLocalPlayer: true });
    player.attachToScene(scene);
    camera = player.camera;

    // 6. Connect Chunk Generator (`ChunkGen.js`) & World Seed
    const seed = config.world?.seed ?? global.WORLD_SEED ?? 133742;
    if (global.CHUNK_MANAGER) {
      await global.CHUNK_MANAGER.init(scene, seed);
    }

    // Place player on solid ground at spawn
    const spawnY = findSafeSpawnHeight(player.position.x, player.position.z);
    player.setPosition(player.position.x, spawnY, player.position.z);
    if (global.updateChunksAroundPlayer) {
      global.updateChunksAroundPlayer();
    }

    // 7. Bind Controls & Start Render Loop
    setupControls(renderer.domElement);
    selectHotbarSlot(0);
    isRunning = true;
    lastFrameTime = performance.now();

    function animate(now) {
      if (!isRunning) return;
      animationFrameId = requestAnimationFrame(animate);

      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
      lastFrameTime = now;

      updatePlayer(dt);
      updateMining(dt);

      // Keep directional shadow frustum centered on player
      sunLight.position.set(player.position.x + 60, player.position.y + 120, player.position.z + 45);
      sunLight.target.position.set(player.position.x, player.position.y, player.position.z);

      // Stream procedural chunks around `player_x`, `player_y`, `player_z`
      if (global.updateChunksAroundPlayer) {
        global.updateChunksAroundPlayer();
      }

      renderer.render(scene, camera);
    }

    animationFrameId = requestAnimationFrame(animate);
    console.log("[script.js] PickaxeBuild main loop started.");
  }

  // Expose entry points for `Minecraft.html` & `Weather-Time-Utils-Etc/manifest.json`
  global.startPickaxeBuildGame = startPickaxeBuildGame;
  global.startMinecraftWorld = startPickaxeBuildGame;
  global.selectHotbarSlot = selectHotbarSlot;
  global.triggerInteract = triggerInteract;
})(window);
