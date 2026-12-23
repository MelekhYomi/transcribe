'use strict';
const TOKEN = document.querySelector('meta[name=app-token]').content;
const view = document.getElementById('view');
let generation = 0;      // changes on every screen change, so old timers stop
let flush = null;        // saves unsaved editor text before leaving
let editorPage = null;   // the contenteditable page, when the editor is open

/* --- Dark theme --- */
const themeKey = 'transcribe-theme';
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const toggle = document.getElementById('themeToggle');
  if (toggle) {
    toggle.textContent = theme === 'dark' ? '☀️' : '🌙';
    toggle.title = theme === 'dark' ? 'Light theme' : 'Dark theme';
  }
  try { localStorage.setItem(themeKey, theme); } catch {}
}
function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.body.classList.add('theme-shift');
  setTimeout(() => document.body.classList.remove('theme-shift'), 420);
  const toggle = document.getElementById('themeToggle');
  if (toggle) { toggle.classList.remove('spin-once'); void toggle.offsetWidth; toggle.classList.add('spin-once'); }
  applyTheme(next);
}
function initTheme() {
  let theme = null;
  try { theme = localStorage.getItem(themeKey); } catch {}
  if (!theme) theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  applyTheme(theme);
}

/* --- Small motion helpers: toasts and click ripples --- */
function toast(message, kind = 'ok') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const item = h('div', { class: 'toast ' + kind, role: kind === 'err' ? 'alert' : 'status' }, message);
  box.append(item);
  while (box.children.length > 3) box.firstElementChild.remove();
  setTimeout(() => {
    item.classList.add('out');
    item.addEventListener('animationend', () => item.remove(), { once: true });
    setTimeout(() => item.remove(), 400); // in case animations are disabled
  }, 3200);
}
document.addEventListener('pointerdown', e => {
  const target = e.target.closest && e.target.closest('button, .button');
  if (!target || target.disabled || target.classList.contains('is-disabled')) return;
  const rect = target.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 1.15;
  const ink = document.createElement('span');
  ink.className = 'ripple';
  ink.style.width = ink.style.height = size + 'px';
  ink.style.left = (e.clientX - rect.left - size / 2) + 'px';
  ink.style.top = (e.clientY - rect.top - size / 2) + 'px';
  target.append(ink);
  ink.addEventListener('animationend', () => ink.remove(), { once: true });
  setTimeout(() => ink.remove(), 800);
});

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (value === true) el.setAttribute(key, '');
    else if (value !== false && value != null) el.setAttribute(key, value);
  }
  el.append(...children.flat().filter(c => c != null && c !== false));
  return el;
}

async function api(path, options = {}) {
  const headers = { 'X-Token': TOKEN };
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.json);
  }
  let response;
  try { response = await fetch('/api' + path, { ...options, headers }); }
  catch { throw new Error('The app is not responding. Close this window and open Transcribe again.'); }
  if (response.status === 403) throw new Error('The app was restarted. Press F5 to reload.');
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

const clock = s => {
  s = Math.floor(s);
  const m = Math.floor(s / 60) % 60, hours = Math.floor(s / 3600);
  const mm = String(m).padStart(2, '0'), ss = String(s % 60).padStart(2, '0');
  return hours ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
};
const title = text => h('h1', {}, text);
const errorBox = () => h('div', { class: 'error', role: 'alert', hidden: true });
function fail(box, error) { box.textContent = error.message; box.hidden = false; }
const field = (name, control) => h('label', {}, name, control);
function select(options, value) {
  const el = h('select', {}, Object.entries(options).map(([v, t]) => h('option', { value: v }, t)));
  if (value) el.value = value;
  return el;
}
const QUALITY = { standard: 'Standard (offline)', higher: 'Higher (offline, slower)', quick: 'Quick (offline, for slower computers)' };
const link = (pid, meta, screen) => `#/${screen}/${pid}/${meta.versions.length}`;

/* 1. Add audio */
async function newScreen() {
  const { languages, projects } = await api('/projects');
  const error = errorBox();
  const file = h('input', { type: 'file', accept: '.mp3,.wav,.m4a,.mp4,.ogg,.flac,.aac,.webm', 'aria-label': 'Audio or video file' });
  const chosen = h('div', { class: 'muted drop-hint' }, 'MP3, WAV, M4A or MP4');
  const language = select(languages, 'en'), quality = select(QUALITY, 'standard');
  let picked = null;
  const pick = f => {
    picked = f;
    chosen.textContent = f ? `Selected: ${f.name}` : 'MP3, WAV, M4A or MP4';
    chosen.classList.toggle('is-picked', !!f);
    start.disabled = !f;
    chosen.classList.remove('flash'); void chosen.offsetWidth; chosen.classList.add('flash');
  };
  file.addEventListener('change', () => pick(file.files[0]));
  const drop = h('section', { class: 'card drop' },
    h('div', { class: 'drop-icon', 'aria-hidden': 'true' }, '↑'),
    h('h2', {}, 'Drop your audio or video here'), chosen, file);
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files[0]); });
  const start = h('button', { class: 'primary', disabled: true, onclick: async () => {
    start.disabled = true; start.textContent = 'Adding file…'; error.hidden = true;
    const body = new FormData();
    body.append('file', picked); body.append('language', language.value); body.append('quality', quality.value);
    try { const r = await api('/projects', { method: 'POST', body }); location.hash = `#/job/${r.id}`; }
    catch (e) { fail(error, e); start.disabled = false; start.textContent = 'Start transcription'; }
  } }, 'Start transcription');
  const statusName = p => ({ queued: 'Waiting', transcribing: `Transcribing · ${p.progress}%`, paused: 'Paused',
    ready: 'Ready to review', failed: 'Failed', cancelled: 'Cancelled' }[p.status] || p.status);
  const recent = projects.slice(0, 5).map(p => h('div', { class: 'card item recent-item' },
    h('a', { href: p.status === 'ready' && p.versions.length ? link(p.id, p, 'edit') : `#/job/${p.id}` }, p.name),
    h('span', { class: 'muted' }, `${p.duration ? clock(p.duration) + ' · ' : ''}${statusName(p)}`)));
  return [title('New transcription'), error, drop,
    h('section', { class: 'card' }, h('div', { class: 'row spread new-options' },
      h('div', { class: 'row' }, field('Language', language), field('Accuracy', quality)), start)),
    ...(projects.length ? [h('h2', { class: 'recent-title' }, 'Recent'), ...recent] : [])];
}

