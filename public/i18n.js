// German / English for the cooking page. Each person picks their own language (remembered on this
// device); the first time it follows the browser: German for German browsers, English otherwise.
// The recipe itself is English only where orguys sent an English version along.

const KEY = 'orgize-lang';

const TEXT = {
  de: {
    pageTitle: 'Gemeinsam kochen · orguys.',
    cooking: 'Gemeinsam kochen',
    connecting: 'Verbinde …',
    live: 'Live',
    paused: 'Pausiert',
    ended: 'Beendet',
    removedPill: 'Entfernt',
    invalid: 'Ungültig',
    error: 'Fehler',
    password: 'Passwort',
    langButton: 'EN',
    langLabel: 'Switch to English',
    themeLabel: 'Darstellung',
    loginText: 'Gib das 6-stellige Passwort ein, das du bekommen hast. Danach bleibst du drin, bis die Koch-Sitzung endet.',
    open: 'Rezept öffnen',
    who: 'Wer ist dabei',
    ingredients: 'Zutaten',
    seasoning: 'Gewürze & Würzmittel',
    steps: 'Schritte',
    servingsLabel: 'Portionen',
    fewer: 'Weniger Portionen',
    more: 'Mehr Portionen',
    cookAs: 'Du kochst als',
    namePlaceholder: 'Name',
    reroll: 'Neuer Zufallsname',
    footer: 'Ende-zu-Ende verschlüsselt: Der Schlüssel steht nur im Link, der Server sieht keine Inhalte. Die Sitzung endet nach 24 Stunden.',
    onlyGerman: 'Das Rezept gibt es nur auf Deutsch.',
    you: 'du',
    people: (n) => (n === 1 ? '1 Person dabei' : `${n} Personen dabei`),
    servings: (n) => `${n} ${n === 1 ? 'Portion' : 'Portionen'}`,
    stepCount: (n) => `${n} Schritte`,
    step: (n) => `Schritt ${n}`,
    stepAria: (n, text, done) => `Schritt ${n}: ${text} – ${done ? 'als nicht erledigt markieren' : 'abhaken'}`,
    passive: '⏳ läuft nebenbei',
    tickedBy: (by) => `Abgehakt von ${by}`,
    youSuffix: (by) => `${by} (du)`,
    timerStart: (d) => `Timer ${d} starten`,
    newTimer: '+ Timer',
    timerName: 'Wofür? (optional)',
    minutes: 'Minuten',
    timerGo: 'Starten',
    timerBy: (by) => `von ${by}`,
    timerDone: '🔔 Fertig',
    timerDoneAria: 'Timer fertig, beenden',
    timerStop: 'Timer beenden',
    timerConfirm: 'Timer bestätigen',
    timerLeftDone: 'fertig',
    timerTitle: '🔔 Timer fertig',
    removedTitle: 'Du bist nicht mehr dabei',
    removedText: 'Die Person, die das Rezept teilt, hat dich aus der Koch-Sitzung entfernt.',
    expiredTitle: 'Link abgelaufen',
    expiredText: 'Diese Koch-Sitzung ist beendet oder älter als 24 Stunden.',
    endedTitle: 'Die Koch-Sitzung ist beendet',
    endedText: 'Danke fürs Mitkochen! Die Seite zeigt den letzten Stand.',
    linkTitle: 'Link unvollständig',
    linkText: 'Der Link ist unvollständig. Bitte kopiere ihn noch einmal ganz, mit allem nach dem #.',
    keyText: 'Der Schlüssel im Link fehlt oder ist beschädigt.',
    unreadableTitle: 'Rezept nicht lesbar',
    unreadableText: 'Der Schlüssel im Link passt nicht zu dieser Sitzung.',
    locked: 'Zu viele falsche Versuche. Bitte um ein neues Passwort.',
    pinExpired: 'Das Passwort ist abgelaufen. Bitte um ein neues.',
    pinDigits: 'Das Passwort hat 6 Ziffern.',
    wrongPin: (left) => `Falsches Passwort. Noch ${left} ${left === 1 ? 'Versuch' : 'Versuche'}.`,
    failed: 'Das hat nicht geklappt. Bitte noch einmal versuchen.',
    offline: 'Keine Verbindung. Bitte noch einmal versuchen.',
    theme: { auto: 'Wie System', light: 'Hell', dark: 'Dunkel', click: 'klicken zum Wechseln' },
  },
  en: {
    pageTitle: 'Cook together · orguys.',
    cooking: 'Cook together',
    connecting: 'Connecting …',
    live: 'Live',
    paused: 'Paused',
    ended: 'Ended',
    removedPill: 'Removed',
    invalid: 'Invalid',
    error: 'Error',
    password: 'Password',
    langButton: 'DE',
    langLabel: 'Auf Deutsch wechseln',
    themeLabel: 'Appearance',
    loginText: 'Enter the 6-digit password you were given. After that you stay in until the cooking session ends.',
    open: 'Open recipe',
    who: 'Who is cooking',
    ingredients: 'Ingredients',
    seasoning: 'Seasoning',
    steps: 'Steps',
    servingsLabel: 'Servings',
    fewer: 'Fewer servings',
    more: 'More servings',
    cookAs: 'You cook as',
    namePlaceholder: 'Name',
    reroll: 'New random name',
    footer: 'End-to-end encrypted: the key is only in the link, the server sees no content. The session ends after 24 hours.',
    onlyGerman: 'This recipe is only available in German.',
    you: 'you',
    people: (n) => (n === 1 ? '1 person cooking' : `${n} people cooking`),
    servings: (n) => `${n} ${n === 1 ? 'serving' : 'servings'}`,
    stepCount: (n) => `${n} steps`,
    step: (n) => `Step ${n}`,
    stepAria: (n, text, done) => `Step ${n}: ${text} – ${done ? 'mark as not done' : 'tick off'}`,
    passive: '⏳ runs on its own',
    tickedBy: (by) => `Ticked off by ${by}`,
    youSuffix: (by) => `${by} (you)`,
    timerStart: (d) => `Start ${d} timer`,
    newTimer: '+ Timer',
    timerName: 'What for? (optional)',
    minutes: 'Minutes',
    timerGo: 'Start',
    timerBy: (by) => `by ${by}`,
    timerDone: '🔔 Done',
    timerDoneAria: 'Timer done, stop it',
    timerStop: 'Stop timer',
    timerConfirm: 'Confirm timer',
    timerLeftDone: 'done',
    timerTitle: '🔔 Timer done',
    removedTitle: 'You are no longer in this session',
    removedText: 'The person sharing the recipe removed you from the cooking session.',
    expiredTitle: 'Link expired',
    expiredText: 'This cooking session has ended or is older than 24 hours.',
    endedTitle: 'The cooking session has ended',
    endedText: 'Thanks for cooking along! The page shows the last state.',
    linkTitle: 'Link incomplete',
    linkText: 'The link is incomplete. Please copy all of it again, including everything after the #.',
    keyText: 'The key in the link is missing or damaged.',
    unreadableTitle: 'Recipe not readable',
    unreadableText: 'The key in the link does not match this session.',
    locked: 'Too many wrong tries. Please ask for a new password.',
    pinExpired: 'The password has expired. Please ask for a new one.',
    pinDigits: 'The password has 6 digits.',
    wrongPin: (left) => `Wrong password. ${left} ${left === 1 ? 'try' : 'tries'} left.`,
    failed: 'That did not work. Please try again.',
    offline: 'No connection. Please try again.',
    theme: { auto: 'Like the system', light: 'Light', dark: 'Dark', click: 'click to change' },
  },
};

