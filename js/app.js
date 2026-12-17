/**
 * Filon — état, filtres et rendu.
 *
 * Règle de sécurité : toute donnée venant de l'API est insérée avec textContent,
 * createElement ou new Option. Jamais avec innerHTML.
 */
import {
  PAGE_SIZE,
  MAX_RESULTS,
  fetchOffers,
  fetchFacets,
  searchSectors,
  offerUrl,
  parseLieu,
  cleanText,
  newOffers,
} from './api.js';
import { KeywordAlert } from './alertes.js';

/* -------------------------------------------------------------------------- */
/* Constantes et état                                                         */
/* -------------------------------------------------------------------------- */

const DEBOUNCE_TEXT = 300;
const DEBOUNCE_CONTROL = 120;
const NEW_DAYS = 3;
const RADII = [5, 10, 25, 50];
const PERIODS = [7, 14, 30];
const SORTS = ['recent', 'fin'];
const SELECT_KEYS = ['contrat', 'regime', 'etudes', 'langue'];

const DEFAULTS = Object.freeze({
  q: '',
  region: '',
  lieu: '',
  geo: null, // { lat, lon } arrondis à 0,01° (~1 km)
  rayon: 10,
  secteur: '',
  exp: false,
  contrat: '',
  regime: '',
  etudes: '',
  langue: '',
  depuis: 0,
  tri: 'recent',
});

const state = { ...DEFAULTS };

const view = {
  offers: [],
  ids: new Set(),
  total: 0,
  seq: 0,
  lastKey: '',
  lastFacetKey: '',
  loadingMore: false,
  facetsReady: false,
};

/** Veille sur la recherche affichée : offres arrivées depuis son chargement. */
const live = {
  key: '',            // recherche surveillée (searchKey)
  seen: new Set(),    // offres déjà connues pour cette recherche
  seeded: false,      // false : la prochaine vérification sert seulement de référence
  pending: [],        // nouvelles offres pas encore affichées (bandeau)
  fresh: new Set(),   // offres ajoutées en direct, mises en évidence
  total: 0,
};

const POLL_MS = 5 * 60 * 1000;
const BASE_TITLE = document.title;

let searchCtrl = null;
let moreCtrl = null;
let facetsCtrl = null;
let debounceTimer = 0;

const $ = (selector) => document.querySelector(selector);

const els = {
  form: $('#search-form'),
  q: $('#f-q'),
  region: $('#f-region'),
  lieu: $('#f-lieu'),
  geoBtn: $('#geo-btn'),
  geoBtnText: $('#geo-btn .geo-btn-text'),
  geoStatus: $('#geo-status'),
  rayon: $('#f-rayon'),
  exp: $('#f-exp'),
  contrat: $('#f-contrat'),
  regime: $('#f-regime'),
  etudes: $('#f-etudes'),
  langue: $('#f-langue'),
  depuis: $('#f-depuis'),
  tri: $('#f-tri'),
  filters: $('#filters'),
  filtersToggle: $('#filters-toggle'),
  filtersCount: $('#filters-count'),
  filtersDone: $('#filters-done'),
  resultsTitle: $('#results-title'),
  resultsStatus: $('#results-status'),
  activeFilters: $('#active-filters'),
  chips: $('#chips'),
  cards: $('#cards'),
  statePanel: $('#state-panel'),
  moreBtn: $('#more-btn'),
  moreInfo: $('#more-info'),
  indeedLink: $('#indeed-link'),
  indeedSummary: $('#indeed-summary'),
  newBanner: $('#new-banner'),
  newBannerBtn: $('#new-banner-btn'),
};

/* -------------------------------------------------------------------------- */
/* Formatage                                                                  */
/* -------------------------------------------------------------------------- */

const numberFormat = new Intl.NumberFormat('fr-BE');
const fmtCount = (n) => numberFormat.format(n);

/** En français, 0 et 1 sont au singulier. */
const plural = (n, one, many) => `${fmtCount(n)} ${n >= 2 ? many : one}`;

const pad = (n) => String(n).padStart(2, '0');

/** « 2026-12-17 » → Date locale (évite le décalage UTC de new Date('2026-12-17')). */
function parseIsoDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

const fmtDate = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;

function fmtDateTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${fmtDate(d)} à ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function daysSince(date) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((today - date) / 86400000);
}

const isUpperCase = (s) => s === s.toLocaleUpperCase('fr-BE') && s !== s.toLocaleLowerCase('fr-BE');

