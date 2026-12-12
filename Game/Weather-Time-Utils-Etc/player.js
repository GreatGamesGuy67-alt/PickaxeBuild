/**
 * player.js — PickaxeBuild Standalone Player Entity, Camera, Character Rig, Collider & Hitbox Module
 *
 * Defines ONLY the Player entity (`window.player_x`), its first-person PerspectiveCamera,
 * its 3D voxel character rig (arm, arm, leg, leg, head, body, hair, buttcheek1, buttcheek2),
 * its physics movement AABB collider, its multi-part hitboxes, and its rough shadow.
 * Intentionally decoupled so `script.js` can connect input, physics, and world colliders later.
 */

(function (global) {
  "use strict";

  // ===========================================================================
  // 1. DEFAULT PLAYER DIMENSIONS & RENDER LAYER CONSTANTS
  // ===========================================================================
  const PLAYER_DIMENSIONS = Object.freeze({
    // Physics movement collider (slightly narrower than 1 block so player fits through 1x2 doorways)
    colliderWidth: 0.6,
    colliderDepth: 0.6,
    standingHeight: 1.8,
    sneakingHeight: 1.5,
    swimmingHeight: 0.6,

    // Camera eye offsets from player feet (position.y)
    standingEyeHeight: 1.62,
    sneakingEyeHeight: 1.27,
    swimmingEyeHeight: 0.45,

    // Combat / Raycast hitbox dimensions
    hitboxWidth: 0.68,
    hitboxDepth: 0.68,
    headSize: 0.5,
    torsoHeight: 0.72,
    legHeight: 0.68,
    armWidth: 0.22
  });

  // Layer 0 = standard world & remote players; Layer 1 = local self-model (hidden from own camera)
  const SELF_MODEL_LAYER = 1;

  // ===========================================================================
  // 2. AXIS-ALIGNED BOUNDING BOX (AABB) COLLIDER & HITBOX PRIMITIVE
  // ===========================================================================
  class PlayerBox3D {
    constructor(minX = 0, minY = 0, minZ = 0, maxX = 0, maxY = 0, maxZ = 0, tag = "box") {
      this.tag = tag;
      this.minX = minX;
      this.minY = minY;
      this.minZ = minZ;
      this.maxX = maxX;
      this.maxY = maxY;
      this.maxZ = maxZ;
    }

    set(minX, minY, minZ, maxX, maxY, maxZ) {
      this.minX = minX;
      this.minY = minY;
      this.minZ = minZ;
      this.maxX = maxX;
      this.maxY = maxY;
      this.maxZ = maxZ;
      return this;
    }

    setFromFootAndSize(footX, footY, footZ, width, height, depth) {
      const halfW = width * 0.5;
      const halfD = depth * 0.5;
      this.minX = footX - halfW;
      this.maxX = footX + halfW;
      this.minY = footY;
      this.maxY = footY + height;
      this.minZ = footZ - halfD;
      this.maxZ = footZ + halfD;
      return this;
    }

    translate(dx, dy, dz) {
      this.minX += dx;
      this.maxX += dx;
      this.minY += dy;
      this.maxY += dy;
      this.minZ += dz;
      this.maxZ += dz;
      return this;
    }

    clone() {
      return new PlayerBox3D(this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ, this.tag);
    }

    getCenter() {
      return {
        x: (this.minX + this.maxX) * 0.5,
        y: (this.minY + this.maxY) * 0.5,
        z: (this.minZ + this.maxZ) * 0.5
      };
    }

    getSize() {
      return {
        width: this.maxX - this.minX,
        height: this.maxY - this.minY,
        depth: this.maxZ - this.minZ
      };
    }

    intersectsAABB(other) {
      if (!other) return false;
      return (
        this.minX < other.maxX &&
        this.maxX > other.minX &&
        this.minY < other.maxY &&
        this.maxY > other.minY &&
        this.minZ < other.maxZ &&
        this.maxZ > other.minZ
      );
    }

    containsPoint(px, py, pz) {
      return (
        px >= this.minX && px <= this.maxX &&
        py >= this.minY && py <= this.maxY &&
        pz >= this.minZ && pz <= this.maxZ
      );
    }

    intersectsRay(origin, dir, maxDistance = 6.0) {
      let tmin = 0;
      let tmax = maxDistance;

      const axes = [
        ["x", this.minX, this.maxX],
        ["y", this.minY, this.maxY],
        ["z", this.minZ, this.maxZ]
      ];

      for (let i = 0; i < 3; i++) {
        const [axis, minB, maxB] = axes[i];
        const o = origin[axis];
        const d = dir[axis];

        if (Math.abs(d) < 1e-8) {
          if (o < minB || o > maxB) return null;
        } else {
          const invD = 1.0 / d;
          let t1 = (minB - o) * invD;
          let t2 = (maxB - o) * invD;
          if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
          }
          if (t1 > tmin) tmin = t1;
          if (t2 < tmax) tmax = t2;
          if (tmin > tmax) return null;
        }
      }

      return {
        hit: true,
        tag: this.tag,
        distance: tmin,
        point: {
          x: origin.x + dir.x * tmin,
          y: origin.y + dir.y * tmin,
          z: origin.z + dir.z * tmin
        }
      };
    }
  }

  // ===========================================================================
  // 3. ROUGH GROUND SHADOW TEXTURE HELPER (PIXELATED BLOB SHADOW)
  // ===========================================================================
  function createRoughShadowTexture() {
    if (typeof document === "undefined" || typeof THREE === "undefined") return null;
    const size = 16;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    ctx.clearRect(0, 0, size, size);
    const half = (size - 1) * 0.5;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x - half) / half;
        const dy = (y - half) / half;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= 1.0) {
          // Quantized rough voxel-style shadow falloff
          const rawAlpha = Math.max(0, 1.0 - dist * dist);
          const quantizedAlpha = Math.round(rawAlpha * 4) / 4;
          ctx.fillStyle = `rgba(0, 0, 0, ${(quantizedAlpha * 0.48).toFixed(3)})`;
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.needsUpdate = true;
    return tex;
  }

  // ===========================================================================
  // 4. PLAYER ENTITY (CAMERA + CHARACTER PARTS + COLLIDER + HITBOXES + SHADOW)
  // ===========================================================================
  class Player {
    constructor(options = {}) {
      this.id = options.id || "player_x";
      this.name = options.name || "player_x";
      this.isLocalPlayer = options.isLocalPlayer !== undefined ? Boolean(options.isLocalPlayer) : true;

      // Feet-origin world coordinates
      this.position = {
        x: Number(options.x ?? global.player_x ?? 0),
        y: Number(options.y ?? global.player_y ?? 64),
        z: Number(options.z ?? global.player_z ?? 0)
      };

      // Linear velocity (blocks/sec)
      this.velocity = { x: 0, y: 0, z: 0 };

      // Look orientation in radians
      this.rotation = {
        yaw: Number(options.yaw ?? 0),
        pitch: Number(options.pitch ?? 0)
      };

      // Vitals & movement posture flags
      this.health = Number(options.health ?? 20);
      this.maxHealth = Number(options.maxHealth ?? 20);
      this.hunger = Number(options.hunger ?? 20);
      this.maxHunger = Number(options.maxHunger ?? 20);

      this.onGround = false;
      this.inWater = false;
      this.inDeadlyLava = false;
      this.isSneaking = false;
      this.isSprinting = false;
      this.isSwimming = false;
      this.isFlying = Boolean(options.isFlying ?? false);

      // Dimensions
      this.dimensions = { ...PLAYER_DIMENSIONS, ...(options.dimensions || {}) };

      // 1) First-Person Camera (Player cannot see own body via render layers)
      this.camera = null;
      if (typeof THREE !== "undefined") {
        const aspect =
          typeof window !== "undefined" && window.innerHeight > 0
            ? window.innerWidth / window.innerHeight
            : 16 / 9;
        this.camera = new THREE.PerspectiveCamera(
          Number(options.fov ?? 75),
          aspect,
          0.08,
          1000
        );
        this.camera.rotation.order = "YXZ";
        // Camera sees layer 0 (world & other entities), NOT layer 1 (self-model)
        this.camera.layers.enable(0);
        this.camera.layers.disable(SELF_MODEL_LAYER);
      }

      // 2) Physics Movement Collider (used for world block collision resolution)
      this.collider = new PlayerBox3D(0, 0, 0, 0, 0, 0, "player_collider");

      // 3) Multi-Part Hitboxes matching all body parts
      this.hitboxes = {
        full: new PlayerBox3D(0, 0, 0, 0, 0, 0, "full_body"),
        head: new PlayerBox3D(0, 0, 0, 0, 0, 0, "head"),
        hair: new PlayerBox3D(0, 0, 0, 0, 0, 0, "hair"),
        body: new PlayerBox3D(0, 0, 0, 0, 0, 0, "body"),
        leftArm: new PlayerBox3D(0, 0, 0, 0, 0, 0, "arm_left"),
        rightArm: new PlayerBox3D(0, 0, 0, 0, 0, 0, "arm_right"),
        leftLeg: new PlayerBox3D(0, 0, 0, 0, 0, 0, "leg_left"),
        rightLeg: new PlayerBox3D(0, 0, 0, 0, 0, 0, "leg_right"),
        buttcheek1: new PlayerBox3D(0, 0, 0, 0, 0, 0, "buttcheek1"),
        buttcheek2: new PlayerBox3D(0, 0, 0, 0, 0, 0, "buttcheek2")
      };

      // Damage multipliers per hitbox zone
      this.hitboxMultipliers = {
        head: 1.5,
        hair: 1.4,
        body: 1.0,
        arm_left: 0.85,
        arm_right: 0.85,
        leg_left: 0.8,
        leg_right: 0.8,
        buttcheek1: 0.9,
        buttcheek2: 0.9,
        full_body: 1.0
      };

      // 4) 3D Character Rig & Rough Shadow
      this.mesh = null;
      this.parts = null;
      this.roughShadowMesh = null;
      this.debugMesh = null;

      if (typeof THREE !== "undefined") {
        this._buildCharacterRig();
      }

      this.syncBounds();
    }

    // Builds the 3D character mesh with:
    // arm, arm, leg, leg, head, body, hair, buttcheek1, buttcheek2 + rough shadow
    _buildCharacterRig() {
      const root = new THREE.Group();
      root.name = `PlayerRig_${this.id}`;

      const materials = {
        skin: new THREE.MeshLambertMaterial({ color: 0xd9a077 }),
        hair: new THREE.MeshLambertMaterial({ color: 0x2c1b10 }),
        shirt: new THREE.MeshLambertMaterial({ color: 0x2e86ab }),
        pants: new THREE.MeshLambertMaterial({ color: 0x3b426b })
      };

      const makePart = (name, w, h, d, mat, pivotOffsetY = 0) => {
        const geo = new THREE.BoxGeometry(w, h, d);
        if (pivotOffsetY !== 0) {
          geo.translate(0, pivotOffsetY, 0);
        }
        const m = new THREE.Mesh(geo, mat);
        m.name = name;
        m.castShadow = true;
        m.receiveShadow = true;
        // Local player cannot see their own character parts in first-person
        if (this.isLocalPlayer) {
          m.layers.set(SELF_MODEL_LAYER);
        } else {
          m.layers.set(0);
        }
        return m;
      };

      // Leg 1 & Leg 2 (pivot at hip, extend downward 0.68)
      const leg1 = makePart("leg", 0.23, 0.68, 0.24, materials.pants, -0.34);
      leg1.position.set(-0.125, 0.68, 0);

      const leg2 = makePart("leg", 0.23, 0.68, 0.24, materials.pants, -0.34);
      leg2.position.set(0.125, 0.68, 0);

      // Buttcheek 1 & Buttcheek 2 (attached to lower back of pelvis/hips)
      const buttcheek1 = makePart("buttcheek1", 0.21, 0.20, 0.14, materials.pants, 0);
      buttcheek1.position.set(-0.115, 0.72, -0.14);

      const buttcheek2 = makePart("buttcheek2", 0.21, 0.20, 0.14, materials.pants, 0);
      buttcheek2.position.set(0.115, 0.72, -0.14);

      // Body / Torso (0.68 -> 1.40)
      const body = makePart("body", 0.50, 0.72, 0.26, materials.shirt, 0);
      body.position.set(0, 1.04, 0);

      // Arm 1 & Arm 2 (pivot at shoulder, extend downward 0.68)
      const arm1 = makePart("arm", 0.20, 0.68, 0.22, materials.skin, -0.34);
      arm1.position.set(-0.36, 1.38, 0);

      const arm2 = makePart("arm", 0.20, 0.68, 0.22, materials.skin, -0.34);
      arm2.position.set(0.36, 1.38, 0);

      // Head (pivot at neck y = 1.40, extends upward 0.42)
      const head = makePart("head", 0.44, 0.42, 0.44, materials.skin, 0.21);
      head.position.set(0, 1.40, 0);

      // Hair (outer voxel cap + back/side locks parented to head)
      const hair = new THREE.Group();
      hair.name = "hair";
      const hairTop = makePart("hair_top", 0.48, 0.14, 0.48, materials.hair, 0);
      hairTop.position.set(0, 0.41, 0);
      const hairBack = makePart("hair_back", 0.48, 0.34, 0.10, materials.hair, 0);
      hairBack.position.set(0, 0.24, -0.21);
      const hairLeft = makePart("hair_left", 0.08, 0.22, 0.36, materials.hair, 0);
      hairLeft.position.set(-0.22, 0.29, -0.04);
      const hairRight = makePart("hair_right", 0.08, 0.22, 0.36, materials.hair, 0);
      hairRight.position.set(0.22, 0.29, -0.04);

      hair.add(hairTop, hairBack, hairLeft, hairRight);
      if (this.isLocalPlayer) {
        hair.layers.set(SELF_MODEL_LAYER);
      }
      head.add(hair);

      root.add(leg1, leg2, buttcheek1, buttcheek2, body, arm1, arm2, head);

      // Rough Ground Shadow Quad (visible on layer 0 even when local player body is hidden)
      const shadowTex = createRoughShadowTexture();
      const shadowGeo = new THREE.PlaneGeometry(0.95, 0.95);
      shadowGeo.rotateX(-Math.PI * 0.5);
      const shadowMat = new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.85,
        polygonOffset: true,
        polygonOffsetFactor: -2
      });
      const roughShadow = new THREE.Mesh(shadowGeo, shadowMat);
      roughShadow.name = "player_rough_shadow";
      roughShadow.layers.set(0); // Always visible on ground
      roughShadow.position.set(0, 0.02, 0);
      root.add(roughShadow);

      this.mesh = root;
      this.roughShadowMesh = roughShadow;
      this.parts = {
        arm1,
        arm2,
        leg1,
        leg2,
        head,
        body,
        hair,
        buttcheek1,
        buttcheek2
      };
    }

    attachToScene(scene) {
      if (!scene) return this;
      if (this.mesh && this.mesh.parent !== scene) {
        scene.add(this.mesh);
      }
      if (this.camera && this.camera.parent !== scene) {
        scene.add(this.camera);
      }
      return this;
    }

    setLocalSelfVisibility(canSeeSelf = false) {
      this.isLocalPlayer = !canSeeSelf;
      if (!this.camera || !this.mesh) return;

      if (canSeeSelf) {
        this.camera.layers.enable(SELF_MODEL_LAYER);
      } else {
        this.camera.layers.disable(SELF_MODEL_LAYER);
      }

      const targetLayer = canSeeSelf ? 0 : SELF_MODEL_LAYER;
      this.mesh.traverse((child) => {
        if (child === this.roughShadowMesh) {
          child.layers.set(0); // Rough ground shadow always remains visible
        } else {
          child.layers.set(targetLayer);
        }
      });
    }

    getCurrentHeight() {
      if (this.isSwimming) return this.dimensions.swimmingHeight;
      if (this.isSneaking) return this.dimensions.sneakingHeight;
      return this.dimensions.standingHeight;
    }

    getCurrentEyeHeight() {
      if (this.isSwimming) return this.dimensions.swimmingEyeHeight;
      if (this.isSneaking) return this.dimensions.sneakingEyeHeight;
      return this.dimensions.standingEyeHeight;
    }

    getEyePosition() {
      return {
        x: this.position.x,
        y: this.position.y + this.getCurrentEyeHeight(),
        z: this.position.z
      };
    }

    setPosition(x, y, z) {
      this.position.x = x;
      this.position.y = y;
      this.position.z = z;
      this.syncBounds();
      return this;
    }

    setRotation(yaw, pitch) {
      this.rotation.yaw = yaw;
      this.rotation.pitch = Math.max(-Math.PI * 0.495, Math.min(Math.PI * 0.495, pitch));
      this.syncBounds();
      return this;
    }

    setPosture({ sneaking, sprinting, swimming } = {}) {
      if (typeof sneaking === "boolean") this.isSneaking = sneaking;
      if (typeof sprinting === "boolean") this.isSprinting = sprinting;
      if (typeof swimming === "boolean") this.isSwimming = swimming;
      this.syncBounds();
      return this;
    }

    // Updates rough ground shadow drop height & scale against world colliders/ground
    updateRoughShadow() {
      if (!this.roughShadowMesh) return;
      const { x, y, z } = this.position;

      let groundY = null;
      const colliders = global.WORLD_COLLIDERS;
      if (Array.isArray(colliders)) {
        for (let i = 0; i < colliders.length; i++) {
          const box = colliders[i];
          if (x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ && box.maxY <= y + 0.05) {
            if (groundY === null || box.maxY > groundY) {
              groundY = box.maxY;
            }
          }
        }
      }

      if (groundY === null) {
        groundY = Math.floor(y);
      }

      const dropDist = Math.max(0, y - groundY);
      const fade = Math.max(0.15, 1.0 - dropDist / 8.0);
      this.roughShadowMesh.position.set(0, -dropDist + 0.02, 0);
      this.roughShadowMesh.scale.set(fade, 1, fade);
      if (this.roughShadowMesh.material) {
        this.roughShadowMesh.material.opacity = 0.85 * fade;
      }
    }

    // Recomputes camera, rig transforms, rough shadow, movement collider, hitboxes & window globals
    syncBounds() {
      const { x, y, z } = this.position;
      const d = this.dimensions;
      const height = this.getCurrentHeight();
      const eyeHeight = this.getCurrentEyeHeight();

      // 1. Sync Camera Position & Orientation
      if (this.camera) {
        this.camera.position.set(x, y + eyeHeight, z);
        this.camera.rotation.y = this.rotation.yaw;
        this.camera.rotation.x = this.rotation.pitch;
      }

      // 2. Sync 3D Character Rig & Parts
      if (this.mesh && this.parts) {
        this.mesh.position.set(x, y, z);
        this.mesh.rotation.y = this.rotation.yaw;
        const scaleY = height / d.standingHeight;
        this.mesh.scale.set(1, scaleY, 1);

        // Head follows camera pitch
        this.parts.head.rotation.x = this.rotation.pitch;
        this.updateRoughShadow();
      }

      // 3. Update Physics Movement Collider
      this.collider.setFromFootAndSize(
        x,
        y,
        z,
        d.colliderWidth,
        height,
        d.colliderDepth
      );

      // 4. Update Full-Body & Individual Body-Part Hitboxes
      this.hitboxes.full.setFromFootAndSize(
        x,
        y,
        z,
        d.hitboxWidth,
        height,
        d.hitboxDepth
      );

      const scaleY = height / d.standingHeight;
      const legH = d.legHeight * scaleY;
      const torsoH = d.torsoHeight * scaleY;
      const headH = Math.max(0.28, height - legH - torsoH);

      const cosY = Math.cos(this.rotation.yaw);
      const sinY = Math.sin(this.rotation.yaw);

      // Left & Right Legs
      const legOffset = 0.125;
      this.hitboxes.leftLeg.setFromFootAndSize(
        x - cosY * legOffset,
        y,
        z + sinY * legOffset,
        0.24,
        legH,
        0.26
      );
      this.hitboxes.rightLeg.setFromFootAndSize(
        x + cosY * legOffset,
        y,
        z - sinY * legOffset,
        0.24,
        legH,
        0.26
      );

      // Buttcheek 1 & Buttcheek 2 (offset backward along -forward vector)
      const backX = sinY * 0.15;
      const backZ = cosY * 0.15;
      const cheekOffset = 0.115;
      this.hitboxes.buttcheek1.setFromFootAndSize(
        x - cosY * cheekOffset + backX,
        y + legH - 0.06 * scaleY,
        z + sinY * cheekOffset + backZ,
        0.22,
        0.20 * scaleY,
        0.16
      );
      this.hitboxes.buttcheek2.setFromFootAndSize(
        x + cosY * cheekOffset + backX,
        y + legH - 0.06 * scaleY,
        z - sinY * cheekOffset + backZ,
        0.22,
        0.20 * scaleY,
        0.16
      );

      // Body / Torso
      const torsoW = 0.52;
      const torsoD = 0.28;
      this.hitboxes.body.setFromFootAndSize(
        x,
        y + legH,
        z,
        torsoW,
        torsoH,
        torsoD
      );

      // Left & Right Arms
      const armOffset = torsoW * 0.5 + d.armWidth * 0.5;
      this.hitboxes.leftArm.setFromFootAndSize(
        x - cosY * armOffset,
        y + legH,
        z + sinY * armOffset,
        d.armWidth,
        torsoH,
        d.armWidth
      );
      this.hitboxes.rightArm.setFromFootAndSize(
        x + cosY * armOffset,
        y + legH,
        z - sinY * armOffset,
        d.armWidth,
        torsoH,
        d.armWidth
      );

      // Head & Hair
      const headBottomY = y + legH + torsoH;
      const hairH = 0.12 * scaleY;
      this.hitboxes.head.setFromFootAndSize(
        x,
        headBottomY,
        z,
        d.headSize,
        Math.max(0.2, headH - hairH * 0.5),
        d.headSize
      );
      this.hitboxes.hair.setFromFootAndSize(
        x,
        headBottomY + Math.max(0.2, headH - hairH),
        z,
        d.headSize + 0.04,
        hairH,
        d.headSize + 0.04
      );

      // 5. Sync Global Player Coordinates (`player_x`, `player_y`, `player_z`)
      if (this.id === "player_x" || this.isLocalPlayer) {
        global.player_x = x;
        global.player_y = y;
        global.player_z = z;
      }

      this.updateDebugVisuals();
      return this;
    }

    getOverlappingColliders(worldColliders = global.WORLD_COLLIDERS || []) {
      const hits = [];
      for (let i = 0; i < worldColliders.length; i++) {
        const box = worldColliders[i];
        if (this.collider.intersectsAABB(box)) {
          hits.push(box);
        }
      }
      return hits;
    }

    raycastHitbox(origin, dir, maxDistance = 6.0) {
      const broad = this.hitboxes.full.intersectsRay(origin, dir, maxDistance);
      if (!broad) return null;

      const parts = [
        this.hitboxes.hair,
        this.hitboxes.head,
        this.hitboxes.body,
        this.hitboxes.leftArm,
        this.hitboxes.rightArm,
        this.hitboxes.buttcheek1,
        this.hitboxes.buttcheek2,
        this.hitboxes.leftLeg,
        this.hitboxes.rightLeg
      ];

      let closest = null;
      for (let i = 0; i < parts.length; i++) {
        const res = parts[i].intersectsRay(origin, dir, maxDistance);
        if (res && (!closest || res.distance < closest.distance)) {
          closest = res;
        }
      }

      const finalHit = closest || broad;
      finalHit.playerId = this.id;
      finalHit.multiplier = this.hitboxMultipliers[finalHit.tag] ?? 1.0;
      return finalHit;
    }

    createDebugVisuals(scene) {
      if (typeof THREE === "undefined") return null;
      if (this.debugMesh) return this.debugMesh;

      const group = new THREE.Group();
      group.name = `PlayerDebugBounds_${this.id}`;

      const makeWireBox = (colorHex, name) => {
        const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
        const mat = new THREE.LineBasicMaterial({ color: colorHex, depthTest: false });
        const line = new THREE.LineSegments(geo, mat);
        line.name = name;
        group.add(line);
        return line;
      };

      group.userData.boxes = {
        collider: makeWireBox(0x00ff66, "collider"),
        head: makeWireBox(0xff3355, "head"),
        hair: makeWireBox(0xff88cc, "hair"),
        body: makeWireBox(0xffaa00, "body"),
        leftArm: makeWireBox(0x33bbff, "leftArm"),
        rightArm: makeWireBox(0x33bbff, "rightArm"),
        leftLeg: makeWireBox(0xaa66ff, "leftLeg"),
        rightLeg: makeWireBox(0xaa66ff, "rightLeg"),
        buttcheek1: makeWireBox(0xffdd44, "buttcheek1"),
        buttcheek2: makeWireBox(0xffdd44, "buttcheek2")
      };

      this.debugMesh = group;
      if (scene) scene.add(group);
      this.updateDebugVisuals();
      return group;
    }

    updateDebugVisuals() {
      if (!this.debugMesh || !this.debugMesh.userData.boxes) return;
      const syncWire = (wireMesh, box) => {
        const center = box.getCenter();
        const size = box.getSize();
        wireMesh.position.set(center.x, center.y, center.z);
        wireMesh.scale.set(
          Math.max(0.001, size.width),
          Math.max(0.001, size.height),
          Math.max(0.001, size.depth)
        );
      };

      const b = this.debugMesh.userData.boxes;
      syncWire(b.collider, this.collider);
      syncWire(b.head, this.hitboxes.head);
      syncWire(b.hair, this.hitboxes.hair);
      syncWire(b.body, this.hitboxes.body);
      syncWire(b.leftArm, this.hitboxes.leftArm);
      syncWire(b.rightArm, this.hitboxes.rightArm);
      syncWire(b.leftLeg, this.hitboxes.leftLeg);
      syncWire(b.rightLeg, this.hitboxes.rightLeg);
      syncWire(b.buttcheek1, this.hitboxes.buttcheek1);
      syncWire(b.buttcheek2, this.hitboxes.buttcheek2);
    }
  }

  // ===========================================================================
  // 5. EXPORT TO WINDOW (`window.player_x` ENTITY + `window.PLAYER` + `window.PLAYER_CAMERA`)
  // ===========================================================================
  const localPlayer = new Player({ id: "player_x", name: "player_x", isLocalPlayer: true });

  global.PLAYER_DIMENSIONS = PLAYER_DIMENSIONS;
  global.SELF_MODEL_LAYER = SELF_MODEL_LAYER;
  global.PlayerBox3D = PlayerBox3D;
  global.Player = Player;
  global.PLAYER = localPlayer;
  global.PLAYER_CAMERA = localPlayer.camera;
})(window);
