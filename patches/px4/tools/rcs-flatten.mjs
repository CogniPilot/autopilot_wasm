#!/usr/bin/env node
// Ours, Apache-2.0.
// Flattens PX4's posix startup (etc/init.d-posix/rcS and every file it sources) into the flat startup file the
// WebAssembly build runs in-process: one PX4 command per line. It interprets the shell subset rcS uses, against
// the build's own parameter defaults (parameters.json) and the parameter changes the script itself makes, for a
// fresh start (no saved parameters). Anything outside that subset fails with its file and line.
//
// Dropped, and recorded in the output's header: parameters this build doesn't have, commands for modules this
// build doesn't have, and the modules named with --omit.
//
// node rcs-flatten.mjs --build <PX4 build dir> --autostart <id> [--omit mavlink,...] [--env NAME=VALUE ...]
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';

const args = process.argv.slice(2), opt = {env: {}, omit: []};
for (let i = 0; i < args.length; i++) {
  const a = args[i], v = args[++i];
  if (a === '--build') opt.build = v;
  else if (a === '--autostart') opt.autostart = v;
  else if (a === '--omit') opt.omit = v.split(',').filter(Boolean);
  else if (a === '--env') { const k = v.indexOf('='); opt.env[v.slice(0, k)] = v.slice(k + 1); }
  else throw new Error('unknown argument ' + a);
}
if (!opt.build || !opt.autostart) throw new Error('usage: --build <dir> --autostart <id> [--omit a,b] [--env K=V]');

class Unsupported extends Error {}
const fail = (at, what) => { throw new Unsupported(`${at.file}:${at.line}: ${what}`); };

// ---- inputs ----
const root = opt.build.replace(/\/$/, '') + '/';
const read = new Map(); // file -> sha256 of what was read
const readText = path => { const t = readFileSync(path, 'utf8'); read.set(path.slice(root.length), createHash('sha256').update(t).digest('hex')); return t; };
const paramList = JSON.parse(readText(root + 'parameters.json')).parameters;
const params = new Map(paramList.map(p => [p.name, {def: Number(p.default), value: undefined}]));
const modules = new Set(readdirSync(root + 'bin').filter(n => n.startsWith('px4-') && n !== 'px4-alias.sh').map(n => n.slice(4)));
const out = [], dropped = [], assumed = [];
const vars = {px4_instance: '0', R: root, PATH: root + 'etc/init.d-posix', SYS_AUTOSTART: '', ...opt.env, PX4_SYS_AUTOSTART: opt.autostart};

// ---- lines ----
function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && q !== "'") { i++; continue; }
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}
function splitSemis(s) { // top-level ';' separates commands; ';;' is kept as its own item
  const parts = []; let q = null, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && q !== "'") { cur += c + (s[i + 1] ?? ''); i++; continue; }
    if (q) { if (c === q) q = null; cur += c; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === ';') { parts.push(cur); if (s[i + 1] === ';') { parts.push(';;'); i++; } cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts.map(p => p.trim()).filter(Boolean);
}
function load(path) {
  const lines = [];
  readText(path).split('\n').forEach((raw, k) => {
    for (const text of splitSemis(stripComment(raw))) lines.push({text, at: {file: path.slice(root.length), line: k + 1}});
  });
  return lines;
}

