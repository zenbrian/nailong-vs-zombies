import { CONFIG } from '../config';

/**
 * 跟另一位玩家的 WebRTC 直連（同一個 Wi-Fi 下資料直接在區網裡傳，不經過伺服器）。
 * 兩條資料通道（事先約好編號，雙方不必再協商）：
 *   0 = 保證送達、有順序（JSON 事件：大廳、擊中、擊殺、傷害…）
 *   1 = 不保證送達、沒順序（快照、玩家狀態；丟了就等下一份）
 */
export type PeerSignal = { sdp: RTCSessionDescriptionInit } | { cand: RTCIceCandidateInit };

export class Peer {
  readonly pc: RTCPeerConnection;
  private readonly rel: RTCDataChannel;
  private readonly unrel: RTCDataChannel;
  private remoteSet = false;
  private readonly pendingCands: RTCIceCandidateInit[] = [];
  private openTimer = 0;
  private openedOnce = false;
  private closed = false;

  onSignal: ((s: PeerSignal) => void) | null = null;
  onOpen: (() => void) | null = null;
  onClose: (() => void) | null = null;
  /** 連不上（時間到還沒打通） */
  onFail: (() => void) | null = null;
  onJson: ((msg: Record<string, unknown>) => void) | null = null;
  onBinary: ((buf: ArrayBuffer) => void) | null = null;

  constructor(private readonly initiator: boolean) {
    this.pc = new RTCPeerConnection({ iceServers: [{ urls: [...CONFIG.multiplayer.stunUrls] }] });
    this.rel = this.pc.createDataChannel('r', { negotiated: true, id: 0 });
    this.unrel = this.pc.createDataChannel('u', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    for (const ch of [this.rel, this.unrel]) {
      ch.binaryType = 'arraybuffer';
      ch.onmessage = (ev) => this.handleData(ev.data);
      ch.onclose = () => this.handleClose();
    }
    this.rel.onopen = () => {
      this.openedOnce = true;
      window.clearTimeout(this.openTimer);
      this.onOpen?.();
    };
    this.pc.onicecandidate = (ev) => {
      if (ev.candidate) this.onSignal?.({ cand: ev.candidate.toJSON() });
    };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (s === 'failed' || s === 'closed') this.handleClose();
    };
    this.openTimer = window.setTimeout(() => {
      if (!this.openedOnce && !this.closed) {
        this.onFail?.();
        this.close();
      }
    }, CONFIG.multiplayer.connectTimeout * 1000);
  }

  /** 發起方：產生 offer 送出去 */
  async start(): Promise<void> {
    if (!this.initiator) return;
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.onSignal?.({ sdp: this.pc.localDescription!.toJSON() });
  }

  /** 收到對方透過傳話站轉來的連線資訊 */
  async handleSignal(s: PeerSignal): Promise<void> {
    if (this.closed) return;
    try {
      if ('sdp' in s) {
        await this.pc.setRemoteDescription(s.sdp);
        this.remoteSet = true;
        for (const c of this.pendingCands.splice(0)) await this.pc.addIceCandidate(c);
        if (s.sdp.type === 'offer') {
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.onSignal?.({ sdp: this.pc.localDescription!.toJSON() });
        }
      } else if ('cand' in s) {
        if (this.remoteSet) await this.pc.addIceCandidate(s.cand);
        else this.pendingCands.push(s.cand);
      }
    } catch {
      // 格式錯誤或時序問題：等逾時處理
    }
  }

  get open(): boolean {
    return this.rel.readyState === 'open';
  }

  sendJson(msg: unknown): void {
    if (this.rel.readyState === 'open') this.rel.send(JSON.stringify(msg));
  }

  /** 走不保證送達的通道（緩衝太多時直接丟掉，不要越積越慢） */
  sendFast(data: ArrayBuffer | string): void {
    if (this.unrel.readyState !== 'open' || this.unrel.bufferedAmount > 256 * 1024) return;
    if (typeof data === 'string') this.unrel.send(data);
    else this.unrel.send(data);
  }

  private handleData(data: unknown): void {
    if (typeof data === 'string') {
      try {
        const msg = JSON.parse(data) as Record<string, unknown>;
        if (msg && typeof msg === 'object') this.onJson?.(msg);
      } catch {
        // ignore
      }
    } else if (data instanceof ArrayBuffer) {
      this.onBinary?.(data);
    }
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    window.clearTimeout(this.openTimer);
    if (this.openedOnce) this.onClose?.();
    else this.onFail?.();
    try {
      this.pc.close();
    } catch {
      // ignore
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    window.clearTimeout(this.openTimer);
    try {
      this.rel.close();
      this.unrel.close();
      this.pc.close();
    } catch {
      // ignore
    }
  }
}