/* My transcripts */
async function libraryScreen() {
  const { projects } = await api('/projects');
  const error = errorBox();
  const names = { queued: 'Waiting', transcribing: 'Transcribing', paused: 'Paused', ready: 'Ready', failed: 'Failed', cancelled: 'Cancelled' };
  const selected = new Set();
  const bulk = h('div', { class: 'row spread', hidden: true },
    h('span', { class: 'muted' }, `${selected.size} selected`),
    h('button', { class: 'primary', onclick: async () => {
      const ids = [...selected];
      try {
        const r = await api('/batch/retry', { method: 'POST', json: { ids } });
        let ok = 0, skipped = 0, failed = 0;
        for (const res of r.results) {
          if (res.ok) ok++;
          else if (res.skipped) skipped++;
          else failed++;
        }
        error.textContent = `Re-ran ${ok}, skipped ${skipped} (already processing), failed ${failed}.`;
        error.hidden = false;
        toast(`Batch re-run: ${ok} started, ${skipped} skipped, ${failed} failed.`);
        setTimeout(() => error.hidden = true, 4000);
        selected.clear();
        render();
      } catch (e) { fail(error, e); }
    } }, 'Re-run selected'));
  const rows = projects.map(p => {
    const active = ['queued', 'transcribing', 'paused'].includes(p.status);
    const checkbox = h('input', { type: 'checkbox', onclick: e => {
      if (e.target.checked) selected.add(p.id); else selected.delete(p.id);
      e.target.closest('.card').classList.toggle('is-selected', e.target.checked);
      bulk.hidden = selected.size === 0;
      bulk.firstElementChild.textContent = `${selected.size} selected`;
      const hint = document.getElementById('selectHint');
      if (hint) hint.hidden = selected.size === 0 || projects.length === 0;
    }});
    return h('div', { class: 'card item' },
      checkbox,
      h('a', { href: p.status === 'ready' ? link(p.id, p, 'edit') : `#/job/${p.id}` }, p.name),
      h('div', { class: 'row' },
        h('span', { class: 'muted' }, `${p.duration ? clock(p.duration) + ' · ' : ''}${names[p.status]} · ${new Date(p.created * 1000).toLocaleDateString()}`),
        active ? h('span', { class: 'muted' }, '—') : h('button', { class: 'button', onclick: async () => {
          try {
            await api(`/projects/${p.id}/retry`, { method: 'POST', json: { quality: p.quality } });
            render();
          } catch (e) { fail(error, e); }
        } }, 'Re-run'),
        h('button', { class: 'danger', onclick: async () => {
          if (!confirm(`Delete "${p.name}" and its audio copy? This cannot be undone.`)) return;
          try { await api(`/projects/${p.id}`, { method: 'DELETE' }); selected.delete(p.id); render(); } catch (e) { fail(error, e); }
        } }, 'Delete')));
  });
  return [title('My transcripts'), error, bulk,
    h('p', { class: 'muted', hidden: selected.size === 0 && projects.length > 0, id: 'selectHint' }, 'Select transcripts to re-run them in bulk.'),
    rows.length ? rows : h('p', {}, 'Nothing yet. Start a new transcription.')];
}

/* 2. Live progress */
async function jobScreen(pid) {
  const mine = generation;
  const error = errorBox();
  const languages = await api('/projects').then(d => d.languages).catch(() => ({}));
  const heading = title('Transcribing…'), pct = h('strong', { class: 'pct' }, '0% complete');
  const detail = h('span', { class: 'muted' });
  const bar = h('progress', { max: 100, value: 0, 'aria-label': 'Transcription progress' });
  const step = (number, label) => h('li', { class: 'step' },
    h('span', { class: 'step-n' }, `${number}.`), h('span', { class: 'step-label' }, label),
    h('span', { class: 'step-tick', 'aria-hidden': 'true' }, '✓'));
  const stepLoaded = step(1, 'Audio loaded'), stepTranscribe = step(2, 'Transcribing'),
    stepFormat = step(3, 'Formatting'), stepEdit = step(4, 'Ready to edit');
  const steps = h('ol', { class: 'steps', 'aria-label': 'Transcription stages' },
    stepLoaded, stepTranscribe, stepFormat, stepEdit);
  const inputCard = h('section', { class: 'card input-card' },
    h('h2', {}, 'Input'),
    h('div', { class: 'input-name' }),
    h('div', { class: 'muted', 'data-k': 'length' }), h('div', { class: 'muted', 'data-k': 'language' }),
    h('div', { class: 'muted', 'data-k': 'accuracy' }),
    h('div', { class: 'job-actions' }));
  const inputName = inputCard.querySelector('.input-name'), inputLength = inputCard.querySelector('[data-k=length]'),
    inputLanguage = inputCard.querySelector('[data-k=language]'), inputAccuracy = inputCard.querySelector('[data-k=accuracy]'),
    actions = inputCard.querySelector('.job-actions');
  const liveEmpty = h('p', { class: 'muted live-empty' }, 'Transcript lines will appear here as they are recognised.');
  const liveLines = h('div', { class: 'live-lines' }, liveEmpty);
  const liveFoot = h('div', { class: 'live-foot' });
  const live = h('section', { class: 'card live live-card', 'aria-label': 'Live transcript' },
    h('h2', {}, 'Live transcript'), liveLines, liveFoot);
  const act = name => async () => {
    try { await api(`/projects/${pid}/${name}`, { method: 'POST', json: {} }); if (name === 'retry') render(); }
    catch (e) { fail(error, e); }
  };
  const pause = h('button', { class: 'wide', onclick: act('pause') }, 'Pause');
  const resume = h('button', { class: 'wide', onclick: act('resume') }, 'Resume');
  const cancel = h('button', { class: 'wide danger', onclick: act('cancel') }, 'Cancel');
  const retry = h('button', { class: 'wide', onclick: act('retry') }, 'Run again');
  const open = h('a', { class: 'button primary is-disabled', 'aria-disabled': 'true' }, 'Open in editor (when finished)');
  actions.append(pause, resume, cancel, retry);
  liveFoot.append(open);
  let count = 0, processed = 0;
  const etaText = seconds => {
    if (seconds < 45) return 'less than a minute left';
    const minutes = Math.max(1, Math.round(seconds / 60));
    return `about ${minutes} minute${minutes === 1 ? '' : 's'} left`;
  };
  async function poll() {
    if (mine !== generation) return;
    try {
      const { project: p, segments } = await api(`/projects/${pid}?since=${count}`);
      if (mine !== generation) return;
      error.hidden = true;
      const active = ['queued', 'transcribing', 'paused'].includes(p.status);
      const duration = p.duration || 0;
      const finished = p.status === 'ready';
      const fileName = p.name + (p.audio ? p.audio.slice(5) : ''); // 'audio.mp3' -> '.mp3'
      heading.textContent = finished ? p.name : `Transcribing ${fileName}`;
      bar.value = p.progress;
      pct.textContent = `${p.progress}% complete`;
      /* Remember how far we got: later polls only return new segments. */
      if (p.processed != null) processed = Number(p.processed) || processed;
      if (segments.length) processed = Math.max(processed, Number(segments[segments.length - 1].end) || 0);
      const parts = [];
      if (finished) parts.push(duration ? `Transcript ready · ${clock(duration)}` : 'Transcript ready');
      else if (p.status === 'queued') parts.push(p.message || 'Waiting to start');
      else {
        if (duration && p.status !== 'paused') parts.push(`${clock(processed)} of ${clock(duration)} processed`);
        if (p.eta != null) parts.push(etaText(p.eta));
        else if (p.message) parts.push(p.message);
      }
      detail.textContent = parts.join(' · ');
      inputName.textContent = p.name;
      inputLength.textContent = `Length ${duration ? clock(duration) : '—'}`;
      inputLanguage.textContent = `Language: ${languages[p.language] || p.language || '—'}`;
      inputAccuracy.textContent = `Accuracy: ${QUALITY[p.quality] || p.quality || '—'}`;
      /* 4-step tracker */
      stepLoaded.className = 'step' + (p.status === 'queued' ? ' active' : ' done');
      stepTranscribe.className = 'step' + (finished ? ' done' : active || ['failed', 'cancelled'].includes(p.status) ? ' active' : '');
      if (['paused', 'failed', 'cancelled'].includes(p.status)) stepTranscribe.classList.add('warn');
      stepFormat.className = 'step' + (finished ? ' done' : '');
      stepEdit.className = 'step' + (finished ? ' active done' : '');
      bar.classList.toggle('is-active', p.status === 'transcribing');
      /* Empty-state wording for the live transcript */
      if (liveEmpty.isConnected) {
        liveEmpty.textContent = finished ? 'Transcription finished. Open the editor to read the transcript.'
          : ['failed', 'cancelled'].includes(p.status) ? (p.message || 'Transcription did not finish. Run again to retry.')
            : 'Transcript lines will appear here as they are recognised.';
      }
      /* live lines */
      if (segments.length) {
        liveLines.querySelector('.live-empty')?.remove();
        const follow = liveLines.scrollHeight - liveLines.scrollTop - liveLines.clientHeight < 40;
        for (const s of segments) liveLines.append(h('div', { class: 'live-line' },
          h('span', { class: 'stamp' }, `[${clock(s.start)}]`), ' ', s.text));
        liveLines.querySelectorAll('.live-line.is-last').forEach(el => el.classList.remove('is-last'));
        liveLines.lastElementChild?.classList.add('is-last');
        if (follow && segments.length) liveLines.scrollTop = liveLines.scrollHeight;
      }
      count += segments.length;
      pause.hidden = !['queued', 'transcribing'].includes(p.status);
      resume.hidden = p.status !== 'paused';
      cancel.hidden = !active; retry.hidden = active || finished;
      const canOpen = p.versions.length > 0 && !active;
      open.textContent = finished || (!active && p.versions.length) ? 'Open in editor' : 'Open in editor (when finished)';
      open.classList.toggle('is-disabled', !canOpen);
      open.setAttribute('aria-disabled', canOpen ? 'false' : 'true');
      if (p.versions.length) open.href = link(pid, p, 'edit');
      if (!active) return;
    } catch (e) {
      fail(error, e);
      if (mine === generation) setTimeout(poll, 1500);
      return;
    }
    setTimeout(poll, 1000);
  }
  setTimeout(poll, 0);
  return [heading, error,
    h('section', { class: 'card progress-card' },
      h('div', { class: 'row spread' }, pct, detail), bar, steps),
    h('div', { class: 'job-grid' }, inputCard, live)];
}

