import type { Player } from '../entities/Player';
import type { CameraRig } from '../world/CameraRig';

/**
 * 多人模式的隊友指示：
 *  - 隊友頭上的名牌（名字、血條；倒地時顯示「倒地」與救援進度）
 *  - 隊友在畫面外時，畫面邊緣的箭頭＋距離
 *  - 左側隊伍列表（顏色、名字、等級、血量、狀態）
 *  - 自己倒地時的中央提示、離隊伍太遠的提示
 */
export interface TeamMember {
  slot: number;
  name: string;
  color: string;
  player: Player;
  local: boolean;
  online: boolean;
  level: number;
  /** 0~1，血量比例（遠端玩家由網路給） */
  hpFrac: number;
  /** 救人所需秒數（倒地時顯示） */
  reviveTime: number;
}

interface MemberEls {
  tag: HTMLElement;
  tagHp: HTMLElement;
  tagRevive: HTMLElement;
  arrow: HTMLElement;
  arrowDist: HTMLElement;
  row: HTMLElement;
  rowHp: HTMLElement;
  rowStatus: HTMLElement;
  rowLv: HTMLElement;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export class TeamIndicators {
  private readonly el: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly downEl: HTMLElement;
  private readonly downBar: HTMLElement;
  private readonly downText: HTMLElement;
  private readonly tetherEl: HTMLElement;
  private readonly pauseEl: HTMLElement;
  private readonly els = new Map<number, MemberEls>();
  private readonly pt = { x: 0, y: 0 };

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.id = 'team-ui';
    this.el.innerHTML =
      `<div class="tm-list"></div>` +
      `<div class="tm-down"><div class="tm-down-title">你倒下了！</div><div class="tm-down-text"></div><div class="tm-down-bar"><div></div></div></div>` +
      `<div class="tm-tether">離隊伍太遠了，回到隊友身邊</div>` +
      `<div class="tm-pause px-box">房主暫停中…</div>`;
    root.appendChild(this.el);
    this.listEl = this.el.querySelector('.tm-list')!;
    this.downEl = this.el.querySelector('.tm-down')!;
    this.downText = this.el.querySelector('.tm-down-text')!;
    this.downBar = this.el.querySelector('.tm-down-bar > div')!;
    this.tetherEl = this.el.querySelector('.tm-tether')!;
    this.pauseEl = this.el.querySelector('.tm-pause')!;
  }

  setVisible(on: boolean): void {
    this.el.classList.toggle('visible', on);
  }

  /** 隊伍成員變了（開局、有人離開）時重建 */
  setTeam(members: readonly TeamMember[]): void {
    for (const e of this.els.values()) {
      e.tag.remove();
      e.arrow.remove();
      e.row.remove();
    }
    this.els.clear();
    for (const m of members) {
      const tag = document.createElement('div');
      tag.className = 'tm-tag';
      tag.style.setProperty('--pc', m.color);
      tag.innerHTML = `<span class="tm-tag-name">${esc(m.name)}</span><div class="tm-tag-hp"><div></div></div><div class="tm-tag-revive"><div></div></div>`;
      const arrow = document.createElement('div');
      arrow.className = 'tm-arrow';
      arrow.style.setProperty('--pc', m.color);
      arrow.innerHTML = `<div class="tm-arrow-tip"></div><span class="tm-arrow-dist"></span>`;
      const row = document.createElement('div');
      row.className = 'tm-row' + (m.local ? ' me' : '');
      row.style.setProperty('--pc', m.color);
      row.innerHTML =
        `<span class="tm-dot"></span><span class="tm-name">${esc(m.name)}</span><span class="tm-lv"></span>` +
        `<div class="tm-hp"><div></div></div><span class="tm-status"></span>`;
      if (!m.local) {
        this.el.appendChild(tag);
        this.el.appendChild(arrow);
      }
      this.listEl.appendChild(row);
      this.els.set(m.slot, {
        tag,
        tagHp: tag.querySelector('.tm-tag-hp > div')!,
        tagRevive: tag.querySelector('.tm-tag-revive > div')!,
        arrow,
        arrowDist: arrow.querySelector('.tm-arrow-dist')!,
        row,
        rowHp: row.querySelector('.tm-hp > div')!,
        rowStatus: row.querySelector('.tm-status')!,
        rowLv: row.querySelector('.tm-lv')!,
      });
    }
  }

