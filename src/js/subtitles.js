// Subtitles: an episode's dialogue as an .srt file, with estimated timing.
//
// Nothing has been recorded yet, so the timing is the same estimate the Unreal export uses
// (unreal.js): 2.5 spoken words a second, at least a second a line, a short gap after each
// line, and a beat for each stage direction written as prose. Scenes follow one another
// with no gap, rounded to whole frames as the Unreal episode sequence does, so the file
// lines up with that sequence.
//
// Pure functions only: no DOM, no store imports, so it runs under `node --test`.

import { buildPlan, defaultUnreal } from './unreal.js';

/** Characters in one row of a subtitle, and rows in one subtitle: the usual broadcast limits. */
export const MAX_ROW_CHARS = 42;
export const MAX_ROWS = 2;

/** Python's round(), which the Unreal importer uses: halves go to the even number. */
function roundHalfEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** What gets shown: no (beat) or (whispering), no line breaks. Cues are already gone. */
export function subtitleText(text) {
  return String(text ?? '')
    .replace(/\([^)\n]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?;:…])/g, '$1')
    .trim();
}

/** Words packed into pieces of at most `max` characters. A longer word stands alone. */
function packWords(text, max) {
  const out = [];
  let cur = '';
  for (const w of text.split(' ')) {
    if (cur && cur.length + 1 + w.length > max) {
      out.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Split a line into pieces that fit on screen, one subtitle each. Breaks fall between
 * sentences where they can, otherwise between words.
 */
export function splitSubtitle(text, max = MAX_ROW_CHARS * MAX_ROWS) {
  const chunks = [];
  let cur = '';
  for (const s of text.split(/(?<=[.!?…])\s+/)) {
    if (!s) continue;
    if (cur && cur.length + 1 + s.length <= max) {
      cur = `${cur} ${s}`;
      continue;
    }
    if (cur) chunks.push(cur);
    const pieces = packWords(s, max);
    cur = pieces.pop() || '';
    chunks.push(...pieces);
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/** One subtitle's text over at most two rows, broken near the middle. */
export function wrapRows(text, max = MAX_ROW_CHARS) {
  if (text.length <= max) return text;
  let best = -1;
  let bestScore = Infinity;
  for (let i = text.indexOf(' '); i >= 0; i = text.indexOf(' ', i + 1)) {
    const top = i;
    const bottom = text.length - i - 1;
    // Prefer both rows fitting, then the most even pair.
    const score = (Math.max(top, bottom) > max ? 1000 : 0) + Math.abs(top - bottom);
    if (score < bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best < 0 ? text : `${text.slice(0, best)}\n${text.slice(best + 1)}`;
}

/**
 * The episode's subtitles: [{ start, end, text }] in seconds from the start of the episode,
 * text with \n between rows. Only dialogue is subtitled; stage directions still take their time.
 */
export function buildSubtitles(project, ep) {
  const plan = buildPlan(project, ep, { exportedAt: '' });
  const fps = Number(plan.fps) || defaultUnreal().fps;
  const subs = [];
  let offset = 0;
  for (const scene of plan.scenes) {
    for (const e of scene.events) {
      if (e.kind !== 'dialogue') continue;
      const text = subtitleText(e.text);
      if (!text) continue;
      // A long line becomes several subtitles, sharing its time by length.
      const chunks = splitSubtitle(text);
      const total = chunks.reduce((n, c) => n + c.length, 0);
      let t = offset + e.t;
      for (const c of chunks) {
        const dur = (e.dur * c.length) / total;
        subs.push({ start: t, end: t + dur, text: wrapRows(c) });
        t += dur;
      }
    }
    offset += Math.max(1, roundHalfEven(scene.duration * fps)) / fps;
  }
  return subs;
}

/** 83.5 → "00:01:23,500" */
export function srtTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function toSrt(subs) {
  return subs.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`).join('\n');
}