/* 3. Editor */
async function editScreen(pid, number) {
  const [{ project }, doc] = await Promise.all([api(`/projects/${pid}`), api(`/projects/${pid}/versions/${number}`)]);
  const error = errorBox(), saved = h('span', { class: 'muted saved-state', role: 'status' }, 'Saved');
  const page = h('div', { class: 'page', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Transcript', spellcheck: 'true' });
  page.innerHTML = doc.html; // cleaned by the app before it was stored
  editorPage = page;

  /* Speaker + timestamp header above each paragraph. The header is a non-editable
     span that is stripped again before saving, so the stored transcript stays clean. */
  function decorate() {
    for (const el of page.querySelectorAll('p, li')) {
      const linked = el.hasAttribute('data-start') || el.getAttribute('data-speaker');
      let meta = el.querySelector(':scope > .para-meta');
      if (!linked) { if (meta) meta.remove(); continue; }
      if (!meta) {
        meta = h('span', { class: 'para-meta', contenteditable: 'false' },
          h('span', { class: 'para-speaker' }), ' ', h('span', { class: 'para-time' }));
        el.insertBefore(meta, el.firstChild);
      }
      const speakerName = el.getAttribute('data-speaker') || 'Speaker';
      const start = el.getAttribute('data-start');
      const when = start != null && start !== '' && Number.isFinite(Number(start)) ? clock(Number(start)) : '';
      const sp = meta.querySelector('.para-speaker'), tm = meta.querySelector('.para-time');
      if (sp.textContent !== speakerName) sp.textContent = speakerName;
      if (tm.textContent !== when) tm.textContent = when;
      tm.hidden = !when;
    }
  }
  function serialized() {
    const copy = page.cloneNode(true);
    copy.querySelectorAll('.para-meta').forEach(el => el.remove());
    return copy.innerHTML;
  }

  let timer = null, dirty = false, chain = Promise.resolve();
  function save() {
    clearTimeout(timer);
    if (!dirty) return chain;
    dirty = false;
    const html = serialized();
    chain = chain.then(() => api(`/projects/${pid}/versions/${number}`, { method: 'PUT', json: { html } }))
      .then(() => {
        saved.textContent = dirty ? 'Saving…' : 'Saved';
        saved.classList.toggle('saving', dirty);
        if (!dirty) { saved.classList.remove('flash'); void saved.offsetWidth; saved.classList.add('flash'); }
        error.hidden = true;
      })
      .catch(e => { dirty = true; saved.textContent = 'Not saved'; saved.classList.remove('saving'); fail(error, e); });
    return chain;
  }
  const changed = () => {
    decorate();
    dirty = true; saved.textContent = 'Saving…'; saved.classList.add('saving');
    clearTimeout(timer); timer = setTimeout(save, 800);
  };
  page.addEventListener('input', changed);
  page.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
  page.addEventListener('drop', e => e.preventDefault());
  flush = async () => { await save(); return !dirty; };

  const command = (name, value) => { page.focus(); document.execCommand(name, false, value); changed(); };
  const tool = (text, name, label) => h('button', { 'aria-label': label || text, onmousedown: e => e.preventDefault(), onclick: () => command(name) }, text);
  const style = select({ p: 'Normal text', h1: 'Heading 1', h2: 'Heading 2' });
  style.setAttribute('aria-label', 'Paragraph style');
  style.addEventListener('change', () => command('formatBlock', style.value));

  /* find and replace */
  const find = h('input', { id: 'find', 'aria-label': 'Find', placeholder: 'Find' });
  const swap = h('input', { id: 'swap', 'aria-label': 'Replace with', placeholder: 'Replace with' });
  const result = h('span', { class: 'muted', role: 'status' });
  function matches() {
    const wanted = find.value.toLowerCase(), found = [];
    if (!wanted) return found;
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest('.para-meta')) continue;
      const text = node.data.toLowerCase();
      for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + wanted.length)) found.push([node, i]);
    }
    return found;
  }
  function choose([node, i]) {
    const range = document.createRange();
    range.setStart(node, i); range.setEnd(node, i + find.value.length);
    page.focus();
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    node.parentElement.scrollIntoView({ block: 'nearest' });
  }
  let position = 0;
  const finder = h('div', { id: 'finder', class: 'row toolbar', hidden: true }, find, swap,
    h('button', { onclick: () => {
      const found = matches();
      if (!found.length) { result.textContent = 'No match'; return; }
      position %= found.length; choose(found[position]);
      result.textContent = `${position + 1} of ${found.length}`; position++;
    } }, 'Find next'),
    h('button', { onclick: () => {
      const found = matches();
      for (const match of found.reverse()) {
        choose(match);
        if (swap.value) document.execCommand('insertText', false, swap.value);
        else document.execCommand('delete');
      }
      if (found.length) changed();
      result.textContent = `${found.length} replaced`;
    } }, 'Replace all'), result);

  /* audio transport */
  const audio = h('audio', { preload: 'metadata', src: `/api/projects/${pid}/audio?token=${encodeURIComponent(TOKEN)}` });
  audio.hidden = true;
  const totalDuration = () => Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (Number(project.duration) || 0);
  const seek = h('input', { type: 'range', class: 'seek', min: 0, max: 0, step: 0.05, value: 0, 'aria-label': 'Audio position' });
  const timing = h('span', { class: 'muted time' }, '00:00 / 00:00');
  function updateClock() {
    const dur = totalDuration(), now = audio.currentTime || 0;
    timing.textContent = `${clock(now)} / ${dur ? clock(dur) : '--:--'}`;
    if (document.activeElement !== seek) {
      if (dur && Number(seek.max) !== dur) seek.max = dur;
      seek.value = now;
    }
    seek.style.setProperty('--fill', dur ? `${Math.min(100, 100 * now / dur)}%` : '0%');
  }
  audio.addEventListener('loadedmetadata', updateClock);
  audio.addEventListener('durationchange', updateClock);
  seek.addEventListener('input', () => { audio.currentTime = Number(seek.value); updateClock(); });
  const safePlay = () => { const p = audio.play(); if (p && p.catch) p.catch(() => {}); };
  const playBtn = h('button', { class: 'primary play-btn', 'aria-label': 'Play', onclick: () => { if (audio.paused) safePlay(); else audio.pause(); } }, 'Play');
  audio.addEventListener('play', () => { playBtn.textContent = 'Pause'; playBtn.setAttribute('aria-label', 'Pause'); playBtn.classList.add('is-playing'); });
  audio.addEventListener('pause', () => {
    playBtn.textContent = 'Play'; playBtn.setAttribute('aria-label', 'Play'); playBtn.classList.remove('is-playing');
    page.querySelectorAll('.playing,.current-word').forEach(el => el.classList.remove('playing', 'current-word'));
  });
  audio.addEventListener('ended', () => { playBtn.textContent = 'Play'; playBtn.classList.remove('is-playing'); });
  const back = h('button', { onmousedown: e => e.preventDefault(), onclick: () => { audio.currentTime = Math.max(0, audio.currentTime - 5); updateClock(); } }, 'Back 5s');
  const forward = h('button', { onmousedown: e => e.preventDefault(), onclick: () => { audio.currentTime = Math.min(totalDuration() || Infinity, audio.currentTime + 5); updateClock(); } }, 'Forward 5s');
  // Click a word to jump to that word; click a paragraph to jump to its start.
  page.addEventListener('click', e => {
    const word = e.target.closest('span[data-start]');
    const line = word || e.target.closest('p[data-start], h1[data-start], h2[data-start], li[data-start]');
    if (line) { audio.currentTime = Number(line.dataset.start); if (audio.paused) safePlay(); updateClock(); }
  });
  const speed = select({ '0.75': '0.75x', '1': '1x', '1.25': '1.25x', '1.5': '1.5x' }, '1');
  speed.setAttribute('aria-label', 'Playback speed');
  speed.addEventListener('change', () => { audio.playbackRate = Number(speed.value); });

  /* speaker names */
  let block = null;
  const speaker = h('select', { class: 'tool-select', 'aria-label': 'Speaker names', title: 'Speaker for the current paragraph' },
    h('option', { value: '' }, 'Speaker names'),
    ...['Speaker 1', 'Speaker 2', 'Interviewer', 'Other'].map(v => h('option', { value: v }, v)),
    h('option', { value: '__custom' }, 'Custom name…'));
  function ensureSpeakerOption(name) {
    if (!name || [...speaker.options].some(o => o.value === name)) return;
    speaker.insertBefore(h('option', { value: name }, name), speaker.querySelector('option[value="__custom"]'));
  }
  speaker.addEventListener('change', () => {
    if (speaker.value === '__custom') {
      const custom = (prompt('Name for this speaker:') || '').trim();
      if (!custom) { speaker.value = block?.getAttribute('data-speaker') || ''; return; }
      ensureSpeakerOption(custom);
      speaker.value = custom;
    }
    if (!block) { toast('Click inside a paragraph first.', 'err'); speaker.value = ''; return; }
    if (speaker.value) block.setAttribute('data-speaker', speaker.value);
    else block.removeAttribute('data-speaker');
    decorate(); remember(); changed();
  });
  function remember() {
    const selection = getSelection();
    if (!selection.anchorNode || !page.contains(selection.anchorNode)) return;
    const node = selection.anchorNode;
    block = (node.nodeType === 1 ? node : node.parentElement).closest('p, li');
    const name = block?.getAttribute('data-speaker') || '';
    if (name) ensureSpeakerOption(name);
    speaker.value = name;
  }
  page.addEventListener('keyup', remember); page.addEventListener('mouseup', remember);

  let currentWordEl = null;
  audio.addEventListener('timeupdate', () => {
    updateClock();
    const t = audio.currentTime;
    // Highlight the current word (word-level timestamps).
    let currentWord = null;
    for (const el of page.querySelectorAll('span[data-start]')) {
      const s = Number(el.dataset.start), e = Number(el.dataset.end);
      if (!e) continue;
      el.classList.remove('current-word');
      if (s <= t && t < e) currentWord = el;
    }
    if (currentWord && !audio.paused) {
      currentWord.classList.add('current-word');
      currentWordEl = currentWord;
    } else if (!audio.paused && currentWordEl) {
      currentWordEl.classList.remove('current-word');
      currentWordEl = null;
    }
    // Highlight the current paragraph (block-level timestamps).
    let currentBlock = null;
    for (const el of page.querySelectorAll('p[data-start], h1[data-start], h2[data-start], li[data-start]')) {
      el.classList.remove('playing');
      if (Number(el.dataset.start) <= t + .1) currentBlock = el;
    }
    if (currentBlock && !audio.paused) currentBlock.classList.add('playing');
  });

  const versions = select(Object.fromEntries(project.versions.map(v =>
    [v.n, `Version ${v.n}`])), String(number));
  versions.setAttribute('aria-label', 'Version');
  const shownVersion = project.versions.find(v => String(v.n) === String(number));
  versions.title = `Version ${number}${shownVersion ? ` (${shownVersion.quality})` : ''}`;
  versions.addEventListener('change', () => { location.hash = `#/edit/${pid}/${versions.value}`; });
  const again = select({ standard: 'Standard', higher: 'Higher', quick: 'Quick' }, project.quality);
  again.setAttribute('aria-label', 'Accuracy for running again');
  again.title = 'Accuracy used when you run again';
  const rerun = h('button', { onclick: async () => {
    try {
      await save();
      await api(`/projects/${pid}/retry`, { method: 'POST', json: { quality: again.value } });
      location.hash = `#/job/${pid}`;
    } catch (e) { fail(error, e); }
  } }, 'Run again');
  const restore = h('button', { class: 'toolbar-link', onclick: () => {
    if (!confirm('Replace your edits in this version with the original transcript?')) return;
    page.innerHTML = doc.original; decorate(); changed();
  } }, 'Restore original');
  decorate();
  updateClock();

  return [
    h('div', { class: 'row spread editor-head' }, title(project.name),
      h('div', { class: 'row editor-actions' }, saved,
        h('a', { class: 'button', href: link(pid, project, 'notes') }, 'AI notes'),
        versions, again, rerun,
        h('a', { class: 'button accent', href: `#/review/${pid}/${number}` }, 'AI correction'),
        h('a', { class: 'button primary', href: `#/export/${pid}/${number}` }, 'Export'))),
    error,
    h('div', { class: 'row toolbar editor-toolbar', role: 'toolbar', 'aria-label': 'Formatting' },
      tool('Undo', 'undo'), tool('Redo', 'redo'), style,
      tool('B', 'bold', 'Bold'), tool('I', 'italic', 'Italic'), tool('U', 'underline', 'Underline'),
      tool('Bullets', 'insertUnorderedList'), tool('Numbering', 'insertOrderedList'),
      h('button', { onmousedown: e => e.preventDefault(), onclick: () => { finder.hidden = !finder.hidden; if (!finder.hidden) find.focus(); } }, 'Find and replace'),
      speaker,
      h('span', { class: 'toolbar-gap' }), restore),
    finder, h('div', { class: 'sheet' }, page),
    h('div', { class: 'row player transport' }, back, playBtn, forward, seek, timing, speed, audio)];
}