  update(rig: CameraRig, members: readonly TeamMember[], me: Player): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    for (const m of members) {
      const e = this.els.get(m.slot);
      if (!e) continue;
      const p = m.player;
      const hpPct = `${Math.round(Math.max(0, Math.min(1, m.hpFrac)) * 100)}%`;
      const revPct = `${Math.round(Math.max(0, Math.min(1, p.reviveProgress)) * 100)}%`;
      // 隊伍列表
      e.rowHp.style.width = hpPct;
      e.rowLv.textContent = `Lv${m.level}`;
      e.row.classList.toggle('down', p.downed);
      e.row.classList.toggle('offline', !m.online);
      e.rowStatus.textContent = !m.online ? '斷線中' : p.downed ? '倒地' : p.choosing ? '選卡中' : '';
      if (m.local) continue;
      // 頭上名牌 or 邊緣箭頭
      const onScreen = rig.isOnScreen(p.viewX, p.viewZ, 0.04);
      if (onScreen) {
        rig.toScreen(p.viewX, 2.3, p.viewZ, this.pt);
        e.tag.style.transform = `translate(${this.pt.x}px, ${this.pt.y}px) translate(-50%, -100%)`;
        e.tag.classList.add('visible');
        e.tag.classList.toggle('down', p.downed);
        e.tag.classList.toggle('offline', !m.online);
        e.tagHp.style.width = hpPct;
        e.tagRevive.style.width = revPct;
        e.arrow.classList.remove('visible');
      } else {
        e.tag.classList.remove('visible');
        rig.toScreenToward(me.viewX, me.viewZ, p.viewX, p.viewZ, 0.5, 24, this.pt);
        const cx = w / 2;
        const cy = h / 2;
        const dx = this.pt.x - cx;
        const dy = this.pt.y - cy;
        const margin = 34;
        const sx = (w / 2 - margin) / Math.max(1e-3, Math.abs(dx));
        const sy = (h / 2 - margin) / Math.max(1e-3, Math.abs(dy));
        const k = Math.min(sx, sy);
        const ax = cx + dx * k;
        const ay = cy + dy * k;
        const ang = Math.atan2(dy, dx);
        e.arrow.style.transform = `translate(${ax}px, ${ay}px) translate(-50%, -50%)`;
        (e.arrow.firstElementChild as HTMLElement).style.transform = `rotate(${ang}rad)`;
        const dist = Math.hypot(p.x - me.x, p.z - me.z);
        e.arrowDist.textContent = p.downed ? `救我 ${Math.round(dist)}m` : `${Math.round(dist)}m`;
        e.arrow.classList.add('visible');
        e.arrow.classList.toggle('down', p.downed);
      }
    }
  }

  /** 自己倒地的中央提示（progress = 救援進度 0~1） */
  setDowned(on: boolean, progress: number, reviveTime: number, anyoneStanding: boolean): void {
    this.downEl.classList.toggle('visible', on);
    if (!on) return;
    this.downText.textContent = anyoneStanding
      ? progress > 0
        ? '隊友正在救你…'
        : `等隊友過來救你（站在旁邊 ${reviveTime} 秒）`
      : '';
    this.downBar.style.width = `${Math.round(progress * 100)}%`;
  }

  setTetherWarn(on: boolean): void {
    this.tetherEl.classList.toggle('visible', on);
  }

  /** 中央提示框：房主暫停中／重新連線中 */
  setHostPaused(on: boolean, text = '房主暫停中…'): void {
    this.pauseEl.textContent = text;
    this.pauseEl.classList.toggle('visible', on);
  }
}
