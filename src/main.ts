import './style.css';
import { Game } from './core/Game';

// iOS Safari：擋掉雙指縮放與長按選單
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => e.preventDefault());

const game = new Game(document.getElementById('app')!);
game.start();

if (import.meta.env.DEV) {
  (window as unknown as { game: Game }).game = game;
}
