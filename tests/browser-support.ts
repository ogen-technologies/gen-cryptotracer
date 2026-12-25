import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Locator } from 'playwright';
import type { Point } from '../apps/web/src/map/layout.ts';
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache/ms-playwright');
function browserPath() {
  const local = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath();
  if (existsSync(local)) return local;
  if (!existsSync(cache)) return;
  for (const name of readdirSync(cache)
    .filter((x) => x.startsWith('chromium_headless_shell-'))
    .sort()
    .reverse()) {
    const p = join(cache, name, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    if (existsSync(p)) return p;
  }
}
export const executablePath = browserPath();

export async function screenPoint(surface: Locator, p: Point) {
  return surface.evaluate((el, p) => {
    const gl = (el as HTMLCanvasElement).getContext('webgl2')!,
      program = gl.getParameter(gl.CURRENT_PROGRAM);
    const read = (name: string) => gl.getUniform(program, gl.getUniformLocation(program, name)!);
    const c = read('center'),
      s = read('scale'),
      r = read('rotation'),
      spread = read('rowSpread');
    const z = p.z * r[0] - p.x * r[1],
      factor = 1 / Math.max(0.5, 1 - (p.y * spread * r[3] + z * r[2]) * read('inverseDistance'));
    return {
      x: c[0] + s * factor * read('horizontalSpacing') * (p.x * r[0] + p.z * r[1]),
      y: c[1] + s * factor * (p.y * spread * r[2] - (p.z * r[0] - p.x * r[1]) * r[3]),
    };
  }, p);
}