/* 4. AI correction */
const squash = text => text.replace(/\s+/g, '');
function applyChange(html, change) {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  const wanted = squash(change.before), flatWanted = wanted;
  for (const el of body.querySelectorAll('p,h1,h2,li')) {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('ul,ol').forEach(x => x.remove());
    const text = copy.textContent;
    const flat = squash(text);
    const at = flat.indexOf(flatWanted);
    if (at < 0) continue;
    let updated;
    if (flat === flatWanted) {
      updated = change.after;
    } else {
      // Find the real character range in the paragraph that matches the squashed phrase.
      const positions = [];
      for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i])) positions.push(i);
      const start = positions[at], end = positions[at + flatWanted.length - 1] + 1;
      updated = text.slice(0, start) + change.after + text.slice(end);
    }
    const lists = [...el.children].filter(x => x.matches('ul,ol'));
    el.textContent = updated;
    el.append(...lists);
    return body.innerHTML;
  }
  return null;
}

async function reviewScreen(pid, number) {
  const mine = generation;
  const error = errorBox(), progress = h('span', { class: 'muted', role: 'status' });
  const list = h('div', { class: 'suggestion-list' },
    h('p', { class: 'muted empty-note' }, 'No suggestions yet. Click "Check this transcript" to look for corrections.'));
  const audio = h('audio', { preload: 'metadata', src: `/api/projects/${pid}/audio?token=${encodeURIComponent(TOKEN)}` });
  let stopTimer = null, playingBtn = null;
  const stopClip = () => {
    clearTimeout(stopTimer);
    if (playingBtn) { playingBtn.classList.remove('is-playing'); playingBtn.textContent = 'Play audio'; playingBtn = null; }
  };
  audio.addEventListener('ended', stopClip);
  audio.addEventListener('pause', stopClip);
  const playClip = (seconds, button) => {
    stopClip();
    playingBtn = button; button.classList.add('is-playing'); button.textContent = 'Playing…';
    try { audio.currentTime = Number(seconds) || 0; } catch { /* not loaded yet; start from 0 */ }
    const started = audio.play();
    if (started && started.then) started.then(() => { stopTimer = setTimeout(() => { audio.pause(); stopClip(); }, 6000); })
      .catch(() => { stopClip(); toast('Could not play the audio.', 'err'); });
  };
  let chain = Promise.resolve(), offset = 0, found = 0;
  function row(change) {
    const state = h('strong', { role: 'status', 'data-state': 'Pending' }, 'Pending');
    const finish = text => { state.textContent = text; state.dataset.state = text; accept.disabled = reject.disabled = playBtn.disabled = true; };
    const accept = h('button', { class: 'primary', onclick: () => {
      accept.disabled = reject.disabled = playBtn.disabled = true;
      chain = chain.then(async () => {
        const doc = await api(`/projects/${pid}/versions/${number}`);
        const html = applyChange(doc.html, change);
        if (html === null) return finish('Skipped: paragraph has changed');
        await api(`/projects/${pid}/versions/${number}`, { method: 'PUT', json: { html } });
        finish('Accepted'); toast('Suggestion accepted.');
      }).catch(e => { fail(error, e); accept.disabled = reject.disabled = playBtn.disabled = false; });
    } }, 'Accept');
    const reject = h('button', { class: 'danger', onclick: () => { stopClip(); finish('Rejected'); } }, 'Reject');
    const playBtn = h('button', { class: 'button', onclick: () => playClip(change.start, playBtn) }, 'Play audio');
    const meta = [change.category || 'Suggestion', change.time].filter(Boolean).join(' · ');
    return h('section', { class: 'card suggestion' },
      h('div', { class: 'suggestion-meta muted' }, meta),
      change.large && h('div', { class: 'error' }, 'Large change: listen to the audio before accepting.'),
      h('div', { class: 'suggestion-body' },
        h('div', { class: 'suggestion-texts' },
          h('div', { class: 'suggestion-line' }, h('span', { class: 'line-label' }, 'Original: '), h('del', {}, change.before)),
          h('div', { class: 'suggestion-line' }, h('span', { class: 'line-label' }, 'Suggested: '), h('ins', {}, change.after))),
        h('div', { class: 'suggestion-actions' }, state, playBtn, reject, accept)));
  }
  const check = h('button', { class: 'primary', onclick: async () => {
    check.disabled = true; error.hidden = true;
    try {
      while (offset !== null && mine === generation) {
        progress.textContent = `Checking from paragraph ${offset + 1}… this can take a few minutes.`;
        const r = await api(`/projects/${pid}/versions/${number}/suggest`, { method: 'POST', json: { offset } });
        if (!found && r.suggestions.length) list.querySelector('.empty-note')?.remove();
        found += r.suggestions.length;
        if (r.suggestions.length) list.append(...r.suggestions.map(row));
        offset = r.next;
      }
      progress.textContent = `Finished. ${found} suggestion(s).`;
      toast(`AI correction finished: ${found} suggestion(s).`);
    } catch (e) { fail(error, e); progress.textContent = 'Stopped.'; check.disabled = false; check.textContent = 'Continue checking'; }
  } }, 'Check this transcript');
  return [h('div', { class: 'row spread review-head' }, title('AI correction'),
      h('a', { class: 'button primary', href: `#/edit/${pid}/${number}` }, 'Done, back to editor')),
    h('p', { class: 'muted review-hint' }, 'Nothing changes until you accept it. An accepted paragraph loses bold, italic and underline. Your original transcript is kept.'),
    error, h('div', { class: 'row' }, check, progress), list, audio];
}

