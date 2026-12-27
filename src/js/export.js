import { toast } from './dom.js';
import { state, charById, sceneTitle } from './store.js';
import { buildPlan, humanizeCues } from './unreal.js';
import { buildSubtitles, toSrt } from './subtitles.js';

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const SCENE_PREFIX = /^(INT|EXT|EST|INT\.?\/EXT|I\/E)[.\s]/i;

function episodeInfo(ep) {
  const number = state.project.episodes.indexOf(ep) + 1;
  const series = state.project.series.title.trim() || 'Untitled Series';
  const title = ep.title.trim();
  const fileName = `${series} - E${String(number).padStart(2, '0')}${title ? ` - ${title}` : ''}`;
  return { number, series, title, fileName };
}

/** Split a leading "(beat)" off a line of dialogue. */
function splitParenthetical(text) {
  const m = text.match(/^\s*(\([^)\n]*\))\s*([\s\S]*)$/);
  return m ? { paren: m[1], text: m[2] } : { paren: null, text };
}

const sceneHeading = (scene, i) => (sceneTitle(scene) || `Scene ${i + 1}`).toUpperCase();
const characterCue = (line) => (charById(line.characterId)?.name.trim() || 'UNKNOWN').toUpperCase();

// ------------------------------------------------------------- Fountain --