// ---- words and expansion ----
function words(s, at) { // shell words, quotes kept for expansion
  const ws = []; let cur = '', q = null, any = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") { if (c === "'") q = null; else cur += '\u0001' + c; continue; }
    if (c === '\\') { cur += '\u0001' + (s[++i] ?? ''); any = true; continue; }
    if (q === '"') { if (c === '"') q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; any = true; continue; }
    if (/\s/.test(c)) { if (cur || any) ws.push(cur); cur = ''; any = false; continue; }
    if (c === '$' && s[i + 1] === '(') { // keep $( ... ) whole
      let depth = 0, j = i + 1;
      for (; j < s.length; j++) { if (s[j] === '(') depth++; if (s[j] === ')' && --depth === 0) break; }
      cur += s.slice(i, j + 1); i = j; continue;
    }
    cur += c;
  }
  if (q) fail(at, 'unterminated quote');
  if (cur || any) ws.push(cur);
  return ws;
}
const lit = s => s.replace(/\u0001(.)/g, '$1');
function expand(w, at) {
  let s = '';
  for (let i = 0; i < w.length; i++) {
    const c = w[i];
    if (c === '\u0001') { s += '\u0001' + w[++i]; continue; }
    if (c !== '$') { s += c; continue; }
    if (w.startsWith('$((', i)) {
      const j = w.indexOf('))', i); const e = expand(w.slice(i + 3, j), at).replace(/[A-Za-z_]\w*/g, name => vars[name] ?? '0');
      if (!/^[\d\s+\-*/()]+$/.test(e)) fail(at, 'arithmetic ' + e);
      s += String(Function('return (' + e + ')')()); i = j + 1; continue;
    }
    if (w[i + 1] === '(') {
      let depth = 0, j = i + 1;
      for (; j < w.length; j++) { if (w[j] === '(') depth++; if (w[j] === ')' && --depth === 0) break; }
      s += substitute(w.slice(i + 2, j), at); i = j; continue;
    }
    if (w[i + 1] === '{') {
      const j = w.indexOf('}', i), body = w.slice(i + 2, j), m = body.match(/^(\w+)(?:(:?)([=+-])(.*))?$/);
      if (!m) fail(at, 'expansion ${' + body + '}');
      const set = m[1] in vars, given = m[2] === ':' ? set && vars[m[1]] !== '' : set; // ':' also treats empty as unset
      let v = vars[m[1]] ?? '';
      if (m[3] === '+') v = given ? lit(expand(m[4], at)) : '';
      else if (m[3] && !given) { v = lit(expand(m[4], at)); if (m[3] === '=') vars[m[1]] = v; }
      s += v; i = j; continue;
    }
    const m = w.slice(i + 1).match(/^(\w+|\d)/);
    if (!m) { s += '$'; continue; }
    s += vars[m[1]] ?? ''; i += m[1].length;
  }
  return s;
}
const value = name => { const p = params.get(name); return p.value ?? p.def; };
function substitute(cmd, at) {
  const w = words(cmd, at).map(x => lit(expand(x, at)));
  if (w[0] === 'param' && w[1] === 'show' && w[2] === '-q' && w.length === 4) {
    if (!params.has(w[3])) { // PX4's param show -q prints nothing for a parameter it doesn't have
      assumed.push(`${at.file}:${at.line}: $(param show -q ${w[3]}) is empty (no ${w[3]} in this build)`); return '';
    }
    return String(value(w[3]));
  }
  if (w[0] === 'basename' && w.length === 2) return basename(w[1]);
  fail(at, 'command substitution $(' + cmd + ')');
}