/* 5. Export */
async function exportScreen(pid, number) {
  const { project } = await api(`/projects/${pid}`);
  const done = h('div', { class: 'notice', role: 'status', hidden: true }, 'Download started. Look in your Downloads folder.');
  const formats = { docx: 'Word document (.docx)', pdf: 'PDF (.pdf)', txt: 'Plain text (.txt)' };
  let chosen = 'docx';
  const radios = Object.entries(formats).map(([value, label], index) => h('label', { class: 'inline choice' },
    h('input', { type: 'radio', name: 'export-format', value, checked: index === 0,
      onchange: () => { chosen = value; } }), label));
  const name = h('input', { value: `${project.name} - transcript` });
  const speakers = h('input', { type: 'checkbox', checked: true });
  const stamps = h('input', { type: 'checkbox' });
  const original = h('input', { type: 'checkbox' });
  return [title(`Export: ${project.name}`), h('section', { class: 'card narrow export-card' },
    h('div', { class: 'field-group' }, h('span', { class: 'group-label' }, 'Format'),
      h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Format' }, ...radios)),
    h('div', { class: 'field-group' }, h('span', { class: 'group-label' }, 'Include'),
      h('div', { class: 'choices' },
        h('label', { class: 'inline choice' }, speakers, 'Speaker names'),
        h('label', { class: 'inline choice' }, stamps, 'Timestamps'),
        h('label', { class: 'inline choice' }, original, 'Export the original transcript (without my edits)'))),
    field('File name', name),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => {
      const query = new URLSearchParams({ token: TOKEN, format: chosen, name: name.value,
        timestamps: stamps.checked ? 1 : 0, speakers: speakers.checked ? 1 : 0, original: original.checked ? 1 : 0 });
      h('a', { href: `/api/projects/${pid}/versions/${number}/export?${query}`, download: '' }).click();
      done.hidden = false;
      toast('Download started. Check your Downloads folder.');
    } }, 'Save file'),
    h('a', { class: 'text-link', href: `#/edit/${pid}/${number}` }, 'Back to editor'),
    h('a', { class: 'text-link', href: `#/notes/${pid}/${number}` }, 'AI notes')), done)];
}

