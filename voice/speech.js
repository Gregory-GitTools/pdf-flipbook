// Голос для чтения — перенос из Atlas (core/speech.js). Голос браузера: по-русски лучший из найденных —
// «естественные» онлайн-голоса (Edge: Svetlana/Dmitry Online), потом «Google русский» (Chrome), потом простые
// голоса Windows. Текст читается по предложениям: Chrome обрывает длинную фразу онлайн-голоса через ~15 с.
// **Свой голос** (Piper, voice/piper.js; выбор — в настройках, «voice.piper») читает русский текст сам:
// следующее предложение считается, пока звучит текущее; голос не загрузился или сломался — читает голос
// браузера. Текст на другом языке свой голос читает голосом этого языка (COUNTRY в voice/piper.js): ещё не
// скачан — сейчас читает голос браузера, а голос языка качается в фоне.
// Своё здесь: скорость чтения («voice.rate») и onPart(номер) — какое предложение зазвучало, чтобы помнить место
// и onPos(номер, знак) — до какого знака предложения дошёл голос, для курсора чтения (voice/timing.js)
import * as store from './storage.js';
import { timing, voiced } from './timing.js';

export const canSpeak = () => 'speechSynthesis' in window;
export const piperVoice = () => store.get('voice.piper');
export const rate = () => store.get('voice.rate', 1);
const voiceRank = v => (/natural|neural|online/i.test(v.name) ? 0 : /google/i.test(v.name) ? 1 : 2);
const norm = l => l.toLowerCase().replace('_', '-');

let status = () => {};
export const onStatus = fn => { status = fn; };

export function langVoice(lang = 'ru-RU') {
  if (!canSpeak()) return null;
  const base = norm(lang).split('-')[0];
  const exact = v => (norm(v.lang) === norm(lang) ? 0 : 1);
  return speechSynthesis.getVoices().filter(v => norm(v.lang).split('-')[0] === base)
    .sort((a, b) => exact(a) - exact(b) || voiceRank(a) - voiceRank(b))[0] || null;
}

