import './style.css';
import { Game } from './core/Game';
import { loadPlayerModel } from './entities/PlayerModel';
import { loadZombieModels } from './entities/ZombieModels';

// iOS Safari：擋掉雙指縮放與長按選單
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => e.preventDefault());

const app = document.getElementById('app')!;

// 載入畫面：先把奶蛙模型載好再開始，避免開局才換模型或卡頓
const loading = document.createElement('div');
loading.id = 'loading';
loading.className = 'overlay visible';
loading.innerHTML = '<div class="px-title big">LOADING</div><div class="ov-sub blink-slow">奶蛙準備中…</div>';
document.body.appendChild(loading);

async function boot(): Promise<void> {
  const [playerModel, zombieModels] = await Promise.all([loadPlayerModel(), loadZombieModels()]);
  const game = new Game(app, playerModel, zombieModels);
  loading.remove();
  game.start();
  if (import.meta.env.DEV) {
    (window as unknown as { game: Game }).game = game;
  }
}
void boot();