function initial() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'de' || saved === 'en') return saved;
  } catch {}
  const first = (navigator.languages?.[0] || navigator.language || 'de').toLowerCase();
  return first.startsWith('de') ? 'de' : 'en';
}

export let lang = initial();
export const t = (key, ...args) => {
  const v = TEXT[lang][key] ?? TEXT.de[key];
  return typeof v === 'function' ? v(...args) : v;
};

/** Fixed texts in the HTML: data-i18n (text), data-i18n-aria, data-i18n-placeholder, data-i18n-title. */
export function translatePage() {
  document.documentElement.lang = lang;
  for (const e of document.querySelectorAll('[data-i18n]')) e.textContent = t(e.dataset.i18n);
  for (const e of document.querySelectorAll('[data-i18n-aria]')) e.setAttribute('aria-label', t(e.dataset.i18nAria));
  for (const e of document.querySelectorAll('[data-i18n-placeholder]')) e.placeholder = t(e.dataset.i18nPlaceholder);
  for (const e of document.querySelectorAll('[data-i18n-title]')) e.title = t(e.dataset.i18nTitle);
  const b = document.getElementById('lang');
  if (b) { b.textContent = t('langButton'); b.title = t('langLabel'); b.setAttribute('aria-label', t('langLabel')); }
  window.orgizeTheme?.label(TEXT[lang].theme, t('themeLabel'));
}

export function setLang(value) {
  lang = value === 'en' ? 'en' : 'de';
  try { localStorage.setItem(KEY, lang); } catch {}
  translatePage();
}