// остановить речь — только если она идёт: на Android Chrome cancel() вплотную перед speak() глотает
// новую фразу (опыт travel-earth)
export function stopSpeech() {
  stopPiper();
  browserDone?.();
  if (canSpeak() && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
}

// предложения; длинные куски без точек (таблицы, подписи) режутся по ~200 знаков на границе слов
export function sentences(text) {
  const out = [];
  for (let s of text.match(/[^.!?…]+[.!?…]*\s*/g)?.map(x => x.trim()).filter(Boolean) || [text]) {
    while (s.length > 240) {
      let cut = s.lastIndexOf(', ', 200);
      if (cut < 80) cut = s.lastIndexOf(' ', 200);
      if (cut < 80) cut = 200;
      out.push(s.slice(0, cut + 1).trim());
      s = s.slice(cut + 1).trim();
    }
    if (s) out.push(s);
  }
  return out;
}

// прочитать предложения (lang — язык, по умолчанию русский); onPart(i) — зазвучало предложение i;
// промис — когда дочитано или прервано
export function speakParts(parts, lang = 'ru-RU', onPart, onPos) {
  const id = piperVoice();
  if (id && parts.length && norm(lang).split('-')[0] === 'ru') return speakPiper(parts, id, onPart, onPos).catch(() => { status('Свой голос не загрузился — читает голос браузера'); return browserSpeak(parts, lang, onPart, onPos); });
  if (id && parts.length) return speakCountry(parts, lang, onPart, onPos);
  return browserSpeak(parts, lang, onPart, onPos);
}
export const speakText = (text, lang) => speakParts(sentences(text), lang);

// текст на другом языке: голос языка на устройстве — читает он, нет — голос браузера, а голос языка качается
let fetching = null;
async function speakCountry(parts, lang, onPart, onPos) {
  piper ??= import('./piper.js');
  const P = await piper;
  const v = P.countryVoice(lang);
  if (!v) return browserSpeak(parts, lang, onPart, onPos);
  const m = store.models();
  if (m[`piper-${v.id}`] && m['piper-ort'] && m['piper-espeak']) return speakPiper(parts, v.id, onPart, onPos).catch(() => browserSpeak(parts, lang, onPart, onPos));
  if (!fetching) {
    fetching = P.download(v.id, (f, what) => status(`Свой голос: скачивается ${what} — ${Math.round(f * 100)} %`))
      .then(() => status(`Голос «${v.name}» скачан — дальше читает он`), () => status(`Голос «${v.name}» не скачался — читает голос браузера`))
      .finally(() => { fetching = null; });
  }
  return browserSpeak(parts, lang, onPart, onPos);
}

// ---------- свой голос ----------
let piperRun = 0, audio = null, piperDone = null, piper = null;
function stopPiper() {
  piperRun++;
  if (audio) { audio.pause(); URL.revokeObjectURL(audio.src); audio = null; }
  piperDone?.();
  piperDone = null;
}
// первое предложение — с загрузкой голоса (один раз, ход — в строке состояния); промис — когда дочитано или
// прервано; ошибка до первого звука — наружу (тогда читает голос браузера)
async function speakPiper(parts, id, onPart, onPos) {
  stopPiper();
  const run = piperRun;
  piper ??= import('./piper.js');
  const P = await piper;
  let loading = false;
  const progress = (f, what) => { loading = true; status(`Свой голос: скачивается ${what} — ${Math.round(f * 100)} %`); };
  const make = i => (i < parts.length ? P.synth(parts[i], id, progress).then(s => ({ blob: P.wav(s), ...voiced(s) })) : null);
  // голос открывается несколько секунд — сказать об этом, чтобы не казалось, что всё зависло
  const wait = setTimeout(() => { if (run === piperRun && !loading) { loading = true; status('Готовлю голос…'); } }, 400);
  let next = make(0);
  let first;
  try {
    // не хватило памяти или сети — ещё одна попытка, потом читает голос браузера
    first = await next.catch(() => new Promise(r => setTimeout(r, 500)).then(() => (run === piperRun ? make(0) : null)));
  } finally { clearTimeout(wait); }
  if (loading) status('');
  for (let i = 0; first && run === piperRun; i++) {
    const { blob, from, to } = first;
    next = make(i + 1);
    next?.catch(() => {});
    onPart?.(i);
    onPos?.(i, 0);
    const time = timing(parts[i]);
    let tick = 0;
    await new Promise(resolve => {
      piperDone = resolve;
      audio = new Audio(URL.createObjectURL(blob));
      audio.playbackRate = rate();
      const end = () => { if (audio) URL.revokeObjectURL(audio.src); audio = null; piperDone = null; resolve(); };
      audio.onended = end;
      audio.onerror = end;
      audio.play().catch(end);
      if (onPos) tick = setInterval(() => { if (audio && run === piperRun) onPos(i, time.at((audio.currentTime - from) / (to - from))); }, 50);
    });
    clearInterval(tick);
    first = run === piperRun ? await next?.catch(() => null) : null;
  }
}
// послушать голос в настройках: фраза-образец; onProgress(доля, что качается) — пока голос скачивается
export async function tryVoice(id, onProgress) {
  const text = 'Здравствуйте! Я буду читать вам книгу. Так звучит мой голос.';
  if (!id) { stopSpeech(); return speakText(text); }
  piper ??= import('./piper.js');
  const P = await piper;
  await P.synth('Да.', id, onProgress);
  stopSpeech();
  return speakPiper(sentences(text), id);
}

let browserDone = null;
let speed = 15; // знаков (по весу) в секунду у голоса, который не сообщает о словах; уточняется по ходу чтения
function browserSpeak(parts, lang, onPart, onPos) {
  return new Promise(resolve => {
    if (!canSpeak() || !parts.length) { resolve(); return; }
    let poll = 0, tick = 0;
    const done = () => { clearInterval(poll); clearInterval(tick); browserDone = null; resolve(); };
    browserDone = done;
    speechSynthesis.resume(); // Chrome иногда держит синтезатор на паузе
    const voice = langVoice(lang);
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice?.lang || lang;
      if (voice) u.voice = voice;
      u.rate = rate();
      const time = timing(part);
      let t0 = 0, exact = false;
      u.onstart = () => {
        if (browserDone !== done) return;
        onPart?.(i);
        onPos?.(i, 0);
        t0 = performance.now();
        clearInterval(tick);
        // голос не назвал ни одного слова за 0,4 с — ведём курсор по времени
        if (onPos) tick = setInterval(() => {
          const s = (performance.now() - t0) / 1000;
          if (!exact && s > 0.4) onPos(i, time.at(s * speed * u.rate / time.total));
        }, 50);
      };
      u.onboundary = e => { if (e.name && e.name !== 'word') return; exact = true; onPos?.(i, e.charIndex); };
      u.onend = () => {
        if (browserDone !== done) return;
        const s = (performance.now() - t0) / 1000;
        if (t0 && !exact && s > 1.5) speed = Math.max(6, Math.min(40, time.total / s / u.rate));
        clearInterval(tick);
        if (i === parts.length - 1) done();
      };
      u.onerror = done;
      speechSynthesis.speak(u);
    });
    // Chrome иногда не присылает onend — тогда «дочитано», когда синтезатор замолчал
    poll = setInterval(() => {
      if (!speechSynthesis.speaking && !speechSynthesis.pending) done();
    }, 700);
  });
}

// Android Chrome: речь, начатая не прямо в обработчике касания, может молчать — при первом касании
// страницы синтезатор «разблокируется» беззвучной фразой
let unlocked = false;
function unlock() {
  if (unlocked || !canSpeak()) return;
  unlocked = true;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
}
for (const ev of ['pointerdown', 'touchend', 'keydown']) addEventListener(ev, unlock, { capture: true, once: true });
// список голосов приходит не сразу
if (canSpeak()) speechSynthesis.getVoices();
