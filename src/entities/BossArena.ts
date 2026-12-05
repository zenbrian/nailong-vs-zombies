import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Boss 戰的毒圈外觀：地上一圈光環＋往上淡出的光牆＋圈外整片綠色毒氣地面。
 * 縮圈時偏橘（還能自由進出、待在外面會扣血），Boss 登場後變成紫紅色的空氣牆（只進不出）。
 * 位置與半徑由 BossDirector 每步更新，這裡只負責畫。
 */
export class BossArena {
  private readonly group = new THREE.Group();
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly wallMat: THREE.ShaderMaterial;
  private wall = false;
  /** 縮圈期間：最後會縮到的範圍（白色虛線圈） */
  private readonly target: THREE.Mesh;
  private readonly targetMat: THREE.MeshBasicMaterial;
  /** 圈外的綠色毒氣地面（一大片平面，圈內用 shader 挖掉） */
  private readonly poison: THREE.Mesh;
  private readonly poisonMat: THREE.ShaderMaterial;

  constructor(scene: THREE.Scene) {
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xff8a3a,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    // 半徑 1 的細圓環，用 scale 放大成實際半徑（環寬會跟著變，夠細就看不出來）
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.985, 1, 160).rotateX(-Math.PI / 2), this.ringMat);
    ring.position.y = 0.05;
    ring.renderOrder = 2;

    this.wallMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(0xff8a3a) },
        uTime: { value: 0 },
        uStrength: { value: 0.55 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uTime;
        uniform float uStrength;
        varying vec2 vUv;
        void main() {
          // 底部最亮、往上淡出；加一點往上流動的條紋
          float fade = pow(1.0 - vUv.y, 1.8);
          float stripes = 0.75 + 0.25 * sin(vUv.x * 220.0 + uTime * 2.0) * sin(vUv.y * 9.0 - uTime * 3.0);
          gl_FragColor = vec4(uColor * fade * stripes * uStrength, 1.0);
        }`,
    });
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 3.2, 160, 1, true), this.wallMat);
    wall.position.y = 1.6;
    wall.renderOrder = 3;

    this.group.add(ring, wall);
    this.group.visible = false;
    scene.add(this.group);

    // 目標圈：一段一段的白色虛線（48 段），縮圈時告訴玩家「最後會縮到這裡」
    const dashes: THREE.BufferGeometry[] = [];
    const n = 48;
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2;
      dashes.push(new THREE.RingGeometry(0.975, 1, 4, 1, a0, (Math.PI * 2) / n / 2));
    }
    this.targetMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.target = new THREE.Mesh(mergeGeometries(dashes).rotateX(-Math.PI / 2), this.targetMat);
    for (const g of dashes) g.dispose();
    this.target.position.y = 0.06;
    this.target.renderOrder = 2;
    this.target.visible = false;
    scene.add(this.target);

    // 圈外毒氣：600×600 的平面跟著圈心走，圈內 discard，圈外整片染綠＋靠近圈邊更亮＋緩慢流動的毒霧紋路
    this.poisonMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCenter: { value: new THREE.Vector2() },
        uR: { value: 1 },
        uTime: { value: 0 },
        uPulse: { value: 0.5 },
      },
      vertexShader: `
        varying vec2 vW;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `
        uniform vec2 uCenter;
        uniform float uR;
        uniform float uTime;
        uniform float uPulse;
        varying vec2 vW;
        void main() {
          float d = length(vW - uCenter) - uR;
          if (d < 0.0) discard;
          // 圈邊 0→1.2m 柔和淡入，避免硬邊鋸齒
          float edgeIn = smoothstep(0.0, 1.2, d);
          // 靠近圈邊的亮帶
          float glow = exp(-d / 3.5);
          // 兩層斜向流動的波紋，看起來像地上飄的毒霧
          vec2 q = vW * 0.18;
          float n = sin(q.x * 1.7 + uTime * 0.6) * sin(q.y * 1.3 - uTime * 0.45)
                  + 0.5 * sin((q.x + q.y) * 2.9 - uTime * 0.9);
          float fog = 0.5 + 0.35 * n;
          vec3 col = mix(vec3(0.18, 0.62, 0.12), vec3(0.55, 1.0, 0.25), glow * (0.6 + 0.4 * uPulse));
          float a = edgeIn * (0.30 + 0.12 * fog + 0.35 * glow);
          gl_FragColor = vec4(col, a);
        }`,
    });
    this.poison = new THREE.Mesh(new THREE.PlaneGeometry(600, 600).rotateX(-Math.PI / 2), this.poisonMat);
    this.poison.position.y = 0.03;
    this.poison.renderOrder = 1;
    this.poison.frustumCulled = false;
    this.poison.visible = false;
    scene.add(this.poison);
  }

  /** 目標圈（r <= 0 = 不顯示） */
  setTarget(cx: number, cz: number, r: number): void {
    if (r <= 0) {
      this.target.visible = false;
      return;
    }
    this.target.visible = true;
    this.target.position.set(cx, 0.06, cz);
    this.target.scale.set(r, 1, r);
  }

  /** 更新位置與半徑；r <= 0 代表沒有毒圈 */
  set(cx: number, cz: number, r: number, wall: boolean): void {
    if (r <= 0) {
      this.group.visible = false;
      this.poison.visible = false;
      return;
    }
    this.group.visible = true;
    this.poison.visible = true;
    this.poison.position.set(cx, 0.03, cz);
    this.poisonMat.uniforms.uCenter.value.set(cx, cz);
    this.poisonMat.uniforms.uR.value = r;
    this.group.position.set(cx, 0, cz);
    this.group.scale.set(r, 1, r);
    if (wall !== this.wall) {
      this.wall = wall;
      const c = wall ? 0xd946ff : 0xff8a3a;
      this.ringMat.color.setHex(c);
      this.wallMat.uniforms.uColor.value.setHex(c);
    }
  }

  /** 每幀：光牆流動與呼吸 */
  update(timeSec: number): void {
    if (!this.group.visible) return;
    this.wallMat.uniforms.uTime.value = timeSec;
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * (this.wall ? 3.2 : 5));
    this.wallMat.uniforms.uStrength.value = this.wall ? 0.7 + 0.2 * pulse : 0.35 + 0.25 * pulse;
    this.ringMat.opacity = 0.65 + 0.3 * pulse;
    this.poisonMat.uniforms.uTime.value = timeSec;
    this.poisonMat.uniforms.uPulse.value = pulse;
    if (this.target.visible) {
      this.targetMat.opacity = 0.35 + 0.3 * pulse;
      this.target.rotation.y = timeSec * 0.15; // 虛線慢慢轉，比較看得出來是「目標」
    }
  }

  hide(): void {
    this.group.visible = false;
    this.target.visible = false;
    this.poison.visible = false;
  }
}