/* 6. Search across all transcripts */
async function searchScreen() {
  const qInput = h('input', { id: 'searchq', placeholder: 'Search all transcripts…', 'aria-label': 'Search' });
  const error = errorBox();
  const results = h('div', { id: 'searchresults' });
  let timer = null;
  const run = async () => {
    const q = qInput.value.trim();
    results.replaceChildren();
    if (!q) {
      results.append(h('p', { class: 'muted' }, 'Type a word or phrase to search.'));
      return;
    }
    try {
      const data = await api(`/search?q=${encodeURIComponent(q)}`);
      if (!data.results.length) {
        results.append(h('p', { class: 'muted' }, 'No matches for “', h('span', {}, q), '”'));
        return;
      }
      for (const r of data.results) {
        const projectCard = h('section', { class: 'card' }, h('h2', {}, r.name));
        for (const ver of r.versions) {
          const verBox = h('div', { class: 'card' },
            h('h3', {}, `Version ${ver.version} (${ver.quality})`));
          for (const m of ver.matches) {
            const snippet = h('div', { class: 'card item', style: 'margin-top:8px' });
            const inner = h('div', {});
            inner.innerHTML = m.snippet; // server-rendered, contains only <mark>
            snippet.append(inner);
            snippet.append(h('div', { class: 'row' },
              h('span', { class: 'muted' }, `Paragraph ${m.paragraph + 1}`),
              h('a', { class: 'button', href: `#/edit/${r.pid}/${ver.version}` }, 'Open in editor')));
            verBox.append(snippet);
          }
          projectCard.append(verBox);
        }
        results.append(projectCard);
      }
    } catch (e) { fail(error, e); }
  };
  qInput.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 300); });
  return [title('Search transcripts'), error,
    h('section', { class: 'card narrow' }, field('Search all transcripts', qInput)),
    results];
}

