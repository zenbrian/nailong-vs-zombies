import * as THREE from 'three';

const MAX = 24;
const LIFE = 0.35;
const EMIT_INTERVAL = 0.045;

/** 奔跑時腳下的殘影：1 個 InstancedMesh，1 個 draw call */
export class RunTrail {
  private readonly mesh: THREE.InstancedMesh;
  private readonly life = new Float32Array(MAX);
  private readonly px = new Float32Array(MAX);
  private readonly pz = new Float32Array(MAX);
  private next = 0;
  private emitTimer = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.7, 0.7),
      new THREE.MeshBasicMaterial({ color: 0xfff1a8, transparent: true, opacity: 0.55, depthWrite: false }),
      MAX,
    );
    this.mesh.frustumCulled = false;
    this.s.set(0, 0, 0);
    for (let i = 0; i < MAX; i++) {
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    scene.add(this.mesh);
  }

  update(frameDt: number, running: boolean, x: number, z: number): void {
    if (running) {
      this.emitTimer -= frameDt;
      if (this.emitTimer <= 0) {
        this.emitTimer = EMIT_INTERVAL;
        const i = this.next;
        this.next = (this.next + 1) % MAX;
        this.life[i] = LIFE;
        this.px[i] = x;
        this.pz[i] = z;
      }
    } else {
      this.emitTimer = 0;
    }

    for (let i = 0; i < MAX; i++) {
      if (this.life[i] > 0) this.life[i] = Math.max(0, this.life[i] - frameDt);
      const k = this.life[i] / LIFE;
      this.p.set(this.px[i], 0.03, this.pz[i]);
      this.s.set(k, k, k);
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