/** « LA LOUVIÈRE » → « La Louvière » (affichage uniquement). */
function titleCase(s) {
  if (!isUpperCase(s)) return s;
  return s
    .toLocaleLowerCase('fr-BE')
    .replace(/(^|[\s\-'’(])(\p{L})/gu, (_, sep, ch) => sep + ch.toLocaleUpperCase('fr-BE'));
}

const REGION_LABELS = {
  Belgique: 'Toute la Belgique',
  'RÉGION WALLONNE': 'Région wallonne',
  'RÉGION FLAMANDE': 'Région flamande',
  'RÉGION DE BRUXELLES-CAPITALE': 'Région de Bruxelles-Capitale',
};

function prettyRegion(value) {
  if (REGION_LABELS[value]) return REGION_LABELS[value];
  if (!isUpperCase(value)) return value;
  const lower = value.toLocaleLowerCase('fr-BE');
  return lower.charAt(0).toLocaleUpperCase('fr-BE') + lower.slice(1);
}

const REGION_GROUPS = ['Belgique et régions', 'Provinces belges', 'Hors Belgique'];

function regionGroup(value) {
  if (value === 'Belgique' || /^RÉGION /i.test(value)) return REGION_GROUPS[0];
  if (/^Province /.test(value)) return REGION_GROUPS[1];
  return REGION_GROUPS[2];
}

/** Minuscules sans accents, pour comparer des saisies. */
const normalize = (s) => String(s).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

const round2 = (n) => Math.round(n * 100) / 100;

/* -------------------------------------------------------------------------- */
/* Petits constructeurs DOM                                                   */
/* -------------------------------------------------------------------------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const srOnly = (text) => el('span', 'sr-only', text);

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  pin: 'M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z',
  external: 'M14 3h7v7h-2V6.41l-9.29 9.3-1.42-1.42L17.59 5H14V3zM5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  close: 'M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z',
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'icon');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/* -------------------------------------------------------------------------- */
/* URL ⇄ état                                                                 */
/* -------------------------------------------------------------------------- */

function readUrl() {
  const p = new URLSearchParams(window.location.search);
  const s = { ...DEFAULTS };

  s.q = (p.get('q') || '').slice(0, 100);
  s.region = p.get('region') || '';
  s.lieu = (p.get('lieu') || '').slice(0, 60);
  s.secteur = p.get('secteur') || '';
  s.exp = p.get('exp') === '1';
  for (const key of SELECT_KEYS) s[key] = p.get(key) || '';

  const depuis = Number(p.get('depuis'));
  if (PERIODS.includes(depuis)) s.depuis = depuis;

  const rayon = Number(p.get('rayon'));
  if (RADII.includes(rayon)) s.rayon = rayon;

  const tri = p.get('tri');
  if (SORTS.includes(tri)) s.tri = tri;

  const pos = (p.get('pos') || '').split(',').map(Number);
  if (pos.length === 2 && pos.every(Number.isFinite) && Math.abs(pos[0]) <= 90 && Math.abs(pos[1]) <= 180) {
    s.geo = { lat: round2(pos[0]), lon: round2(pos[1]) };
  }
  return s;
}

function writeUrl() {
  const p = new URLSearchParams();
  const q = state.q.trim();
  const lieu = state.lieu.trim();
  if (q) p.set('q', q);
  if (state.region) p.set('region', state.region);
  if (lieu) p.set('lieu', lieu);
  if (state.geo) {
    p.set('pos', `${state.geo.lat},${state.geo.lon}`);
    p.set('rayon', String(state.rayon));
  }
  if (state.secteur) p.set('secteur', state.secteur);
  if (state.exp) p.set('exp', '1');
  for (const key of SELECT_KEYS) if (state[key]) p.set(key, state[key]);
  if (state.depuis) p.set('depuis', String(state.depuis));
  if (state.tri !== DEFAULTS.tri) p.set('tri', state.tri);

  const qs = p.toString();
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  if (next !== window.location.pathname + window.location.search) {
    window.history.replaceState(null, '', next);
  }
}

const snapshot = () => ({ ...state, geo: state.geo ? { ...state.geo } : null });

/** Clé qui identifie une recherche : sert à ne pas relancer deux fois la même. */
function searchKey(s) {
  return JSON.stringify([
    normalize(s.q), s.region, parseLieu(s.lieu), s.geo, s.geo ? s.rayon : 0, s.secteur, s.exp,
    s.contrat, s.regime, s.etudes, s.langue, s.depuis, s.tri,
  ]);
}

/* -------------------------------------------------------------------------- */
/* Synchronisation des contrôles                                              */
/* -------------------------------------------------------------------------- */

function ensureOption(select, value, label = value) {
  if (!value) return;
  if (![...select.options].some((o) => o.value === value)) select.add(new Option(label, value));
}

function syncControls() {
  els.q.value = state.q;
  els.lieu.value = state.lieu;
  els.exp.checked = state.exp;
  ensureOption(els.region, state.region, prettyRegion(state.region));
  els.region.value = state.region;
  for (const key of SELECT_KEYS) {
    ensureOption(els[key], state[key]);
    els[key].value = state[key];
  }
  els.depuis.value = String(state.depuis);
  els.tri.value = state.tri;
  els.rayon.value = String(state.rayon);
  combo.setValue(state.secteur);
  updateGeoUi();
}

/* -------------------------------------------------------------------------- */
/* Listes déroulantes alimentées par les facettes                             */
/* -------------------------------------------------------------------------- */

const pendingSelects = new Map();

function makeOption(item, label) {
  return new Option(`${label(item.value)} (${fmtCount(item.count)})`, item.value);
}

function fillSelect(select, items, current, { allLabel, label = (v) => v, groupOf = null }) {
  // Ne pas reconstruire une liste pendant que quelqu'un l'utilise au clavier.
  if (document.activeElement === select) {
    pendingSelects.set(select, () => fillSelect(select, items, select.value, { allLabel, label, groupOf }));
    return;
  }
  pendingSelects.delete(select);

  const list = [...items];
  if (current && !list.some((i) => i.value === current)) list.push({ value: current, count: 0 });

  const frag = document.createDocumentFragment();
  frag.append(new Option(allLabel, ''));

  if (groupOf) {
    const groups = new Map();
    for (const item of list) {
      const g = groupOf(item.value);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(item);
    }
    const order = (g) => (REGION_GROUPS.indexOf(g) + 1) || 99;
    for (const [name, groupItems] of [...groups].sort((a, b) => order(a[0]) - order(b[0]))) {
      const og = document.createElement('optgroup');
      og.label = name;
      for (const item of groupItems) og.append(makeOption(item, label));
      frag.append(og);
    }
  } else {
    for (const item of list) frag.append(makeOption(item, label));
  }

  select.replaceChildren(frag);
  select.value = current;
}

function applyFacets(facets) {
  view.facetsReady = true;
  if (facets.region) {
    fillSelect(els.region, facets.region, state.region, {
      allLabel: 'Toutes',
      label: prettyRegion,
      groupOf: regionGroup,
    });
  }
  if (facets.contrat) fillSelect(els.contrat, facets.contrat, state.contrat, { allLabel: 'Tous' });
  if (facets.regime) fillSelect(els.regime, facets.regime, state.regime, { allLabel: 'Tous' });
  if (facets.etudes) fillSelect(els.etudes, facets.etudes, state.etudes, { allLabel: 'Tous' });
  if (facets.langue) fillSelect(els.langue, facets.langue, state.langue, { allLabel: 'Toutes' });
  if (facets.secteur) combo.setItems(facets.secteur);
}

/* -------------------------------------------------------------------------- */
/* Combobox accessible « Domaine d'activité » (motif ARIA 1.2)                */
/* -------------------------------------------------------------------------- */

class Combobox {
  constructor({ input, popup, list, empty, clear, toggle, status, onChange, remoteSearch }) {
    Object.assign(this, { input, popup, list, empty, clear, toggle, status, onChange, remoteSearch });
    this.items = [];
    this.remote = { text: '', items: [] };
    this.visible = [];
    this.active = -1;
    this.value = '';
    this.timer = 0;
    this.statusTimer = 0;
    this.ctrl = null;

    input.addEventListener('input', () => this.onInput());
    input.addEventListener('keydown', (e) => this.onKeydown(e));
    input.addEventListener('click', () => { if (!this.isOpen()) this.open(); });
    input.addEventListener('blur', () => this.onBlur());
    popup.addEventListener('mousedown', (e) => e.preventDefault()); // garder le focus dans le champ
    list.addEventListener('click', (e) => {
      const option = e.target.closest('[role="option"]');
      if (option) this.choose(Number(option.dataset.index));
    });
    toggle.addEventListener('mousedown', (e) => e.preventDefault());
    toggle.addEventListener('click', () => {
      if (this.isOpen()) this.close();
      else { this.input.focus(); this.open(); }
    });
    clear.addEventListener('click', () => {
      this.select('');
      this.input.focus();
    });
  }

  isOpen() { return !this.popup.hidden; }

  /** Texte de filtrage : vide si le champ affiche simplement la valeur choisie. */
  query() {
    return this.input.value === this.value ? '' : this.input.value.trim();
  }

  setItems(items) {
    this.items = items;
    if (this.isOpen()) this.render();
  }

  setValue(value) {
    this.value = value;
    this.input.value = value;
    this.clear.hidden = !value;
  }

  select(value) {
    const changed = value !== this.value;
    this.setValue(value);
    this.close();
    if (changed) this.onChange(value);
  }

  choose(index) {
    const item = this.visible[index];
    if (item) this.select(item.value);
  }

  open() {
    this.popup.hidden = false;
    this.input.setAttribute('aria-expanded', 'true');
    this.render();
  }

  close() {
    this.popup.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
    this.active = -1;
    clearTimeout(this.timer);
  }

  onInput() {
    const text = this.query();
    this.active = -1;
    if (this.isOpen()) this.render();
    else this.open();

    clearTimeout(this.timer);
    this.ctrl?.abort();
    if (text.length >= 3) this.timer = setTimeout(() => this.fetchRemote(text), DEBOUNCE_TEXT);
  }

  async fetchRemote(text) {
    this.ctrl = new AbortController();
    try {
      const items = await this.remoteSearch(text, this.ctrl.signal);
      this.remote = { text, items };
      if (this.isOpen() && this.query() === text) this.render();
    } catch (err) {
      if (err.name !== 'AbortError') console.warn('Recherche de domaines impossible :', err);
    }
  }

  computeVisible() {
    const words = normalize(this.query()).split(/\s+/).filter(Boolean);
    const matches = (value) => {
      const n = normalize(value);
      return words.every((w) => n.includes(w));
    };
    const byValue = new Map();
    for (const item of this.items) if (matches(item.value)) byValue.set(item.value, item);

    // Résultats distants : valables tant que la saisie prolonge le texte recherché.
    const remoteText = normalize(this.remote.text);
    if (words.length && remoteText && normalize(this.query()).startsWith(remoteText)) {
      for (const item of this.remote.items) {
        if (matches(item.value) && !byValue.has(item.value)) byValue.set(item.value, item);
      }
    }
    return [...byValue.values()].sort((a, b) => b.count - a.count).slice(0, 100);
  }

  render() {
    this.visible = this.computeVisible();
    const frag = document.createDocumentFragment();
    this.visible.forEach((item, i) => {
      const li = el('li');
      li.id = `${this.list.id}-opt-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(item.value === this.value));
      li.dataset.index = String(i);
      const count = el('span', 'combo-count', fmtCount(item.count));
      count.setAttribute('aria-hidden', 'true');
      li.append(
        el('span', 'combo-label', item.value),
        count,
        srOnly(`, ${plural(item.count, 'offre', 'offres')}`),
      );
      frag.append(li);
    });
    this.list.replaceChildren(frag);

    const empty = this.visible.length === 0;
    this.empty.hidden = !empty;
    if (empty) {
      this.empty.textContent = this.items.length || view.facetsReady
        ? 'Aucun domaine ne correspond à cette saisie.'
        : 'Chargement des domaines…';
    }
    this.setActive(Math.min(this.active, this.visible.length - 1));

    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.status.textContent = empty
        ? 'Aucun domaine proposé.'
        : `${plural(this.visible.length, 'domaine proposé', 'domaines proposés')}.`;
    }, 500);
  }

  setActive(index) {
    this.active = index;
    const options = this.list.children;
    for (let i = 0; i < options.length; i += 1) options[i].classList.toggle('is-active', i === index);
    if (index >= 0 && options[index]) {
      this.input.setAttribute('aria-activedescendant', options[index].id);
      options[index].scrollIntoView({ block: 'nearest' });
    } else {
      this.input.removeAttribute('aria-activedescendant');
    }
  }

  onKeydown(e) {
    const last = this.visible.length - 1;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!this.isOpen()) { this.open(); this.setActive(0); return; }
        this.setActive(this.active >= last ? 0 : this.active + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (!this.isOpen()) { this.open(); this.setActive(last); return; }
        this.setActive(this.active <= 0 ? last : this.active - 1);
        break;
      case 'Enter':
        if (this.isOpen() && this.active >= 0) {
          e.preventDefault();
          this.choose(this.active);
        } else if (!this.input.value.trim() && this.value) {
          e.preventDefault();
          this.select('');
        }
        break;
      case 'Escape':
        if (this.isOpen()) {
          e.preventDefault();
          this.close();
        } else if (this.input.value !== this.value) {
          e.preventDefault();
          this.input.value = this.value;
        }
        break;
      case 'Tab':
        this.close();
        break;
      default:
        break;
    }
  }

  onBlur() {
    setTimeout(() => {
      if (document.activeElement === this.input) return;
      this.close();
      if (!this.input.value.trim() && this.value) this.select('');
      else this.input.value = this.value; // saisie non validée : on revient à la valeur choisie
    }, 0);
  }
}

const combo = new Combobox({
  input: $('#f-secteur'),
  popup: $('#f-secteur-popup'),
  list: $('#f-secteur-list'),
  empty: $('#f-secteur-empty'),
  clear: $('#f-secteur-clear'),
  toggle: $('#f-secteur-toggle'),
  status: $('#f-secteur-status'),
  onChange: (value) => {
    state.secteur = value;
    scheduleSearch(0);
  },
  remoteSearch: (text, signal) => searchSectors(snapshot(), text, signal),
});

/* -------------------------------------------------------------------------- */
/* Filtres actifs (puces)                                                     */
/* -------------------------------------------------------------------------- */

function activeFilters() {
  const list = [];
  const q = state.q.trim();
  if (q) list.push({ key: 'q', label: `Recherche : ${q}` });
  if (state.region) list.push({ key: 'region', label: `Lieu : ${prettyRegion(state.region)}` });
  const lieu = parseLieu(state.lieu);
  if (lieu) list.push({ key: 'lieu', label: lieu.type === 'cp' ? `Code postal : ${lieu.value}` : `Commune : ${lieu.value}` });
  if (state.geo) list.push({ key: 'geo', label: `Autour de moi : ${state.rayon} km` });
  if (state.secteur) list.push({ key: 'secteur', label: `Domaine : ${state.secteur}` });
  if (state.exp) list.push({ key: 'exp', label: 'Expérience demandée' });
  if (state.contrat) list.push({ key: 'contrat', label: `Contrat : ${state.contrat}` });
  if (state.regime) list.push({ key: 'regime', label: `Régime : ${state.regime}` });
  if (state.etudes) list.push({ key: 'etudes', label: `Études : ${state.etudes}` });
  if (state.langue) list.push({ key: 'langue', label: `Langue : ${state.langue}` });
  if (state.depuis) list.push({ key: 'depuis', label: `Publiées ces ${state.depuis} derniers jours` });
  return list;
}

function renderChips() {
  const list = activeFilters();
  const frag = document.createDocumentFragment();
  for (const { key, label } of list) {
    const li = el('li');
    const btn = el('button', 'chip');
    btn.type = 'button';
    btn.dataset.key = key;
    btn.setAttribute('aria-label', `Retirer le filtre ${label}`);
    btn.title = 'Retirer ce filtre';
    btn.append(el('span', 'chip-text', label), icon('close'));
    li.append(btn);
    frag.append(li);
  }
  els.chips.replaceChildren(frag);
  renderIndeed();
  els.activeFilters.hidden = list.length === 0;
  els.filtersCount.hidden = list.length === 0;
  els.filtersCount.textContent = String(list.length);
  els.filtersToggle.setAttribute(
    'aria-label',
    list.length ? `Filtres, ${plural(list.length, 'filtre actif', 'filtres actifs')}` : 'Filtres',
  );
}

/* -------------------------------------------------------------------------- */
/* Lien « Chercher aussi sur Indeed »                                         */
/* -------------------------------------------------------------------------- */

const INDEED_SEARCH = 'https://emplois.be.indeed.com/jobs';

const INDEED_REGIONS = {
  Belgique: null, // Indeed Belgique cherche déjà dans tout le pays
  'RÉGION WALLONNE': { query: 'Wallonie', label: 'en Wallonie' },
  'RÉGION FLAMANDE': { query: 'Flandre', label: 'en Flandre' },
  'RÉGION DE BRUXELLES-CAPITALE': { query: 'Bruxelles', label: 'à Bruxelles' },
};

/** Lieu compris par Indeed : la commune ou le code postal saisi, sinon la région ou la province. */
function indeedPlace() {
  const lieu = parseLieu(state.lieu);
  if (lieu) return { query: lieu.value, label: lieu.type === 'cp' ? `au code postal ${lieu.value}` : `à ${lieu.value}` };
  if (!state.region) return null;
  if (state.region in INDEED_REGIONS) return INDEED_REGIONS[state.region];
  // « Province de Namur » → « Namur (province) », la forme utilisée par Indeed Belgique.
  const province = /^Province (de la |de |du |d')(.+)$/.exec(state.region);
  if (province) return { query: `${province[2]} (province)`, label: `en province ${province[1]}${province[2]}` };
  return { query: state.region, label: `pour le lieu « ${state.region} »` };
}

/** Seuls le mot-clé et le lieu sont transmis : les autres filtres n'ont pas d'équivalent fiable. */
function renderIndeed() {
  const q = cleanText(state.q);
  const place = indeedPlace();

  const url = new URL(INDEED_SEARCH);
  if (q) url.searchParams.set('q', q);
  if (place) url.searchParams.set('l', place.query);
  els.indeedLink.href = url.href;

  let text;
  if (q && place) text = `Votre recherche « ${q} » ${place.label} s'ouvrira sur Indeed.`;
  else if (q) text = `Votre recherche « ${q} » s'ouvrira sur Indeed, dans toute la Belgique.`;
  else if (place) text = `Les offres ${place.label} s'ouvriront sur Indeed.`;
  else text = 'Ouvre la recherche d\'offres d\'Indeed Belgique.';

  const geoLost = Boolean(state.geo) && !place;
  const othersLost = Boolean(state.secteur || state.exp || state.depuis || SELECT_KEYS.some((k) => state[k]));
  if (geoLost && othersLost) text += ' Votre position et les autres filtres ne sont pas transmis.';
  else if (geoLost) text += ' Votre position n\'est pas transmise.';
  else if (othersLost) text += ' Les autres filtres ne sont pas transmis.';

  els.indeedSummary.textContent = text;
}

function removeFilter(key) {
  if (!(key in DEFAULTS)) return;
  state[key] = DEFAULTS[key];
  if (key === 'geo') setGeoStatus('');
  syncControls();
  runSearch();
}

function resetFilters() {
  const { tri } = state;
  Object.assign(state, DEFAULTS, { tri });
  setGeoStatus('');
  syncControls();
  runSearch();
}

/* -------------------------------------------------------------------------- */
/* Géolocalisation « Autour de moi »                                          */
/* -------------------------------------------------------------------------- */

function setGeoStatus(text, isError = false) {
  els.geoStatus.textContent = text;
  els.geoStatus.classList.toggle('is-error', isError);
}

function updateGeoUi() {
  els.geoBtn.setAttribute('aria-pressed', String(Boolean(state.geo)));
  els.geoBtnText.textContent = state.geo ? `Autour de moi · ${state.rayon} km` : 'Autour de moi';
}

const GEO_ERRORS = {
  1: 'Accès à votre position refusé. Autorisez-le dans les réglages de votre navigateur, ou cherchez par commune ou code postal.',
  2: 'Votre position est introuvable pour le moment. Cherchez plutôt par commune ou code postal.',
  3: 'La localisation a pris trop de temps. Réessayez, ou cherchez par commune ou code postal.',
};

function toggleGeo() {
  if (els.geoBtn.getAttribute('aria-disabled') === 'true') return;

  if (state.geo) {
    state.geo = null;
    setGeoStatus('');
    updateGeoUi();
    runSearch();
    return;
  }
  if (!('geolocation' in navigator)) {
    setGeoStatus('Votre navigateur ne permet pas la géolocalisation. Cherchez par commune ou code postal.', true);
    return;
  }
  if (!window.isSecureContext) {
    setGeoStatus('La géolocalisation demande une connexion sécurisée (https).', true);
    return;
  }

  els.geoBtn.setAttribute('aria-disabled', 'true');
  els.geoBtnText.textContent = 'Localisation…';
  setGeoStatus('Recherche de votre position…');

  navigator.geolocation.getCurrentPosition(
    (position) => {
      els.geoBtn.removeAttribute('aria-disabled');
      // Arrondi à ~1 km : suffisant pour un rayon de 5 km et plus discret dans l'URL partagée.
      state.geo = { lat: round2(position.coords.latitude), lon: round2(position.coords.longitude) };
      setGeoStatus(`Offres à moins de ${state.rayon} km de votre position (précision d'environ 1 km).`);
      updateGeoUi();
      runSearch();
    },
    (error) => {
      els.geoBtn.removeAttribute('aria-disabled');
      updateGeoUi();
      setGeoStatus(GEO_ERRORS[error.code] || 'Impossible d\'obtenir votre position.', true);
    },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 },
  );
}

/* -------------------------------------------------------------------------- */
/* Rendu des offres                                                           */
/* -------------------------------------------------------------------------- */

function placeText(offer) {
  const towns = offer.lieuxtravaillocalite || [];
  const codes = offer.lieuxtravailcodepostal || [];
  const labels = towns
    .map((town, i) => {
      if (!town) return '';
      const name = titleCase(town);
      return towns.length === codes.length && codes[i] ? `${name} (${codes[i]})` : name;
    })
    .filter(Boolean);
  const unique = [...new Set(labels)];
  if (unique.length) {
    return unique.length > 3 ? `${unique.slice(0, 3).join(', ')} +${unique.length - 3}` : unique.join(', ');
  }
  const regions = offer.lieuxtravailregion || [];
  const best = regions.find((r) => r.startsWith('Province')) || regions.find((r) => /^RÉGION/.test(r)) || regions[0];
  return best ? prettyRegion(best) : 'Lieu non précisé';
}

function renderCard(offer) {
  const li = el('li');
  const isFresh = live.fresh.has(offer.numerooffreforem);
  const card = el('article', isFresh ? 'card is-fresh' : 'card');

  const top = el('div', 'card-top');
  const published = parseIsoDate(offer.datedebutdiffusion);
  if (published) {
    const p = el('p', 'card-date');
    const time = el('time', null, fmtDate(published));
    time.dateTime = offer.datedebutdiffusion.slice(0, 10);
    p.append('Publiée le ', time);
    top.append(p);
    const age = daysSince(published);
    if (isFresh) top.append(el('span', 'badge badge-fresh', 'Vient d\'arriver'));
    else if (age >= 0 && age < NEW_DAYS) top.append(el('span', 'badge badge-new', 'Nouveau'));
  }

  const title = el('h3', 'card-title');
  const link = el('a', 'card-link', offer.titreoffre || 'Offre sans intitulé');
  link.href = offerUrl(offer);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.append(srOnly(' (fiche de l\'offre sur leforem.be, nouvel onglet)'));
  title.append(link);

  const employer = el('p', 'card-employer');
  employer.append(srOnly('Employeur : '), offer.nomemployeur || 'Employeur non communiqué');
  if (!offer.nomemployeur) employer.classList.add('is-unknown');

  const place = el('p', 'card-place');
  place.append(icon('pin'), srOnly('Lieu : '), el('span', null, placeText(offer)));

  card.append(top, title, employer, place);

  const tagValues = [offer.typecontrat, offer.regimetravail].filter(Boolean);
  if (tagValues.length) {
    const tags = el('ul', 'card-tags');
    tags.setAttribute('aria-label', 'Contrat et régime');
    for (const value of tagValues) tags.append(el('li', 'tag', value));
    card.append(tags);
  }

  if (offer.secteurs?.length) {
    const sector = el('p', 'card-sector');
    sector.append(el('span', 'card-label', 'Secteur : '), offer.secteurs.join(', '));
    card.append(sector);
  }

  if (offer.experiencerequise) {
    const exp = el('p', 'card-exp');
    exp.append(el('span', 'card-label', 'Expérience demandée : '), offer.experiencerequise);
    card.append(exp);
  }

  const foot = el('div', 'card-foot');
  const details = [];
  const end = parseIsoDate(offer.datefindiffusion);
  if (end) details.push(`Diffusée jusqu'au ${fmtDate(end)}`);
  if (Number(offer.nombrepostes) > 1) details.push(`${offer.nombrepostes} postes`);
  foot.append(el('p', 'card-end', details.join(' · ')));
  const cta = el('span', 'card-cta', 'Voir l\'offre');
  cta.setAttribute('aria-hidden', 'true');
  cta.append(icon('external'));
  foot.append(cta);
  card.append(foot);

  li.append(card);
  return li;
}

function renderSkeletons(count = 6) {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    const li = el('li');
    li.setAttribute('aria-hidden', 'true');
    const card = el('div', 'card skeleton');
    card.append(
      el('span', 'sk sk-short'),
      el('span', 'sk sk-title'),
      el('span', 'sk sk-mid'),
      el('span', 'sk sk-short'),
      el('span', 'sk sk-long'),
    );
    li.append(card);
    frag.append(li);
  }
  return frag;
}

function updateMore() {
  const shown = view.offers.length;
  const reachable = Math.min(view.total, MAX_RESULTS);
  els.moreBtn.hidden = shown === 0 || shown >= reachable;
  els.moreBtn.textContent = 'Charger plus d\'offres';
  els.moreBtn.removeAttribute('aria-disabled');
  els.moreInfo.classList.remove('is-error');

  if (!view.total) {
    els.moreInfo.textContent = '';
  } else if (shown >= reachable && view.total > MAX_RESULTS) {
    els.moreInfo.textContent = 'Vous avez atteint la limite de 10 000 offres consultables. Affinez vos filtres pour voir les autres.';
  } else {
    els.moreInfo.textContent = `${plural(shown, 'offre affichée', 'offres affichées')} sur ${fmtCount(view.total)}`;
  }
}

function setCountTexts(total) {
  els.resultsTitle.textContent = total ? plural(total, 'offre', 'offres') : 'Aucune offre';
  els.resultsStatus.textContent = total
    ? `${plural(total, 'offre trouvée', 'offres trouvées')}.`
    : 'Aucune offre ne correspond à ces filtres.';
  els.filtersDone.textContent = total ? `Voir ${plural(total, 'offre', 'offres')}` : 'Voir les résultats';
}

function showLoading() {
  view.offers = [];
  view.ids.clear();
  view.total = 0;
  view.loadingMore = false;
  els.statePanel.hidden = true;
  els.cards.setAttribute('aria-busy', 'true');
  els.cards.replaceChildren(renderSkeletons());
  els.moreBtn.hidden = true;
  els.moreInfo.textContent = '';
  els.resultsTitle.textContent = 'Recherche en cours…';
  live.pending = [];
  renderBanner();
}

function showResults(data) {
  view.total = data.total_count;
  view.offers = [];
  view.ids.clear();
  const frag = document.createDocumentFragment();
  for (const offer of data.results) {
    if (view.ids.has(offer.numerooffreforem)) continue;
    view.ids.add(offer.numerooffreforem);
    view.offers.push(offer);
    frag.append(renderCard(offer));
  }
  els.cards.replaceChildren(frag);
  els.cards.setAttribute('aria-busy', 'false');
  setCountTexts(view.total);
  if (view.total === 0) showEmpty();
  updateMore();
  resetLive(data);
}

function showEmpty() {
  const panel = els.statePanel;
  panel.className = 'state-panel';
  panel.removeAttribute('role');

  const tips = el('ul', 'state-tips');
  const active = activeFilters();
  if (active.length > 1) tips.append(el('li', null, 'Retirez un ou plusieurs filtres actifs (puces ci-dessus).'));
  if (state.geo && state.rayon < 50) tips.append(el('li', null, 'Augmentez le rayon « Autour de moi ».'));
  if (state.depuis) tips.append(el('li', null, 'Élargissez la période de publication.'));
  if (state.q.trim()) tips.append(el('li', null, 'Vérifiez l\'orthographe ou essayez un mot-clé plus général (par exemple « vente » plutôt que « vendeuse en boulangerie »).'));
  if (parseLieu(state.lieu)) tips.append(el('li', null, 'Essayez une commune voisine ou une province entière.'));
  if (!tips.children.length) tips.append(el('li', null, 'Revenez un peu plus tard : de nouvelles offres sont publiées chaque jour.'));

  panel.replaceChildren(
    el('h3', 'state-title', 'Aucune offre ne correspond à votre recherche'),
    el('p', null, 'Essayez d\'élargir vos critères :'),
    tips,
  );
  if (active.length) {
    const reset = el('button', 'btn btn-primary', 'Réinitialiser les filtres');
    reset.type = 'button';
    reset.dataset.action = 'reset';
    panel.append(reset);
  }
  panel.hidden = false;
}

function errorText(err) {
  if (err?.quota) {
    const when = err.resetTime ? fmtDateTime(err.resetTime) : '';
    return `Le service de données ouvertes limite chaque visiteur anonyme à 10 000 requêtes par jour, et cette limite est atteinte. ${when ? `Elle sera réinitialisée le ${when}.` : 'Réessayez plus tard.'}`;
  }
  if (err?.status === 0) return 'Impossible de joindre le service de données. Vérifiez votre connexion à Internet, puis réessayez.';
  return `Le service de données a renvoyé une erreur${err?.status ? ` (code ${err.status})` : ''}. Réessayez dans quelques instants.`;
}

function showError(err) {
  console.error(err);
  live.key = '';
  els.cards.replaceChildren();
  els.cards.setAttribute('aria-busy', 'false');
  els.moreBtn.hidden = true;
  els.moreInfo.textContent = '';
  els.resultsTitle.textContent = err?.quota ? 'Limite d\'utilisation atteinte' : 'Offres indisponibles';

  const panel = els.statePanel;
  panel.className = 'state-panel is-error';
  panel.setAttribute('role', 'alert');
  const retry = el('button', 'btn btn-primary', 'Réessayer');
  retry.type = 'button';
  retry.addEventListener('click', () => runSearch({ force: true }));
  panel.replaceChildren(
    el('h3', 'state-title', err?.quota ? 'Trop de requêtes aujourd\'hui' : 'Impossible de charger les offres'),
    el('p', null, errorText(err)),
    retry,
  );
  panel.hidden = false;
  els.resultsStatus.textContent = '';
}

/* -------------------------------------------------------------------------- */
/* Recherche                                                                  */
/* -------------------------------------------------------------------------- */

function scheduleSearch(delay = DEBOUNCE_CONTROL) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => runSearch(), delay);
}

async function loadFacets(filters, signal) {
  try {
    applyFacets(await fetchFacets(filters, signal));
  } catch (err) {
    if (err.name === 'AbortError') return;
    view.lastFacetKey = ''; // réessayer au prochain changement
    console.warn('Facettes indisponibles :', err);
  }
}

/**
 * Lance (ou relance) la recherche avec l'état courant.
 * @param {{force?: boolean}} [options] force : relancer même si rien n'a changé (« Réessayer »).
 */
async function runSearch({ force = false } = {}) {
  clearTimeout(debounceTimer);
  writeUrl();
  renderChips();

  const filters = snapshot();
  const key = searchKey(filters);
  if (!force && key === view.lastKey) return;
  view.lastKey = key;

  // Les compteurs ne dépendent pas du tri : inutile de les recharger s'il est seul à changer.
  const facetKey = searchKey({ ...filters, tri: '' });
  if (force || facetKey !== view.lastFacetKey) {
    view.lastFacetKey = facetKey;
    facetsCtrl?.abort();
    facetsCtrl = new AbortController();
    loadFacets(filters, facetsCtrl.signal);
  }

  searchCtrl?.abort();
  moreCtrl?.abort();
  searchCtrl = new AbortController();
  const seq = ++view.seq;

  showLoading();

  try {
    const data = await fetchOffers(filters, { offset: 0, limit: PAGE_SIZE, signal: searchCtrl.signal });
    if (seq !== view.seq) return;
    showResults(data);
  } catch (err) {
    if (err.name === 'AbortError' || seq !== view.seq) return;
    view.lastKey = ''; // permettre de relancer la même recherche
    showError(err);
  }
}

async function loadMore() {
  if (view.loadingMore) return;
  const offset = view.offers.length;
  const limit = Math.min(PAGE_SIZE, MAX_RESULTS - offset);
  if (limit <= 0) return;

  view.loadingMore = true;
  const seq = view.seq;
  moreCtrl = new AbortController();
  els.moreBtn.setAttribute('aria-disabled', 'true');
  els.moreBtn.textContent = 'Chargement…';
  els.cards.setAttribute('aria-busy', 'true');

  try {
    const data = await fetchOffers(snapshot(), { offset, limit, signal: moreCtrl.signal });
    if (seq !== view.seq) return;
    view.total = data.total_count;
    const frag = document.createDocumentFragment();
    let firstLink = null;
    for (const offer of data.results) {
      if (view.ids.has(offer.numerooffreforem)) continue; // une offre publiée entre-temps décale les pages
      view.ids.add(offer.numerooffreforem);
      view.offers.push(offer);
      const item = renderCard(offer);
      firstLink ??= item.querySelector('.card-link');
      frag.append(item);
    }
    els.cards.append(frag);
    view.loadingMore = false;
    setCountTexts(view.total);
    updateMore();
    els.resultsStatus.textContent = `${plural(view.offers.length, 'offre affichée', 'offres affichées')} sur ${fmtCount(view.total)}.`;
    firstLink?.focus();
  } catch (err) {
    if (err.name === 'AbortError' || seq !== view.seq) return;
    console.error(err);
    view.loadingMore = false;
    els.moreBtn.removeAttribute('aria-disabled');
    els.moreBtn.textContent = 'Réessayer le chargement';
    els.moreInfo.textContent = errorText(err);
    els.moreInfo.classList.add('is-error');
  } finally {
    if (seq === view.seq) els.cards.setAttribute('aria-busy', 'false');
  }
}

/* -------------------------------------------------------------------------- */
/* Nouvelles offres en direct                                                 */
/* -------------------------------------------------------------------------- */

/** Une recherche vient de s'afficher : elle devient la référence de la veille. */
function resetLive(data) {
  if (live.key !== view.lastKey) live.fresh.clear();
  live.key = view.lastKey;
  live.pending = [];
  live.seen = new Set();
  live.total = data.total_count;
  // Triées par date, les offres affichées servent directement de référence.
  live.seeded = state.tri === 'recent';
  if (live.seeded) for (const offer of data.results) live.seen.add(offer.numerooffreforem);
  renderBanner();
}

/** Vérifie si de nouvelles offres correspondent à la recherche affichée. */
async function pollSearch() {
  const key = view.lastKey;
  if (!key || live.key !== key || view.loadingMore) return;
  const filters = snapshot();
  if (searchKey(filters) !== key) return; // une recherche est en attente (saisie en cours)

  try {
    const data = await fetchOffers({ ...filters, tri: 'recent' }, { offset: 0, limit: PAGE_SIZE });
    if (live.key !== key || view.lastKey !== key) return; // la recherche a changé entre-temps

    const known = (id) => live.seen.has(id) || view.ids.has(id);
    const fresh = live.seeded ? newOffers(data.results, known) : [];
    for (const offer of data.results) live.seen.add(offer.numerooffreforem);
    live.seeded = true;
    live.total = data.total_count;
    if (!fresh.length) return;

    live.pending = [...fresh, ...live.pending];
    renderBanner();
    els.resultsStatus.textContent = `${plural(live.pending.length, 'nouvelle offre correspond', 'nouvelles offres correspondent')} à votre recherche. Bouton « Afficher » en haut de la liste.`;
  } catch (err) {
    console.warn('Vérification des nouvelles offres impossible :', err);
  }
}

function renderBanner() {
  const n = live.pending.length;
  els.newBanner.hidden = n === 0;
  if (n) els.newBannerBtn.textContent = `${plural(n, 'nouvelle offre', 'nouvelles offres')} · Afficher`;
  updateTitle();
}

/** Ajoute en haut de la liste les offres arrivées depuis le chargement. */
function showPending() {
  const items = live.pending.filter((o) => !view.ids.has(o.numerooffreforem));
  live.pending = [];
  renderBanner();
  if (!items.length) return;
  for (const offer of items) live.fresh.add(offer.numerooffreforem);

  // Avec un autre tri, leur place n'est pas en haut : on recharge la liste.
  if (state.tri !== 'recent') {
    runSearch({ force: true });
    return;
  }

  const frag = document.createDocumentFragment();
  for (const offer of items) {
    view.ids.add(offer.numerooffreforem);
    frag.append(renderCard(offer));
  }
  view.offers.unshift(...items);
  els.cards.prepend(frag);
  els.statePanel.hidden = true;
  view.total = Math.max(live.total, view.offers.length);
  setCountTexts(view.total);
  updateMore();
  els.resultsStatus.textContent = `${plural(items.length, 'nouvelle offre ajoutée', 'nouvelles offres ajoutées')} en haut de la liste.`;
  els.cards.querySelector('.card-link')?.focus();
}

function updateTitle() {
  const n = live.pending.length + (keywordAlert?.unread ?? 0);
  document.title = n ? `(${n}) ${BASE_TITLE}` : BASE_TITLE;
}

function describeOffer(offer) {
  return {
    id: String(offer.numerooffreforem),
    title: offer.titreoffre || 'Offre sans intitulé',
    employer: offer.nomemployeur || '',
    place: placeText(offer),
    url: offerUrl(offer),
  };
}

let lastPoll = Date.now();
let polling = null;

/** Une vérification commune toutes les 5 minutes : recherche affichée + alerte. */
function pollAll() {
  if (polling) return polling;
  lastPoll = Date.now();
  polling = Promise.allSettled([pollSearch(), keywordAlert.poll()]).finally(() => {
    polling = null;
  });
  return polling;
}

const keywordAlert = new KeywordAlert({
  describe: describeOffer,
  onUpdate: updateTitle,
  onCheckNow: pollAll,
});

/* -------------------------------------------------------------------------- */
/* Événements                                                                 */
/* -------------------------------------------------------------------------- */

function setFiltersOpen(open) {
  els.filters.classList.toggle('is-open', open);
  els.filtersToggle.setAttribute('aria-expanded', String(open));
}

function focusResults() {
  els.resultsTitle.focus({ preventScroll: true });
  els.resultsTitle.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function bindEvents() {
  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    state.q = els.q.value;
    runSearch();
  });
  els.q.addEventListener('input', () => {
    state.q = els.q.value;
    scheduleSearch(DEBOUNCE_TEXT);
  });

  els.lieu.addEventListener('input', () => {
    state.lieu = els.lieu.value;
    scheduleSearch(DEBOUNCE_TEXT);
  });
  els.lieu.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runSearch();
    }
  });

  els.region.addEventListener('change', () => {
    state.region = els.region.value;
    scheduleSearch();
  });

  for (const key of SELECT_KEYS) {
    els[key].addEventListener('change', () => {
      state[key] = els[key].value;
      scheduleSearch();
    });
  }

  // Une liste mise à jour pendant qu'elle avait le focus est reconstruite en le quittant.
  for (const select of [els.region, ...SELECT_KEYS.map((k) => els[k])]) {
    select.addEventListener('blur', () => pendingSelects.get(select)?.());
  }

  els.exp.addEventListener('change', () => {
    state.exp = els.exp.checked;
    scheduleSearch();
  });

  els.depuis.addEventListener('change', () => {
    state.depuis = Number(els.depuis.value) || 0;
    scheduleSearch();
  });

  els.tri.addEventListener('change', () => {
    state.tri = SORTS.includes(els.tri.value) ? els.tri.value : DEFAULTS.tri;
    scheduleSearch();
  });

  els.rayon.addEventListener('change', () => {
    state.rayon = Number(els.rayon.value) || DEFAULTS.rayon;
    updateGeoUi();
    if (state.geo) {
      setGeoStatus(`Offres à moins de ${state.rayon} km de votre position (précision d'environ 1 km).`);
      scheduleSearch();
    }
  });

  els.geoBtn.addEventListener('click', toggleGeo);

  els.chips.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip');
    if (!btn) return;
    const buttons = [...els.chips.querySelectorAll('.chip')];
    const index = buttons.indexOf(btn);
    removeFilter(btn.dataset.key);
    const next = els.chips.querySelectorAll('.chip');
    const target = next[Math.min(index, next.length - 1)];
    if (target) target.focus();
    else els.resultsTitle.focus();
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-action="reset"]')) return;
    resetFilters();
    els.q.focus();
  });

  els.moreBtn.addEventListener('click', loadMore);
  els.newBannerBtn.addEventListener('click', showPending);

  els.filtersToggle.addEventListener('click', () => {
    setFiltersOpen(!els.filters.classList.contains('is-open'));
  });
  els.filtersDone.addEventListener('click', () => {
    setFiltersOpen(false);
    focusResults();
  });

  // Infobulles : survol, focus, clic (écrans tactiles) et touche Échap.
  for (const tip of document.querySelectorAll('.tip')) {
    const btn = tip.querySelector('.tip-btn');
    btn.addEventListener('click', () => {
      const open = !tip.classList.contains('is-open');
      tip.classList.toggle('is-open', open);
      tip.classList.remove('is-dismissed');
      btn.setAttribute('aria-expanded', String(open));
    });
    btn.addEventListener('blur', () => {
      tip.classList.remove('is-open', 'is-dismissed');
      btn.setAttribute('aria-expanded', 'false');
    });
    tip.addEventListener('mouseleave', () => tip.classList.remove('is-dismissed'));
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const tip of document.querySelectorAll('.tip')) {
      tip.classList.add('is-dismissed');
      tip.classList.remove('is-open');
      tip.querySelector('.tip-btn')?.setAttribute('aria-expanded', 'false');
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Démarrage                                                                  */
/* -------------------------------------------------------------------------- */

function init() {
  Object.assign(state, readUrl());
  syncControls();
  if (state.geo) setGeoStatus(`Offres à moins de ${state.rayon} km de la position indiquée dans le lien.`);
  bindEvents();
  runSearch();

  // Veille : toutes les 5 minutes, et dès le retour sur l'onglet si la dernière vérification est ancienne.
  setInterval(pollAll, POLL_MS);
  const pollIfStale = () => {
    if (!document.hidden && Date.now() - lastPoll >= POLL_MS) pollAll();
  };
  document.addEventListener('visibilitychange', pollIfStale);
  window.addEventListener('online', pollIfStale);

  if (window.location.hash === '#alerte') keywordAlert.open({ focus: true });
  updateTitle();
}

init();
