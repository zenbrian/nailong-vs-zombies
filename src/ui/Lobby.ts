import { CONFIG } from '../config';
import { CHARACTERS, getCharacter, type CharacterDef } from '../systems/Characters';
import { DIFFICULTY_IDS, getDifficultyMode, isDifficultyId, type DifficultyId } from '../systems/Difficulty';
import { isDifficultyUnlocked, loadSave, type SaveSnapshot } from '../systems/SaveData';
import { ICON_LOCK } from './pixelIcons';
import {
  Session,
  cleanPlayerName,
  colorHex,
  loadMpColor,
  loadMpName,
  saveMpColor,
  saveMpName,
  type LobbyState,
} from '../net/Session';
import { Signaling, type RoomInfo } from '../net/Signaling';

/**
 * 多人大廳：取名字 → 房間列表（同 Wi-Fi 的房間自動出現）／建房／輸入房號 → 房間（選顏色、角色、準備、開始）。
 * 進遊戲之後由 Game 接手 Session；結算後房主按「回到房間」大家回到這裡。
 */
type View = 'name' | 'browse' | 'room' | 'busy';

const P2P_FAIL_MSG = '連不上房主：請確認大家連的是同一個 Wi-Fi；如果還是不行，請換一個 Wi-Fi 或開手機熱點再試一次。';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export class Lobby {
  private readonly el: HTMLElement;
  private view: View = 'name';
  private visible = false;
  private save: SaveSnapshot;
  private session: Session | null = null;
  private browseSig: Signaling | null = null;
  private rooms: RoomInfo[] = [];
  private listTimer = 0;
  private browseCleanup: (() => void) | null = null;
  private message = '';
  private busyText = '';
  private name = loadMpName();
  private color = loadMpColor();
  private charId: string;
  private diff: DifficultyId;
  private hidden = false;

  /** 回主畫面 */
  onBack: (() => void) | null = null;
  /** 換了自己的角色（主畫面那隻 3D 角色跟著換） */
  onCharacter: ((ch: CharacterDef) => void) | null = null;
  /** 進入遊戲（房主按開始／重連回到遊戲中） */
  onGameStart: ((session: Session, seed: number, lobby: LobbyState, resume: boolean) => void) | null = null;
  onClick: (() => void) | null = null;

  constructor(root: HTMLElement, save: SaveSnapshot) {
    this.save = save;
    this.charId = save.selectedCharId;
    this.diff = save.selectedDifficulty;
    this.el = document.createElement('div');
    this.el.id = 'mp-lobby';
    root.appendChild(this.el);
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.el.addEventListener('click', (e) => this.handleClick(e));
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const t = e.target as HTMLElement;
      if (t.classList.contains('mp-name-input')) this.confirmName();
      if (t.classList.contains('mp-code-input')) void this.joinByCode();
    });
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** 從主畫面打開 */
  open(save: SaveSnapshot): void {
    this.save = save;
    this.charId = save.unlockedChars.includes(save.selectedCharId) ? save.selectedCharId : 'naiwa';
    this.diff = save.selectedDifficulty;
    this.visible = true;
    this.message = '';
    this.el.classList.add('visible');
    if (!this.name) this.view = 'name';
    else this.enterBrowse();
    this.render();
  }

  /** 遊戲結束後回到房間（或是房間已經沒了，回到列表） */
  showRoom(session: Session | null, msg = ''): void {
    this.visible = true;
    this.el.classList.add('visible');
    this.message = msg;
    if (session && !session.isClosed) {
      this.attach(session);
      this.view = 'room';
    } else {
      this.session = null;
      this.enterBrowse();
    }
    this.render();
  }

  hide(): void {
    this.visible = false;
    this.el.classList.remove('visible');
    this.stopBrowse();
  }

  // ── 列表 ──

  private enterBrowse(): void {
    this.view = 'browse';
    this.stopBrowse();
    this.browseSig = new Signaling();
    const sig = this.browseSig;
    let browseSince = performance.now();
    let inFlight = false;

    const schedule = (): void => {
      window.clearTimeout(this.listTimer);
      this.listTimer = 0;
      if (this.browseSig !== sig || this.view !== 'browse' || document.hidden) return;
      const elapsed = performance.now() - browseSince;
      // 前 1 分鐘每 3 秒更新，1~5 分鐘降為 10 秒，超過 5 分鐘暫停輪詢（切回分頁或互動時恢復）
      if (elapsed >= 300_000) return;
      const delay = elapsed < 60_000 ? 3000 : 10_000;
      this.listTimer = window.setTimeout(refresh, delay);
    };

    const refresh = (): void => {
      window.clearTimeout(this.listTimer);
      this.listTimer = 0;
      if (inFlight || this.browseSig !== sig || this.view !== 'browse' || document.hidden) return;
      inFlight = true;
      Session.listRooms(sig)
        .then((rooms) => {
          if (this.browseSig !== sig) return;
          this.rooms = rooms;
          if (this.message === '連不上多人伺服器，請確認網路後再試') {
            this.message = '';
            if (this.view === 'browse') this.render();
            return;
          }
          // 只換列表，不要整個重畫（不然正在輸入的房號會被清掉）
          const listEl = this.el.querySelector('.mp-list');
          if (this.view === 'browse' && listEl) listEl.innerHTML = this.renderRoomList();
        })
        .catch(() => {
          if (this.browseSig !== sig) return;
          this.message = '連不上多人伺服器，請確認網路後再試';
          if (this.view === 'browse') this.render();
        })
        .finally(() => {
          inFlight = false;
          schedule();
        });
    };

    const onVisibility = (): void => {
      if (this.browseSig !== sig || this.view !== 'browse') return;
      if (document.hidden) {
        window.clearTimeout(this.listTimer);
        this.listTimer = 0;
      } else {
        browseSince = performance.now();
        refresh();
      }
    };
    const onInteract = (): void => {
      if (this.browseSig !== sig || this.view !== 'browse' || document.hidden) return;
      const paused = this.listTimer === 0 && !inFlight;
      browseSince = performance.now();
      if (paused) refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onInteract);
    this.el.addEventListener('pointerdown', onInteract);
    this.browseCleanup = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onInteract);
      this.el.removeEventListener('pointerdown', onInteract);
    };

    refresh();
  }

  private stopBrowse(): void {
    window.clearTimeout(this.listTimer);
    this.listTimer = 0;
    this.browseCleanup?.();
    this.browseCleanup = null;
    this.browseSig?.close();
    this.browseSig = null;
  }

  // ── 動作 ──

  private handleClick(e: MouseEvent): void {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!t || (t as HTMLButtonElement).disabled) return;
    this.onClick?.();
    const act = t.dataset.act!;
    switch (act) {
      case 'back':
        this.hide();
        this.onBack?.();
        return;
      case 'name-ok':
        this.confirmName();
        return;
      case 'edit-name':
        this.view = 'name';
        this.stopBrowse();
        this.render();
        return;
      case 'create':
        void this.createRoom();
        return;
      case 'join':
        void this.join(t.dataset.code!);
        return;
      case 'join-code':
        void this.joinByCode();
        return;
      case 'leave':
        this.session?.leave();
        this.session = null;
        this.message = '';
        this.enterBrowse();
        this.render();
        return;
      case 'color': {
        const id = t.dataset.color!;
        this.color = id;
        saveMpColor(id);
        this.session?.setMine({ color: id });
        return;
      }
      case 'char':
        this.pickChar(t.dataset.id!);
        return;
      case 'ready': {
        const me = this.me();
        if (me) this.session?.setMine({ ready: !me.ready });
        return;
      }
      case 'diff': {
        const d = t.dataset.diff;
        if (isDifficultyId(d) && isDifficultyUnlocked(d, loadSave().records)) {
          this.diff = d;
          this.session?.hostSet({ diff: d });
        }
        return;
      }
      case 'hidden':
        this.hidden = !this.hidden;
        this.session?.hostSet({ hidden: this.hidden });
        return;
      case 'kick':
        this.session?.kick(Number(t.dataset.slot));
        return;
      case 'start': {
        const s = this.session;
        if (s && s.canStart) s.startGame((Math.random() * 0x100000000) >>> 0);
        return;
      }
    }
  }

  private confirmName(): void {
    const input = this.el.querySelector<HTMLInputElement>('.mp-name-input');
    const name = cleanPlayerName(input?.value ?? '');
    if (!name) {
      this.message = `名字要 1~${CONFIG.multiplayer.nameMaxLen} 個字`;
      this.render();
      return;
    }
    this.name = name;
    saveMpName(name);
    this.message = '';
    this.enterBrowse();
    this.render();
  }

  /** 左下角角色列點選：只能選已解鎖的（解鎖要回主畫面用奶糖買） */
  private pickChar(id: string): void {
    const ch = getCharacter(id);
    if (ch.comingSoon || !this.save.unlockedChars.includes(ch.id) || ch.id === this.charId) return;
    this.charId = ch.id;
    this.session?.setMine({ char: ch.id });
    this.onCharacter?.(ch);
    this.render();
  }

  private async createRoom(): Promise<void> {
    this.stopBrowse();
    this.view = 'busy';
    this.busyText = '建立房間中…';
    this.message = '';
    this.render();
    try {
      const s = await Session.host(this.name, this.charId, this.color, this.diff, this.hidden);
      this.attach(s);
      this.view = 'room';
    } catch {
      this.message = '建立房間失敗：連不上多人伺服器，請確認網路後再試';
      this.enterBrowse();
    }
    this.render();
  }

  private async joinByCode(): Promise<void> {
    const input = this.el.querySelector<HTMLInputElement>('.mp-code-input');
    const code = (input?.value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 4) {
      this.message = '房號是 4 個英文或數字';
      this.render();
      return;
    }
    await this.join(code);
  }

  private async join(code: string): Promise<void> {
    this.stopBrowse();
    this.view = 'busy';
    this.busyText = `連線到房間 ${code}…`;
    this.message = '';
    this.render();
    try {
      const s = await Session.join(code, this.name, this.charId, this.color);
      this.attach(s);
      this.view = 'room';
    } catch (err) {
      const m = err instanceof Error ? err.message : '';
      this.message =
        m === 'no-room'
          ? `找不到房間 ${code}（可能已經關閉）`
          : m === 'full'
            ? '房間已滿（最多 4 人）'
            : m === 'started'
              ? '這個房間已經開始遊戲了'
              : m === 'p2p'
                ? P2P_FAIL_MSG
                : '加入失敗：連不上多人伺服器，請確認網路後再試';
      this.enterBrowse();
    }
    this.render();
  }

  private attach(s: Session): void {
    this.session = s;
    this.diff = s.lobby.diff;
    this.hidden = s.lobby.hidden;
    s.onLobby = (lobby) => {
      this.diff = lobby.diff;
      this.hidden = lobby.hidden;
      const me = lobby.players.find((p) => p.slot === s.mySlot);
      if (me) this.color = me.color;
      if (this.view === 'room' && this.visible) this.render();
    };
    s.onClosed = (reason) => {
      if (this.session !== s) return;
      this.session = null;
      if (this.visible) {
        this.message = reason;
        this.enterBrowse();
        this.render();
      } else {
        this.closedWhileHidden?.(reason);
      }
    };
    s.onStart = (seed, lobby, resume) => {
      this.hide();
      this.onGameStart?.(s, seed, lobby, resume);
    };
  }
  /** 遊戲中房間被關掉時通知 Game（Game 設定） */
  closedWhileHidden: ((reason: string) => void) | null = null;

  private me(): LobbyState['players'][number] | undefined {
    const s = this.session;
    return s?.lobby.players.find((p) => p.slot === s.mySlot);
  }

  // ── 畫面 ──

  private render(): void {
    const msg = this.message ? `<div class="mp-msg">${esc(this.message)}</div>` : '';
    let body = '';
    if (this.view === 'name') body = this.renderName();
    else if (this.view === 'browse') body = this.renderBrowse();
    else if (this.view === 'room') body = this.renderRoom();
    else body = `<div class="mp-busy px-box"><div class="blink-slow">${esc(this.busyText)}</div></div>`;
    const roster = this.view === 'room' || this.view === 'browse' ? this.renderRoster() : '';
    this.el.innerHTML = `<div class="mp-panel">${body}${msg}</div>${roster}`;
    if (this.view === 'name') {
      const input = this.el.querySelector<HTMLInputElement>('.mp-name-input');
      input?.focus();
    }
  }

  /** 跟主畫面一樣的左下角角色列（未解鎖的不能選） */
  private renderRoster(): string {
    const slots = CHARACTERS.map((c) => {
      const isSelected = c.id === this.charId;
      const isUnlocked = !c.comingSoon && this.save.unlockedChars.includes(c.id);
      const cls = ['ts-slot', 'px-box', isSelected ? 'selected' : '', c.comingSoon ? 'soon' : isUnlocked ? 'unlocked' : 'locked']
        .filter(Boolean)
        .join(' ');
      if (c.comingSoon) {
        return `<button type="button" class="${cls}" disabled>${ICON_LOCK}<span>敬請期待</span></button>`;
      }
      const label = isUnlocked ? c.name : '???';
      const badge = isUnlocked ? '<em class="ready">READY</em>' : `<em class="cost">${c.unlockCost}🍬</em>`;
      const accent = isUnlocked ? c.accent : '#8b74b8';
      return (
        `<button type="button" class="${cls}" data-act="char" data-id="${c.id}" style="--ch-accent:${accent}"` +
        `${isUnlocked ? '' : ' disabled title="回主畫面用奶糖解鎖"'}><b>${esc(label)}</b>${badge}</button>`
      );
    }).join('');
    return `<div class="mp-roster ts-roster">${slots}</div>`;
  }

  private renderBetaBanner(): string {
    return (
      `<div class="mp-beta-warn" role="note">` +
      `<div class="mp-beta-title">⚠ BETA 測試版警告 ⚠</div>` +
      `<div class="mp-beta-desc">多人模式仍在測試中，可能發生斷線、不同步或部分網路連不上的情況</div>` +
      `</div>`
    );
  }

  private renderName(): string {
    return (
      `<div class="mp-head"><div class="px-title">多人遊戲</div></div>` +
      this.renderBetaBanner() +
      `<div class="mp-box px-box">` +
      `<label class="mp-label">你的名字（${CONFIG.multiplayer.nameMaxLen} 個字以內，隊友看得到）</label>` +
      `<input class="mp-name-input" maxlength="${CONFIG.multiplayer.nameMaxLen * 2}" value="${esc(this.name)}" placeholder="輸入名字" autocomplete="off" />` +
      `<div class="mp-row">` +
      `<button type="button" class="px-btn secondary" data-act="back">返回</button>` +
      `<button type="button" class="px-btn" data-act="name-ok">確定</button>` +
      `</div></div>`
    );
  }

  private renderRoomList(): string {
    return this.rooms.length === 0
        ? `<div class="mp-empty">還沒有房間。同一個 Wi-Fi 的朋友建立房間後會自動出現在這裡。</div>`
        : this.rooms
            .map((r) => {
              const m = isDifficultyId(r.diff) ? getDifficultyMode(r.diff) : null;
              const full = r.count >= r.max;
              return (
                `<button type="button" class="mp-room px-box" data-act="join" data-code="${esc(r.code)}"${full ? ' disabled' : ''}>` +
                `<span class="mp-room-name">${esc(r.name)}</span>` +
                (m ? `<span class="mp-room-diff" style="color:${m.color}">${m.label}</span>` : '') +
                `<span class="mp-room-count">${r.count}/${r.max}</span>` +
                `<span class="mp-room-code">${esc(r.code)}</span>` +
                `</button>`
              );
            })
            .join('');
  }

  private renderBrowse(): string {
    const list = this.renderRoomList();
    return (
      `<div class="mp-head"><div class="px-title">多人遊戲</div>` +
      `<button type="button" class="mp-name-chip px-box" data-act="edit-name" title="改名字">👤 ${esc(this.name)} ✎</button></div>` +
      this.renderBetaBanner() +
      `<div class="mp-sub">同一個 Wi-Fi 的房間會自動出現（最多 4 人合作）</div>` +
      `<div class="mp-list">${list}</div>` +
      `<div class="mp-row mp-join-row">` +
      `<input class="mp-code-input" maxlength="4" placeholder="房號" autocomplete="off" />` +
      `<button type="button" class="px-btn secondary" data-act="join-code">用房號加入</button>` +
      `</div>` +
      `<div class="mp-row mp-actions">` +
      `<button type="button" class="px-btn secondary" data-act="back">返回</button>` +
      `<button type="button" class="px-btn" data-act="create">＋ 建立房間</button>` +
      `</div>`
    );
  }

  private renderRoom(): string {
    const s = this.session!;
    const lobby = s.lobby;
    const isHost = s.role === 'host';
    const me = this.me();
    const slots: string[] = [];
    for (let i = 0; i < CONFIG.multiplayer.maxPlayers; i++) {
      const p = lobby.players.find((q) => q.slot === i);
      if (!p) {
        slots.push(`<div class="mp-slot empty px-box">等待加入…</div>`);
        continue;
      }
      const ch = getCharacter(p.char);
      const status = p.slot === 0 ? '<span class="mp-host">房主</span>' : p.ready ? '<span class="mp-ready">準備好了</span>' : '<span class="mp-wait">還沒準備</span>';
      const kick = isHost && p.slot !== 0 ? `<button type="button" class="mp-kick" data-act="kick" data-slot="${p.slot}" title="請出房間">✕</button>` : '';
      slots.push(
        `<div class="mp-slot px-box${p.slot === s.mySlot ? ' me' : ''}" style="--pc:${colorHex(p.color)}">` +
          `<span class="mp-dot"></span>` +
          `<span class="mp-pname">${esc(p.name)}</span>` +
          `<span class="mp-pchar" style="color:${ch.accent}">${esc(ch.name)}</span>` +
          status +
          kick +
          `</div>`,
      );
    }
    const taken = new Set(lobby.players.filter((p) => p.slot !== s.mySlot).map((p) => p.color));
    const palette = CONFIG.multiplayer.colors
      .map(
        (c) =>
          `<button type="button" class="mp-color${me?.color === c.id ? ' active' : ''}" data-act="color" data-color="${c.id}" ` +
          `style="--pc:${c.hex}" title="${c.name}" aria-label="${c.name}"${taken.has(c.id) ? ' disabled' : ''}></button>`,
      )
      .join('');
    // 地獄：房主自己通關過困難才看得到；隊友只有在房主選了地獄時才看得到
    const hellOk = lobby.diff === 'hell' || (isHost && isDifficultyUnlocked('hell', loadSave().records));
    const diffBtns = DIFFICULTY_IDS.filter((id) => id !== 'hell' || hellOk).map((id) => {
      const m = getDifficultyMode(id);
      return `<button type="button" class="mp-diff${lobby.diff === id ? ' active' : ''}" data-act="diff" data-diff="${id}" style="--dc:${m.color}"${isHost ? '' : ' disabled'}>${m.label}</button>`;
    }).join('');
    const hostCtl = isHost
      ? `<label class="mp-hide"><input type="checkbox" data-act="hidden"${lobby.hidden ? ' checked' : ''}/> 不顯示在列表（只能用房號加入）</label>`
      : '';
    const action = isHost
      ? `<button type="button" class="px-btn" data-act="start"${s.canStart ? '' : ' disabled'}>▶ 開始遊戲</button>`
      : `<button type="button" class="px-btn${me?.ready ? ' secondary' : ''}" data-act="ready">${me?.ready ? '取消準備' : '✔ 準備'}</button>`;
    const hint = isHost
      ? lobby.players.length < 2
        ? '等隊友加入（至少 2 人）'
        : s.canStart
          ? '大家都準備好了！'
          : '等所有人按準備'
      : '等房主開始';
    return (
      `<div class="mp-head"><div class="px-title">房間 <span class="mp-code">${esc(lobby.code)}</span></div>` +
      `<div class="mp-sub">${esc(lobby.name)}</div></div>` +
      `<div class="mp-room-grid">` +
      `<div class="mp-slots">${slots.join('')}</div>` +
      `<div class="mp-side px-box">` +
      `<div class="mp-label">顏色</div><div class="mp-palette">${palette}</div>` +
      `<div class="mp-label">難度${isHost ? '' : '（房主決定）'}</div><div class="mp-diffs">${diffBtns}</div>` +
      hostCtl +
      `</div></div>` +
      `<div class="mp-hint">${hint}</div>` +
      `<div class="mp-row mp-actions">` +
      `<button type="button" class="px-btn secondary" data-act="leave">${isHost ? '解散房間' : '離開房間'}</button>` +
      action +
      `</div>`
    );
  }
}