/* 7. Notes — AI-generated structured meeting notes */
async function notesScreen(pid, number) {
  const error = errorBox();
  if (!pid) {
    // Reached from the top navigation: let the user pick which transcript to summarise.
    const projects = (await api('/projects')).filter(p => p.status === 'ready' && p.versions.length);
    const rows = projects.map(p => h('div', { class: 'card item' },
      h('a', { href: link(p.id, p, 'notes') }, p.name),
      h('span', { class: 'muted' }, `${p.versions.length} version${p.versions.length === 1 ? '' : 's'}`)));
    return [title('AI Notes'), error,
      h('p', { class: 'muted' }, 'Choose a transcript to generate meeting notes from.'),
      rows.length ? rows : h('p', {}, 'No finished transcripts yet. Transcribe a meeting first.')];
  }
  const meta = await api(`/projects/${pid}`);
  const projectName = meta.name;
  const version = Number(number) || meta.versions.length;
  number = version;
  const notesStatus = h('span', { class: 'muted', role: 'status' });
  const notesContainer = h('div', { id: 'notescontent' });

  function showSkeleton() {
    const block = () => h('div', { class: 'card' },
      h('div', { class: 'skeleton title' }),
      h('div', { class: 'skeleton w-70' }),
      h('div', { class: 'skeleton' }),
      h('div', { class: 'skeleton short' }));
    notesContainer.replaceChildren(block(), block());
  }

  const generate = h('button', { class: 'button primary', onclick: async () => {
    generate.disabled = true; generate.classList.add('busy'); error.hidden = true;
    notesStatus.textContent = 'Generating AI notes… this may take a minute.';
    showSkeleton();
    try {
      const r = await api(`/projects/${pid}/versions/${number}/notes`, { method: 'POST' });
      renderNotes(r.notes);
      notesStatus.textContent = 'Notes generated.';
      toast('AI notes generated.');
      setTimeout(() => { notesStatus.textContent = ''; }, 2500);
    } catch (e) {
      fail(error, e); notesStatus.textContent = '';
      notesContainer.replaceChildren(h('p', { class: 'muted' }, 'Notes could not be generated. Check the AI settings, then try again.'));
      toast('AI notes failed. See the message above.', 'err');
    } finally {
      generate.disabled = false; generate.classList.remove('busy');
    }
  } }, 'Generate AI notes');
  const refresh = h('button', { class: 'button', onclick: async () => {
    try {
      const r = await api(`/projects/${pid}/versions/${number}/notes`);
      renderNotes(r.notes);
      notesStatus.textContent = 'Notes loaded.';
      setTimeout(() => { notesStatus.textContent = ''; }, 2000);
    } catch (e) {
      if (e.status === 404 || /no notes/i.test(e.message || '')) {
        notesContainer.replaceChildren(h('p', { class: 'muted' }, 'No notes yet. Click "Generate AI notes" to create them.'));
      } else { fail(error, e); }
    }
  } }, 'Refresh');

  function renderNotes(notes) {
    notesContainer.replaceChildren();
    if (notes.overview) {
      notesContainer.append(h('div', { class: 'card' },
        h('h2', {}, 'Overview'),
        h('p', {}, notes.overview)));
    }
    if (notes.sections && notes.sections.length) {
      const secCard = h('div', { class: 'card' }, h('h2', {}, 'Key Sections'));
      for (const s of notes.sections) {
        secCard.append(h('div', {},
          h('h3', {}, s.heading || 'Section'),
          h('ul', { class: 'notes-bullets' }, ...(s.bullets || []).map(b => h('li', {}, b)))));
      }
      notesContainer.append(secCard);
    }
    if (notes.decisions && notes.decisions.length) {
      const decCard = h('div', { class: 'card' },
        h('div', { class: 'notes-card-head' }, h('h2', {}, 'Decisions'),
          h('span', { class: 'tag' }, `${notes.decisions.length} decision${notes.decisions.length === 1 ? '' : 's'}`)));
      for (const d of notes.decisions) {
        decCard.append(h('div', { class: 'item' },
          h('span', {}, d.decision || ''),
          h('span', { class: 'notes-tags' }, h('span', { class: 'tag who' }, `Aligned on: ${d.aligned_on || 'Team'}`))));
      }
      notesContainer.append(decCard);
    }
    if (notes.next_steps && notes.next_steps.length) {
      const nsCard = h('div', { class: 'card' },
        h('div', { class: 'notes-card-head' }, h('h2', {}, 'Next Steps / Action Items'),
          h('span', { class: 'tag' }, `${notes.next_steps.length} action${notes.next_steps.length === 1 ? '' : 's'}`)));
      for (const n of notes.next_steps) {
        nsCard.append(h('div', { class: 'item' },
          h('span', {}, n.task || ''),
          h('span', { class: 'notes-tags' },
            h('span', { class: 'tag who' }, n.assignee || 'Unassigned'),
            h('span', { class: 'tag due' }, n.due && n.due !== 'Not specified' ? `Due: ${n.due}` : 'No due date'))));
      }
      notesContainer.append(nsCard);
    }
    if (notes.details && notes.details.length) {
      const detCard = h('div', { class: 'card' }, h('h2', {}, 'Details'));
      for (const d of notes.details) {
        detCard.append(h('div', {}, h('h3', {}, d.topic || 'Topic'), h('p', {}, d.notes || '')));
      }
      notesContainer.append(detCard);
    }
  }

  return [title(`AI Notes: ${projectName}`), error,
    h('div', { class: 'row spread' },
      h('span', { class: 'muted' }, `Version ${number}`),
      h('div', { class: 'row' }, generate, refresh)),
    notesStatus,
    notesContainer];
}

