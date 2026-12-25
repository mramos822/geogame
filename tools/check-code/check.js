// Finds variables that don't exist anywhere (the kind of bug that silently hid
// the group results table) plus syntax errors. Every js/ file is a classic
// <script> sharing one global scope, so all files are analyzed together.
//
// First time:  cd tools/check-code && npm install
// Usage (repo root):  node tools/check-code/check.js            -> web
//                     node tools/check-code/check.js crazy-build -> CrazyGames
// Exits with 1 if something is broken.
const fs = require('fs'), path = require('path');
const acorn = require('acorn'), escope = require('eslint-scope');

const repo = path.resolve(__dirname, '..', '..');
const root = path.join(repo, process.argv[2] || '.');
const html = fs.readFileSync(path.join(root, fs.existsSync(path.join(root, 'play/index.html')) ? 'play/index.html' : 'index.html'), 'utf8');

// Browser + third-party globals the game uses.
const known = new Set([...Object.getOwnPropertyNames(globalThis), ...(
  'arguments window document localStorage sessionStorage location history navigator screen self parent top ' +
  'Image Audio Element HTMLElement HTMLMediaElement Node NodeFilter DOMParser FileReader Path2D DOMMatrix FontFace CSS ' +
  'CustomEvent KeyboardEvent MouseEvent PointerEvent ResizeObserver MutationObserver IntersectionObserver ' +
  'AudioContext webkitAudioContext OffscreenCanvas createImageBitmap getComputedStyle matchMedia visualViewport ' +
  'requestAnimationFrame cancelAnimationFrame requestIdleCallback addEventListener removeEventListener ' +
  'innerWidth innerHeight scrollTo alert confirm open close supabase THREE gtag adsbygoogle'
).split(' ')]);

const sources = [];
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
  const src = (m[1].match(/\bsrc="([^"]+)"/) || [])[1];
  if (src && src.startsWith('lib/')) continue; // third-party, minified
  if (!src) {
    if (!/type="(?!text\/javascript|module)/.test(m[1])) sources.push({ name: 'index.html (inline script)', code: m[2], line: html.slice(0, m.index).split('\n').length - 1 });
  } else if (!/^(https?:)?\/\//.test(src)) {
    const rel = src.split('?')[0], file = path.join(root, rel);
    if (fs.existsSync(file)) sources.push({ name: rel, code: fs.readFileSync(file, 'utf8'), line: 0 });
    else sources.push({ name: rel, missing: true });
  }
}

const errors = [], warnings = [], parsed = [];
for (const s of sources) {
  if (s.missing) { errors.push(`${s.name}  file loaded by the page but missing on disk`); continue; }
  try {
    const ast = acorn.parse(s.code, { ecmaVersion: 'latest', locations: true, ranges: true });
    parsed.push({ ...s, ast, scope: escope.analyze(ast, { ecmaVersion: 2022, sourceType: 'script' }).globalScope });
  } catch (e) { errors.push(`${s.name}  syntax error: ${e.message}`); }
}
for (const p of parsed) {
  p.scope.variables.forEach(v => known.add(v.name));
  for (const m of p.code.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=[^=]/g)) known.add(m[1]);
  for (const m of p.code.matchAll(/defineProperty\(window,\s*'([\w$]+)'/g)) known.add(m[1]);
}

// Names tested with `typeof x` in the same file can't throw where guarded: only warn.
function typeofNames(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach(n => typeofNames(n, out));
  else if (node && typeof node === 'object') {
    if (node.type === 'UnaryExpression' && node.operator === 'typeof' && node.argument.type === 'Identifier') out.add(node.argument.name);
    for (const k in node) if (k !== 'loc' && k !== 'range') typeofNames(node[k], out);
  }
  return out;
}
for (const p of parsed) {
  const guarded = typeofNames(p.ast);
  for (const ref of p.scope.through) {
    const { name, loc } = ref.identifier;
    if (known.has(name)) continue;
    const msg = `${p.name}:${loc.start.line + p.line}  ${name} does not exist`;
    const list = guarded.has(name) ? warnings : errors;
    if (!list.includes(msg)) list.push(msg);
  }
}

console.log(`${parsed.length} scripts checked`);
if (warnings.length) console.log(`\nWarnings (guarded with typeof):\n  ${warnings.join('\n  ')}`);
console.log(errors.length ? `\nERRORS:\n  ${errors.join('\n  ')}` : '\nNo errors');
process.exitCode = errors.length ? 1 : 0;
