import type * as THREE from 'three';

/** 網址加上 ?debug 才會顯示。每 0.5 秒更新一次文字。 */
export class DebugPanel {
  readonly enabled: boolean;
  private readonly el: HTMLElement | null = null;
  private frames = 0;
  private acc = 0;
  private stepMsAcc = 0;

  constructor(root: HTMLElement) {
    this.enabled = __ENABLE_DEBUG__ && new URLSearchParams(location.search).has('debug');
    if (!this.enabled) return;
    this.el = document.createElement('pre');
    this.el.id = 'debug';
    root.appendChild(this.el);
  }

  addStepTime(ms: number): void {
    this.stepMsAcc += ms;
  }

  /** extra 只在要更新文字時才呼叫，避免每幀組字串 */
  update(frameDt: number, renderer: THREE.WebGLRenderer, extra: () => string): void {
    if (!this.el) return;
    this.frames++;
    this.acc += frameDt;
    if (this.acc < 0.5) return;
    const fps = this.frames / this.acc;
    const stepMs = this.stepMsAcc / this.frames;
    this.frames = 0;
    this.acc = 0;
    this.stepMsAcc = 0;

    const info = renderer.info.render;
    this.el.textContent =
      `FPS ${fps.toFixed(0)}  logic ${stepMs.toFixed(2)}ms/frame  DPR ${renderer.getPixelRatio().toFixed(2)}\n` +
      `draw calls ${info.calls}  tris ${info.triangles}\n` +
      extra();
  }
}
