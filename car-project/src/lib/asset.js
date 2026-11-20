// FILE: src/lib/asset.js
// WHAT: The URL of a file in public/ (models, textures, images, the emblem), wherever the site is served from.
//       The site can live at the root (npm run dev) or under a sub-path (ghcc.psgtech.ac.in/gitogether2026/, the
//       Docker build's BASE_PATH), so files are never referenced as "/racing/..." in code: asset('racing/...').
//       index.html and CSS url()s are rewritten by Vite itself.
// WHERE ON THE SITE: No screen. Every page and the game.
// USED BY: config.js, the game's scene files, the projector views, the question images

const BASE = import.meta.env.BASE_URL; // always ends in "/"

/** asset('racing/car/hero.glb') or asset('/racing/car/hero.glb') -> '<base>racing/car/hero.glb'. Full URLs are kept. */
export function asset(path) {
  if (/^[a-z]+:/i.test(path) || path.startsWith('//')) return path;
  return BASE + path.replace(/^\/+/, '');
}
