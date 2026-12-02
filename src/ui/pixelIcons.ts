/**
 * 90 年代風格的像素小圖示：用字串畫格子（X = 有像素），轉成 SVG。
 * shape-rendering="crispEdges" 讓放大後邊緣保持銳利，不會糊掉。
 */
function pixelSvg(rows: readonly string[], color: string, cls: string): string {
  const h = rows.length;
  const w = rows[0].length;
  let rects = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === 'X') rects += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
    }
  });
  return `<svg class="px-icon ${cls}" viewBox="0 0 ${w} ${h}" fill="${color}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

const HEART = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];

const BOLT = ['...XXX', '..XXX.', '.XXX..', 'XXXXXX', '..XXX.', '.XXX..', '.XX...', 'X.....'];

const SKULL = ['.XXXXX.', 'XXXXXXX', 'X..X..X', 'X..X..X', 'XXXXXXX', '.XXXXX.', '.X.X.X.'];

export const ICON_HEART = pixelSvg(HEART, '#ff4f8b', 'heart');
export const ICON_BOLT = pixelSvg(BOLT, '#ffd23f', 'bolt');
export const ICON_SKULL = pixelSvg(SKULL, '#f3e8ff', 'skull');
