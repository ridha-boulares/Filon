/**
 * Filon — alerte par mot-clé, dans le navigateur.
 *
 * Tant que la page est ouverte, app.js appelle poll() toutes les 5 minutes.
 * Le mot-clé et les offres déjà vues sont gardés dans le localStorage de ce
 * navigateur : rien n'est envoyé ailleurs qu'à l'API ouverte du Forem.
 *
 * Comme dans app.js, les données de l'API sont insérées avec textContent.
 */
import { fetchKeywordLatest, newOffers, cleanText, offerUrl } from './api.js';

const STORAGE_KEY = 'filon.alerte.v1';
const LIMIT = 50;       // offres récentes comparées à chaque vérification
const MAX_SEEN = 600;   // identifiants mémorisés
const MAX_FOUND = 30;   // offres listées dans le panneau
const MAX_SINGLE = 3;   // au-delà, une seule notification groupée

const pad = (n) => String(n).padStart(2, '0');

function fmtWhen(ts) {
  const d = new Date(ts);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? time : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} à ${time}`;
}

function readStore() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!data || typeof data.keyword !== 'string' || !data.keyword) return null;
    return {
      keyword: data.keyword,
      seen: Array.isArray(data.seen) ? data.seen.map(String) : [],
      found: Array.isArray(data.found) ? data.found : [],
      lastCheck: Number(data.lastCheck) || 0,
    };
  } catch {
    return null;
  }
}

function writeStore(data) {
  try {
    if (data) localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Stockage indisponible (navigation privée stricte…) : l'alerte vit le temps de la page.
  }
}

const permission = () => ('Notification' in window ? Notification.permission : 'unsupported');

function askPermission() {
  if (!('Notification' in window)) return Promise.resolve('unsupported');
  if (Notification.permission !== 'default') return Promise.resolve(Notification.permission);
  try {
    return Promise.resolve(Notification.requestPermission()).catch(() => Notification.permission);
  } catch {
    return Promise.resolve(Notification.permission);
  }
}

function span(className, text) {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

export class KeywordAlert {
  /**
   * @param {object} options
   * @param {(offer: object) => {id: string, title: string, employer: string, place: string, url: string}} options.describe
   * @param {() => void} options.onUpdate    le nombre d'offres non lues a changé
   * @param {() => Promise<unknown>} options.onCheckNow  vérification immédiate demandée
   */
  constructor({ describe, onUpdate, onCheckNow }) {
    this.describe = describe;
    this.onUpdate = onUpdate;
    this.onCheckNow = onCheckNow;
    this.data = readStore();
    this.worker = null;
    this.busy = false;
    this.lastFreshCount = 0;

    const $ = (id) => document.getElementById(id);
    this.els = {
      toggle: $('alert-toggle'),
      toggleText: $('alert-toggle-text'),
      count: $('alert-count'),
      panel: $('alert-panel'),
      title: $('alert-title'),
      close: $('alert-close'),
      form: $('alert-form'),
      input: $('alert-keyword'),
      submit: $('alert-form').querySelector('[type="submit"]'),
      error: $('alert-form-error'),
      active: $('alert-active'),
      summary: $('alert-summary'),
      check: $('alert-check'),
      stop: $('alert-stop'),
      notif: $('alert-notif'),
      notifBtn: $('alert-notif-btn'),
      found: $('alert-found'),
      list: $('alert-list'),
      clear: $('alert-clear'),
      status: $('alert-status'),
    };

    this.bind();
    if (this.data && permission() === 'granted') this.registerWorker();
    this.render();
  }

  get active() {
    return Boolean(this.data);
  }

  get unread() {
    return this.data ? this.data.found.filter((f) => !f.read).length : 0;
  }

  /* ---------------------------------------------------------------------- */

  bind() {
    const { els } = this;

    els.toggle.addEventListener('click', () => {
      if (els.panel.hidden) this.open({ focus: false });
      else this.close();
    });
    els.close.addEventListener('click', () => {
      this.close();
      els.toggle.focus();
    });

    els.form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (this.busy) return;
      const keyword = cleanText(els.input.value);
      if (keyword.length < 2) {
        this.showError('Saisissez au moins 2 caractères, par exemple « namur ».');
        els.input.focus();
        return;
      }
      this.enable(keyword);
    });

    els.check.addEventListener('click', async () => {
      if (this.busy) return;
      this.setBusy(true);
      this.say('Vérification en cours…');
      this.lastFreshCount = 0;
      try {
        await this.onCheckNow();
      } finally {
        this.setBusy(false);
        if (this.data && !this.lastFreshCount) this.say(`Aucune nouvelle offre pour « ${this.data.keyword} » pour l'instant.`);
      }
    });

    els.stop.addEventListener('click', () => this.disable());

    els.notifBtn.addEventListener('click', async () => {
      const result = await askPermission();
      if (result === 'granted') this.registerWorker();
      this.render();
    });

    els.clear.addEventListener('click', () => {
      if (!this.data) return;
      this.data.found = [];
      this.save();
      this.render();
      this.onUpdate();
      els.title.focus();
    });

    // Un autre onglet de Filon a modifié l'alerte.
    window.addEventListener('storage', (e) => {
      if (e.key !== STORAGE_KEY) return;
      this.data = readStore();
      this.render();
      this.onUpdate();
    });

    // Clic sur une notification groupée : le service worker demande d'ouvrir le panneau.
    navigator.serviceWorker?.addEventListener('message', (e) => {
      if (e.data?.type === 'filon:alerte') this.open({ focus: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !els.panel.hidden) this.markRead();
    });
  }

  open({ focus = false } = {}) {
    const { els } = this;
    els.panel.hidden = false;
    els.toggle.setAttribute('aria-expanded', 'true');
    this.markRead();
    if (focus) {
      els.title.focus({ preventScroll: true });
      els.panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }

  close() {
    this.els.panel.hidden = true;
    this.els.toggle.setAttribute('aria-expanded', 'false');
  }

  /* ---------------------------------------------------------------------- */

  async enable(keyword) {
    // Demander l'autorisation tout de suite, pendant le clic de l'utilisateur.
    const granted = askPermission();
    this.els.error.hidden = true;
    this.setBusy(true);
    this.say('Activation de l\'alerte…');
    const result = await granted;
    try {
      const { results } = await fetchKeywordLatest(keyword, { limit: LIMIT });
      // Les offres déjà en ligne ne déclenchent rien : seules les suivantes seront signalées.
      this.data = { keyword, seen: results.map((o) => String(o.numerooffreforem)), found: [], lastCheck: Date.now() };
      this.save();
      if (result === 'granted') this.registerWorker();
      this.say(`Alerte activée pour « ${keyword} ». Vous serez prévenu des prochaines offres.`);
    } catch (err) {
      console.warn('Activation de l\'alerte impossible :', err);
      this.showError('Le service de données ne répond pas : l\'alerte n\'a pas pu être activée. Réessayez dans un instant.');
    } finally {
      this.setBusy(false);
      this.render();
      this.onUpdate();
    }
  }

  disable() {
    this.data = null;
    this.save();
    this.els.input.value = '';
    this.render();
    this.onUpdate();
    this.say('Alerte désactivée.');
    this.els.input.focus();
  }

  /** Vérifie s'il y a de nouvelles offres pour le mot-clé. */
  async poll() {
    if (!this.data) return;
    const { keyword } = this.data;
    this.lastFreshCount = 0;

    let results;
    try {
      ({ results } = await fetchKeywordLatest(keyword, { limit: LIMIT }));
    } catch (err) {
      console.warn('Vérification de l\'alerte impossible :', err);
      return;
    }

    // Relire le stockage : un autre onglet a pu signaler ces offres entre-temps.
    const stored = readStore();
    if (!stored || stored.keyword !== keyword) {
      this.data = stored;
      this.render();
      this.onUpdate();
      return;
    }
    this.data = stored;

    const seen = new Set(this.data.seen);
    const fresh = newOffers(results, (id) => seen.has(String(id)));
    this.data.lastCheck = Date.now();
    this.data.seen = [...new Set([...results.map((o) => String(o.numerooffreforem)), ...this.data.seen])].slice(0, MAX_SEEN);

    let items = [];
    if (fresh.length) {
      const at = Date.now();
      items = fresh.map((o) => ({ ...this.describe(o), at, read: false }));
      const ids = new Set(items.map((it) => it.id));
      this.data.found = [...items, ...this.data.found.filter((f) => !ids.has(f.id))].slice(0, MAX_FOUND);
    }
    this.save(); // avant de notifier, pour qu'un autre onglet ne renotifie pas

    this.lastFreshCount = items.length;
    if (items.length) {
      this.notify(keyword, items);
      this.say(`${items.length} nouvelle${items.length > 1 ? 's offres' : ' offre'} pour « ${keyword} ».`);
      if (!this.els.panel.hidden && !document.hidden) this.markRead();
    }
    this.render();
    this.onUpdate();
  }

  markRead() {
    if (!this.data || !this.unread) return;
    for (const item of this.data.found) item.read = true;
    this.save();
    this.render();
    this.onUpdate();
  }

  /* ---------------------------------------------------------------------- */

  registerWorker() {
    if (this.worker || !('serviceWorker' in navigator) || !window.isSecureContext) return;
    this.worker = navigator.serviceWorker.register('sw.js').catch((err) => {
      console.warn('Service worker indisponible, notifications simples utilisées :', err);
      return null;
    });
  }

  async workerReady() {
    if (!this.worker || !(await this.worker)) return null;
    return Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => { setTimeout(() => resolve(null), 3000); }),
    ]);
  }

  async notify(keyword, items) {
    if (permission() !== 'granted') return;

    const notes = items.length <= MAX_SINGLE
      ? items.map((it) => ({
        title: `Nouvelle offre · ${keyword}`,
        body: [it.title, [it.employer, it.place].filter(Boolean).join(' · ')].filter(Boolean).join('\n'),
        tag: `filon-${it.id}`,
        url: it.url,
      }))
      : [{
        title: `${items.length} nouvelles offres · ${keyword}`,
        body: items.slice(0, 4).map((it) => `• ${it.title}`).join('\n')
          + (items.length > 4 ? `\n… et ${items.length - 4} autre${items.length - 4 > 1 ? 's' : ''}` : ''),
        tag: 'filon-groupe',
        url: null,
      }];

    const registration = await this.workerReady();
    for (const note of notes) {
      const options = { body: note.body, tag: note.tag, lang: 'fr', data: { url: note.url } };
      try {
        if (registration) {
          await registration.showNotification(note.title, options);
        } else {
          const notification = new Notification(note.title, options);
          notification.onclick = () => {
            notification.close();
            if (note.url) window.open(note.url, '_blank', 'noopener,noreferrer');
            else {
              window.focus();
              this.open({ focus: true });
            }
          };
        }
      } catch (err) {
        // Android refuse new Notification() sans service worker : la liste du panneau suffit.
        console.warn('Notification impossible :', err);
      }
    }
  }

  /* ---------------------------------------------------------------------- */

  save() {
    writeStore(this.data);
  }

  setBusy(busy) {
    this.busy = busy;
    for (const btn of [this.els.submit, this.els.check]) {
      if (busy) btn.setAttribute('aria-disabled', 'true');
      else btn.removeAttribute('aria-disabled');
    }
  }

  say(text) {
    this.els.status.textContent = text;
  }

  showError(text) {
    this.els.error.textContent = text;
    this.els.error.hidden = false;
  }

  renderItem(item) {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = offerUrl({ numerooffreforem: item.id, url: item.url });
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (!item.read) link.classList.add('is-unread');
    link.append(
      span('alert-item-title', item.title || 'Offre sans intitulé'),
      span('alert-item-meta', [item.employer, item.place, `repérée à ${fmtWhen(item.at)}`].filter(Boolean).join(' · ')),
      span('sr-only', ' (fiche sur leforem.be, nouvel onglet)'),
    );
    li.append(link);
    return li;
  }

  render() {
    const { els, data } = this;
    const active = Boolean(data);

    els.form.hidden = active;
    els.active.hidden = !active;
    els.toggle.classList.toggle('is-active', active);

    const label = active ? `Alerte : ${data.keyword}` : 'Créer une alerte';
    const unread = this.unread;
    els.toggleText.textContent = label;
    els.count.hidden = unread === 0;
    els.count.textContent = String(unread);
    els.toggle.setAttribute('aria-label', unread
      ? `${label}, ${unread} nouvelle${unread > 1 ? 's offres' : ' offre'}`
      : label);

    if (active) {
      els.summary.textContent = `Mot-clé surveillé : « ${data.keyword} ».${
        data.lastCheck ? ` Dernière vérification à ${fmtWhen(data.lastCheck)}.` : ''}`;
    }

    let notifText = '';
    let askButton = false;
    if (active) {
      const perm = permission();
      if (perm === 'granted') notifText = 'Notifications activées sur cet appareil.';
      else if (perm === 'denied') notifText = 'Notifications bloquées pour ce site : les nouvelles offres apparaîtront seulement ici et dans le titre de l\'onglet. Vous pouvez les autoriser dans les réglages du navigateur.';
      else if (perm === 'default') {
        notifText = 'Les notifications ne sont pas encore autorisées : les nouvelles offres apparaîtront ici et dans le titre de l\'onglet.';
        askButton = true;
      } else notifText = 'Ce navigateur n\'affiche pas de notifications : les nouvelles offres apparaîtront ici et dans le titre de l\'onglet.';
    }
    els.notif.textContent = notifText;
    els.notif.hidden = !notifText;
    els.notifBtn.hidden = !askButton;

    const found = data?.found ?? [];
    els.found.hidden = found.length === 0;
    els.list.replaceChildren(...found.map((item) => this.renderItem(item)));
  }
}