/* 8. Settings */
async function settingsScreen() {
  const s = await api('/settings');
  const error = errorBox(), done = h('span', { class: 'muted', role: 'status' });
  const engine = select({ offline: 'Offline (no running cost)' }, 'offline');
  const device = select({ cpu: 'Processor (works on any computer)', cuda: 'NVIDIA graphics card (needs CUDA libraries)' }, s.device);
  const spelling = select({ British: 'British English', American: 'American English' }, s.spelling);
  const words = h('textarea', { rows: 4, placeholder: 'Names of people, places and terms' }); words.value = s.words;
  const provider = select({ ollama: 'On this computer (Ollama)', online: 'Online service (sends text over the internet)' }, s.ai_provider);
  const url = h('input', { value: s.ai_url }), model = h('input', { value: s.ai_model });
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: s.has_key ? 'Saved. Leave blank to keep it.' : '' });
  const clear = h('input', { type: 'checkbox' });
  provider.addEventListener('change', () => {
    const local = provider.value === 'ollama';
    url.value = local ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1';
    model.value = local ? 'llama3.1:8b' : '';
  });

  /* AI connection test — uses the saved settings, same as AI correction and AI notes */
  const aiStatus = h('span', { class: 'muted', role: 'status' });
  const aiTest = h('button', { class: 'button', onclick: async () => {
    aiTest.disabled = true; aiTest.classList.add('busy'); error.hidden = true;
    aiStatus.textContent = 'Contacting the AI service…';
    try {
      const r = await api('/ai/test', { method: 'POST', json: {} });
      const first = (r.reply || '').replace(/\s+/g, ' ').trim().slice(0, 70);
      aiStatus.textContent = `Replied with: ${first || '(empty reply)'}`;
      toast('AI connection works.');
    } catch (e) {
      aiStatus.textContent = e.message;
      toast('AI connection failed. Check the address, model and key.', 'err');
    } finally {
      aiTest.disabled = false; aiTest.classList.remove('busy');
    }
  } }, 'Test AI connection');

  /* Updates */
  const updateStatus = h('span', { class: 'muted', role: 'status' });
  const updateBtn = h('button', { class: 'button', onclick: async () => {
    updateBtn.disabled = true; updateBtn.classList.add('busy'); updateStatus.textContent = 'Checking…';
    try {
      const r = await api('/updates/check');
      if (r.error) { updateStatus.textContent = r.error; return; }
      if (r.update_available) {
        updateStatus.textContent = `Version ${r.latest} is available (you have ${r.current}).`;
        updateBtn.replaceWith(h('div', { class: 'row' },
          h('a', { class: 'button primary', href: r.download_url || r.release_url, target: '_blank', rel: 'noopener noreferrer' }, r.download_url ? 'Download update' : 'View release'),
          h('a', { class: 'button', href: r.release_url, target: '_blank', rel: 'noopener noreferrer' }, 'Release notes')));
      } else {
        updateStatus.textContent = `You're on the latest version (${r.current}).`;
      }
    } catch (e) { updateStatus.textContent = e.message; }
    finally { updateBtn.disabled = false; updateBtn.classList.remove('busy'); }
  } }, 'Check for updates');
  const updatesCard = h('section', { class: 'card narrow' },
    h('h2', {}, 'Updates'), h('p', {}, 'Check GitHub for a newer version of Transcribe.'),
    h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Current version: 0.2.0')),
    h('div', { class: 'row' }, updateBtn, updateStatus));

  /* Feedback opens a pre-filled GitHub issue — no account key needed inside the app */
  const feedbackMsg = h('textarea', { rows: 4, placeholder: 'What do you like, what could be better, or any bugs you found?' });
  const feedbackStatus = h('span', { class: 'muted', role: 'status' }, 'Opens GitHub with your message already filled in.');
  const feedbackLink = h('a', { class: 'button primary is-disabled', 'aria-disabled': 'true', target: '_blank', rel: 'noopener noreferrer' }, 'Send feedback');
  const syncFeedback = () => {
    const body = feedbackMsg.value.trim();
    feedbackLink.href = 'https://github.com/MelekhYomi/transcribe/issues/new?title=' +
      encodeURIComponent('Feedback from Transcribe 0.2.0') + '&body=' + encodeURIComponent(body);
    feedbackLink.classList.toggle('is-disabled', !body);
    feedbackLink.setAttribute('aria-disabled', body ? 'false' : 'true');
  };
  feedbackMsg.addEventListener('input', syncFeedback);
  feedbackLink.addEventListener('click', e => {
    if (!feedbackMsg.value.trim()) { e.preventDefault(); feedbackStatus.textContent = 'Please type something first.'; }
  });
  syncFeedback();
  const feedbackCard = h('section', { class: 'card narrow' },
    h('h2', {}, 'Send feedback'), h('p', {}, 'Feedback goes as a GitHub issue so we can track and reply to it.'),
    field('Your feedback', feedbackMsg),
    h('div', { class: 'row' }, feedbackLink, feedbackStatus));

  const save = h('button', { class: 'primary', onclick: async () => {
    try {
      const r = await api('/settings', { method: 'PUT', json: { device: device.value, spelling: spelling.value,
        words: words.value, ai_provider: provider.value, ai_url: url.value, ai_model: model.value,
        ai_key: key.value, clear_key: clear.checked } });
      key.value = ''; clear.checked = false;
      key.placeholder = r.has_key ? 'Saved. Leave blank to keep it.' : '';
      error.hidden = true; done.textContent = 'Saved';
      done.classList.remove('flash'); void done.offsetWidth; done.classList.add('flash');
      toast('Settings saved.');
    } catch (e) { fail(error, e); }
  } }, 'Save settings');

  return [title('Settings'), error,
    h('section', { class: 'card narrow' }, h('h2', {}, 'Transcription'),
      field('Engine', engine), field('Run on', device), field('Spelling', spelling),
      field('Names and special words (one per line)', words)),
    h('section', { class: 'card narrow' }, h('h2', {}, 'AI correction'),
      field('Where it runs', provider), field('Service address', url), field('Model name', model),
      field('Online account key (only for online use)', key),
      h('label', { class: 'inline' }, clear, 'Remove the saved key'),
      h('div', { class: 'row' }, aiTest), aiStatus,
      h('p', { class: 'muted setting-hint' }, 'Uses the saved settings. The same connection powers AI correction and AI notes.')),
    h('div', { class: 'row' }, save, done),
    updatesCard, feedbackCard];
}

const SCREENS = { new: newScreen, library: libraryScreen, job: jobScreen, edit: editScreen, review: reviewScreen, export: exportScreen, search: searchScreen, notes: notesScreen, settings: settingsScreen };

async function render() {
  const mine = ++generation;
  document.body.classList.add('is-loading');
  // Stop any audio from the screen we are leaving, even though its player leaves the page.
  document.querySelectorAll('#view audio').forEach(el => { try { el.pause(); } catch {} });
  if (flush) {
    const ok = await flush();
    if (!ok && !confirm('Your latest edits could not be saved. Leave anyway?')) {
      if (mine === generation) document.body.classList.remove('is-loading');
      return;
    }
    flush = null;
  }
  if (mine !== generation) return;
  const [name = 'new', pid, number] = location.hash.slice(2).split('/').filter(Boolean);
  const screen = SCREENS[name] || newScreen;
  const section = ['edit', 'review', 'export', 'job'].includes(name) ? 'library' : name;
  for (const a of document.querySelectorAll('[data-nav]'))
    a.toggleAttribute('aria-current', a.dataset.nav === section);
  try {
    const content = await screen(pid, Number(number));
    if (mine === generation) {
      view.replaceChildren(...content.flat());
      document.body.classList.remove('is-loading');
      view.scrollTop = 0; window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  } catch (e) {
    if (mine === generation) {
      document.body.classList.remove('is-loading');
      const box = errorBox(); fail(box, e); view.replaceChildren(box);
    }
  }
}

/* Keyboard shortcuts (work on the current screen) */
addEventListener('keydown', e => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key === 's') { e.preventDefault(); if (flush) flush(); }
  if (ctrl && e.key === 'f') {
    e.preventDefault();
    const finder = document.getElementById('finder');
    if (finder) { finder.hidden = false; const f = document.getElementById('find'); if (f) f.focus(); }
  }
  if (e.key === 'Escape') {
    const finder = document.getElementById('finder');
    if (finder && !finder.hidden) finder.hidden = true;
  }
  if (ctrl && editorPage && (e.key === 'b' || e.key === 'i' || e.key === 'u')) {
    e.preventDefault();
    editorPage.focus();
    document.execCommand({ b: 'bold', i: 'italic', u: 'underline' }[e.key]);
  }
});

addEventListener('hashchange', render);
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());
document.getElementById('themeToggle')?.addEventListener('click', toggleTheme);
setInterval(() => api('/settings').catch(() => {}), 60000); // tells the app the window is open
initTheme();
render();