export function toFountain(ep) {
  const { number, series, title } = episodeInfo(ep);
  const out = [
    `Title: ${series}`,
    `Episode: ${number}${title ? ` – ${title}` : ''}`,
    `Draft date: ${new Date().toLocaleDateString()}`,
    '',
  ];
  if (ep.synopsis.trim()) out.push(`= ${ep.synopsis.trim().replace(/\n+/g, ' ')}`, '');

  ep.scenes.forEach((scene, i) => {
    const heading = sceneHeading(scene, i);
    out.push(SCENE_PREFIX.test(heading) ? heading : `.${heading}`, '');
    for (const line of scene.lines) {
      const text = humanizeCues(line.text);
      if (!text) continue;
      if (line.type === 'direction') {
        // Force action when it could be mistaken for a character cue or heading.
        const forced = !/[a-z]/.test(text.split('\n')[0]) || /^[.!@~=#>\[]/.test(text);
        out.push(`${forced ? '!' : ''}${text}`, '');
      } else {
        const cue = characterCue(line);
        const { paren, text: body } = splitParenthetical(text);
        out.push(/^[A-Z]/.test(cue) ? cue : `@${cue}`);
        if (paren) out.push(paren);
        // Blank lines inside a speech need two spaces in Fountain.
        if (body) out.push(body.replace(/\n\s*\n/g, '\n  \n'));
        out.push('');
      }
    }
  });
  return `${out.join('\n').trimEnd()}\n`;
}

// ------------------------------------------------------------------ PDF --

export function toPrintHtml(ep) {
  const { number, series, title } = episodeInfo(ep);
  const body = [];
  body.push(
    `<section class="pdf-title-page"><h1>${esc(series)}</h1><p>Episode ${number}</p>` +
      (title ? `<p class="pdf-ep-title">“${esc(title)}”</p>` : '') +
      `<p class="pdf-date">${esc(new Date().toLocaleDateString())}</p></section>`,
  );
  ep.scenes.forEach((scene, i) => {
    body.push(`<h2 class="pdf-scene-heading">${i + 1}. ${esc(sceneHeading(scene, i))}</h2>`);
    for (const line of scene.lines) {
      const text = humanizeCues(line.text);
      if (!text) continue;
      if (line.type === 'direction') {
        body.push(`<p class="pdf-action">${esc(text)}</p>`);
      } else {
        const { paren, text: speech } = splitParenthetical(text);
        body.push(
          `<div class="pdf-speech"><div class="pdf-cue">${esc(characterCue(line))}</div>` +
            (paren ? `<div class="pdf-paren">${esc(paren)}</div>` : '') +
            (speech ? `<div class="pdf-dialogue">${esc(speech)}</div>` : '') +
            '</div>',
        );
      }
    }
  });
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(series)}</title><style>
  @page { size: letter; margin: 1in 0; }
  body { font-family: 'Courier Prime', 'Courier New', Courier, monospace; font-size: 12pt; line-height: 1.2; color: #000; margin: 0; padding: 0 1in 0 1.5in; }
  .pdf-title-page { text-align: center; padding-top: 3in; break-after: page; }
  .pdf-title-page h1 { font-size: 12pt; font-weight: bold; text-transform: uppercase; margin: 0 0 1.5em; }
  .pdf-title-page p { margin: 0 0 0.6em; }
  .pdf-title-page .pdf-date { margin-top: 3em; }
  .pdf-scene-heading { font-size: 12pt; font-weight: bold; margin: 2em 0 1em; break-after: avoid; }
  .pdf-action { margin: 0 0 1em; white-space: pre-wrap; }
  .pdf-speech { margin: 0 0 1em; break-inside: avoid; }
  .pdf-cue { margin-left: 2.2in; }
  .pdf-paren { margin-left: 1.6in; margin-right: 2in; }
  .pdf-dialogue { margin-left: 1in; margin-right: 1.5in; white-space: pre-wrap; }
  </style></head><body>${body.join('\n')}</body></html>`;
}

// -------------------------------------------------------------- actions --

export async function exportFountain(ep) {
  const { fileName } = episodeInfo(ep);
  try {
    const file = await window.scripto.exportText({
      name: fileName,
      content: toFountain(ep),
      extension: 'fountain',
      label: 'Fountain Screenplay',
    });
    if (file) toast(`Exported ${file.split(/[\\/]/).pop()}`);
  } catch (err) {
    console.error(err);
    toast('Export failed. See the developer console for details.');
  }
}

export async function exportPdf(ep) {
  const { fileName } = episodeInfo(ep);
  try {
    const file = await window.scripto.exportPdf({ name: fileName, html: toPrintHtml(ep) });
    if (file) toast(`Exported ${file.split(/[\\/]/).pop()}`);
  } catch (err) {
    console.error(err);
    toast('Export failed. See the developer console for details.');
  }
}

/** The episode as a .ueplan.json file for the Unreal importer (unreal/import_scripto.py). */
export async function exportUnreal(ep) {
  const { number, fileName } = episodeInfo(ep);
  const plan = buildPlan(state.project, ep, { episodeNumber: number });
  try {
    const file = await window.scripto.exportText({
      name: `${fileName}.ueplan`,
      content: `${JSON.stringify(plan, null, 2)}\n`,
      extension: 'json',
      label: 'Unreal Sequence Plan',
    });
    if (!file) return;
    const n = plan.warnings.length;
    toast(`Exported ${file.split(/[\\/]/).pop()}${n ? ` with ${n} warning${n === 1 ? '' : 's'}: ${plan.warnings[0].message}${n > 1 ? ' …' : ''}` : ''}`);
    if (n) console.warn('Unreal export warnings:', plan.warnings.map((w) => w.message).join('\n'));
  } catch (err) {
    console.error(err);
    toast('Export failed. See the developer console for details.');
  }
}

/** The episode's dialogue as an .srt subtitle file, timed by estimate (see subtitles.js). */
export async function exportSubtitles(ep) {
  const { fileName } = episodeInfo(ep);
  const subs = buildSubtitles(state.project, ep);
  if (!subs.length) {
    toast('This episode has no dialogue to subtitle.');
    return;
  }
  try {
    const file = await window.scripto.exportText({
      name: fileName,
      content: toSrt(subs),
      extension: 'srt',
      label: 'SubRip Subtitles',
    });
    if (file) toast(`Exported ${file.split(/[\\/]/).pop()}: ${subs.length} subtitles, timing estimated`);
  } catch (err) {
    console.error(err);
    toast('Export failed. See the developer console for details.');
  }
}