// ---- evaluation ----
function test(w, at) {
  const neg = w[0] === '!'; if (neg) w = w.slice(1);
  let r;
  if (w.length === 2 && (w[0] === '-z' || w[0] === '-n')) r = (w[1] === '') === (w[0] === '-z');
  else if (w.length === 2 && (w[0] === '-e' || w[0] === '-f')) {
    if (w[1].startsWith(root)) r = existsSync(w[1]);
    else { r = false; assumed.push(`${at.file}:${at.line}: [ ${w[0]} ${w[1]} ] is false (a fresh start has no saved files)`); }
  } else if (w.length === 3 && (w[1] === '=' || w[1] === '!=')) r = (w[0] === w[2]) === (w[1] === '=');
  else if (w.length === 3 && /^-(eq|ne|gt|lt|ge|le)$/.test(w[1])) {
    const [a, b] = [Number(w[0]), Number(w[2])]; if (Number.isNaN(a) || Number.isNaN(b)) fail(at, 'numeric test on ' + w.join(' '));
    r = {'-eq': a === b, '-ne': a !== b, '-gt': a > b, '-lt': a < b, '-ge': a >= b, '-le': a <= b}[w[1]];
  } else if (w.length === 1) r = w[0] !== '';
  else fail(at, 'test [ ' + w.join(' ') + ' ]');
  return neg ? !r : r;
}
function globRe(p) { // a shell pattern (already expanded; escaped characters are literal) as a RegExp
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\u0001') { re += p[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    re += c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}
// Runs a simple command (words already expanded) and returns its exit status as a boolean.
function command(w, at, raw) {
  if (w.length === 0) return true;
  if (w[w.length - 1] === '&') w = w.slice(0, -1);
  const [cmd, ...rest] = w;
  if (cmd === '[') { if (rest[rest.length - 1] !== ']') fail(at, 'unclosed ['); return test(rest.slice(0, -1), at); }
  if (cmd === 'true') return true;
  if (cmd === 'false') return false;
  if (cmd === 'echo') return true;
  if (cmd === 'set' && rest.length >= 1 && rest[0] !== '+e' && rest[0] !== '-e') {
    if (rest.length === 1 && rest[0].includes('=')) { const k = rest[0].indexOf('='); vars[rest[0].slice(0, k)] = rest[0].slice(k + 1); }
    else vars[rest[0]] = rest.slice(1).join(' ');
    return true;
  }
  if (cmd === 'set') return true; // set +e
  if (cmd === '.' ) { source(rest[0], at); return true; }
  if (cmd === 'exit') throw {exit: Number(rest[0] ?? 0), at};
  if (cmd === 'param') return param(rest, at, raw);
  if (cmd === 'replay' && !vars.replay && (rest[0] === 'tryapplyparams' || rest[0] === 'trystart')) {
    // Replay is set up only by the 'replay' environment variable (Replay.cpp, isSetup); without it,
    // tryapplyparams returns -1 and trystart has nothing to start.
    dropped.push(`${at.file}:${at.line}: replay ${rest[0]} (no 'replay' log, so it ${rest[0] === 'tryapplyparams' ? 'fails' : 'does nothing'})`);
    return rest[0] !== 'tryapplyparams';
  }
  if (opt.omit.includes(cmd)) { dropped.push(`${at.file}:${at.line}: ${w.join(' ')} (omitted: --omit ${cmd})`); return true; }
  if (!modules.has(cmd)) {
    if (/^[a-z_][a-z0-9_]*$/.test(cmd) && rest.length >= 1 && /^(start|stop|status|play|tryapplyparams|trystart|boot_complete|stream)$/.test(rest[0])) {
      dropped.push(`${at.file}:${at.line}: ${w.join(' ')} (no ${cmd} module in this build)`); return true;
    }
    fail(at, 'command ' + cmd);
  }
  out.push({text: w.join(' '), at});
  return true; // a module command is assumed to succeed at run time
}
function param(rest, at) {
  const [sub, ...a] = rest, flags = a.filter(x => /^-\w$/.test(x)), [name, val] = a.filter(x => !/^-\w$/.test(x));
  const emit = () => out.push({text: ['param', ...rest].join(' '), at});
  switch (sub) {
    case 'compare': case 'greater': {
      if (!params.has(name)) return false; // PX4's param returns an error for a missing parameter
      return sub === 'compare' ? value(name) === Number(val) : value(name) > Number(val);
    }
    case 'set': case 'set-default': {
      if (!params.has(name)) { dropped.push(`${at.file}:${at.line}: param ${rest.join(' ')} (no ${name} in this build)`); return true; }
      if (sub === 'set') params.get(name).value = Number(val); else params.get(name).def = Number(val);
      emit(); return true;
    }
    case 'reset_all': case 'reset': {
      const keep = a.map(globRe), all = sub === 'reset_all';
      for (const [n, p] of params) if (all ? !keep.some(re => re.test(n)) : keep.some(re => re.test(n))) p.value = undefined;
      emit(); return true;
    }
    case 'select': case 'select-backup': case 'import': case 'status': case 'save': emit(); return true;
    default: fail(at, 'param ' + sub);
  }
  void flags;
}

// ---- blocks ----
function parse(lines, i, ends) { // -> [nodes, index of the terminating line]
  const nodes = [];
  while (i < lines.length) {
    const {text, at} = lines[i], first = text.split(/\s+/)[0];
    if (ends.includes(first) || (ends.includes(')') && /\)$/.test(text) && !text.startsWith('if') && !text.includes('$('))) return [nodes, i];
    if (first === 'if') {
      const node = {kind: 'if', arms: [], at}; let cond = text.slice(3), j = i + 1;
      for (;;) {
        if (lines[j]?.text !== 'then') fail(lines[j]?.at ?? at, 'expected then');
        const [body, k] = parse(lines, j + 1, ['elif', 'else', 'fi']);
        node.arms.push({cond, body});
        const t = lines[k].text;
        if (t.startsWith('elif')) { cond = t.slice(5); j = k + 1; continue; }
        if (t === 'else') { const [eb, m] = parse(lines, k + 1, ['fi']); node.else = eb; i = m + 1; break; }
        i = k + 1; break;
      }
      nodes.push(node); continue;
    }
    if (first === 'for') {
      const m = text.match(/^for (\w+) in (.*)$/); if (!m || lines[i + 1]?.text !== 'do') fail(at, 'for loop form');
      const [body, k] = parse(lines, i + 2, ['done']); nodes.push({kind: 'for', name: m[1], list: m[2], body, at}); i = k + 1; continue;
    }
    if (first === 'case') {
      const m = text.match(/^case (.*) in$/); if (!m) fail(at, 'case form');
      const node = {kind: 'case', word: m[1], arms: [], at}; let j = i + 1;
      while (lines[j].text !== 'esac') {
        const pm = lines[j].text.match(/^(.*?)\)\s*(.*)$/); if (!pm) fail(lines[j].at, 'case pattern');
        const extra = pm[2] ? [{text: pm[2], at: lines[j].at}] : [];
        const [body, k] = parse(lines, j + 1, [';;', 'esac']);
        node.arms.push({pats: pm[1].split('|').map(s => s.trim()), body: [...parse(extra, 0, [])[0], ...body]});
        j = lines[k].text === ';;' ? k + 1 : k;
      }
      nodes.push(node); i = j + 1; continue;
    }
    if (/^env \| while /.test(text)) { // the PX4_PARAM_* environment loop
      let depth = 0, j = i + 1;
      if (lines[j].text === 'do') j++;
      for (; j < lines.length; j++) { if (lines[j].text === 'done' && depth-- === 0) break; if (/^(for|while)\b/.test(lines[j].text) || / while /.test(lines[j].text)) depth++; }
      nodes.push({kind: 'envparams', at}); i = j + 1; continue;
    }
    nodes.push({kind: 'simple', text, at}); i++;
  }
  return [nodes, i];
}
function cond(text, at) { // an if/elif condition: a command, possibly negated
  const t = text.replace(/;?\s*then$/, '').trim();
  if (t.startsWith('! ')) return !cond(t.slice(2), at);
  const first = t.split(/\s+/)[0];
  if (modules.has(first) && !['param', 'replay'].includes(first) && !opt.omit.includes(first))
    assumed.push(`${at.file}:${at.line}: "${t}" succeeds (a module start is taken to work; a failure shows at run time)`);
  return simple(t, at);
}
function simple(text, at) {
  for (const op of ['&&', '||']) {
    const k = text.indexOf(' ' + op + ' ');
    if (k > 0) { const left = simple(text.slice(0, k), at); return op === '&&' ? left && simple(text.slice(k + 4), at) : left || simple(text.slice(k + 4), at); }
  }
  const ws = words(text, at);
  if (ws.length === 1 && /^\w+=/.test(ws[0])) { const k = ws[0].indexOf('='); vars[ws[0].slice(0, k)] = lit(expand(ws[0].slice(k + 1), at)); return true; }
  return command(ws.map(w => lit(expand(w, at))), at, text);
}
function run(nodes) {
  for (const n of nodes) {
    if (n.kind === 'simple') simple(n.text, n.at);
    else if (n.kind === 'if') {
      const arm = n.arms.find(a => cond(a.cond, n.at));
      run(arm ? arm.body : n.else ?? []);
    } else if (n.kind === 'for') {
      for (const w of words(n.list, n.at).map(x => expand(x, n.at))) {
        let items = [lit(w)];
        if (/\*/.test(w.replace(/\u0001./g, ''))) {
          const dir = lit(w).slice(0, lit(w).lastIndexOf('/')), re = globRe(w.slice(w.lastIndexOf('/') + 1));
          items = existsSync(dir) ? readdirSync(dir).filter(f => re.test(f)).sort().map(f => dir + '/' + f) : [lit(w)];
        }
        for (const item of items) { vars[n.name] = item; run(n.body); }
      }
    } else if (n.kind === 'case') {
      const w = lit(expand(words(n.word, n.at)[0], n.at));
      const arm = n.arms.find(a => a.pats.some(p => globRe(expand(words(p, n.at)[0] ?? '', n.at)).test(w)));
      if (arm) run(arm.body);
    } else if (n.kind === 'envparams') {
      if (Object.keys(opt.env).some(k => k.startsWith('PX4_PARAM_'))) fail(n.at, 'PX4_PARAM_* variables are not supported; set them in the airframe');
    }
  }
}
function source(name, at) {
  if (name === 'px4-alias.sh') { assumed.push(`${at.file}:${at.line}: px4-alias.sh maps "set NAME VALUE" to an assignment, and px4_instance is 0`); return; }
  let path = name;
  if (!name.includes('/')) path = vars.PATH.split(':').map(d => join(d, name)).find(existsSync) ?? fail(at, 'cannot find ' + name);
  if (!existsSync(path)) fail(at, 'cannot find ' + path);
  run(parse(load(path), 0, [])[0]);
}

// ---- main ----
try {
  try { source(root + 'etc/init.d-posix/rcS', {file: '(start)', line: 0}); }
  catch (e) { if (e.exit === undefined) throw e; if (e.exit !== 0) fail(e.at, 'the startup exits with ' + e.exit); }
} catch (e) {
  if (e instanceof Unsupported) { console.error('rcs-flatten: ' + e.message); process.exit(2); }
  throw e;
}
const lines = [
  `# PX4 startup, flat form, generated by rcs-flatten.mjs from <build>/etc/init.d-posix/rcS.`,
  `# Inputs: SYS_AUTOSTART ${opt.autostart}; env ${JSON.stringify(opt.env)}; omitted modules ${JSON.stringify(opt.omit)}; a fresh start.`,
  ...[...read].map(([f, h]) => `# read ${f} sha256 ${h}`),
  ...assumed.map(s => '# assumed: ' + s),
  ...dropped.map(s => '# dropped: ' + s),
];
let last = '';
for (const {text, at} of out) { if (at.file !== last) { lines.push('', '# ' + at.file); last = at.file; } lines.push(text); }
process.stdout.write(lines.join('\n') + '\n');
