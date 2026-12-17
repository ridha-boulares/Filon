/**
 * Accès à l'API Explore v2.1 d'Opendatasoft, jeu de données « Offres d'emploi Forem ».
 *
 * Ce module ne touche pas au DOM : il construit les requêtes (where / refine),
 * les envoie avec fetch et normalise les erreurs.
 */

/** Point d'entrée de l'API. Pour utiliser le miroir ODWB, remplacez simplement cette ligne par :
 *  'https://www.odwb.be/api/explore/v2.1/catalog/datasets/offres-d-emploi-forem'
 *  (pensez alors à garder ce domaine dans la directive connect-src de index.html). */
export const BASE = 'https://leforem-digitalwallonia.opendatasoft.com/api/explore/v2.1/catalog/datasets/offres-d-emploi-forem';

/** Nombre d'offres chargées à chaque appel. */
export const PAGE_SIZE = 20;

/** L'API refuse offset + limit > 10 000. */
export const MAX_RESULTS = 10000;

/**
 * Le jeu contient une petite part d'offres dont la diffusion est terminée (≈ 1 %).
 * Elles mènent souvent à une fiche indisponible : on les masque par défaut.
 */
export const HIDE_EXPIRED = true;

/** Filtres de l'interface alimentés par une facette → champ du jeu de données. */
export const FACET_FIELDS = Object.freeze({
  region: 'lieuxtravailregion',
  secteur: 'secteurs',
  contrat: 'typecontrat',
  regime: 'regimetravail',
  etudes: 'niveauxetudes',
  langue: 'langues',
});

/** Champs réellement affichés : on ne télécharge pas le reste. */
const SELECT_FIELDS = [
  'numerooffreforem',
  'titreoffre',
  'nomemployeur',
  'secteurs',
  'typecontrat',
  'regimetravail',
  'experiencerequise',
  'lieuxtravaillocalite',
  'lieuxtravailcodepostal',
  'lieuxtravailregion',
  'nombrepostes',
  'url',
  'datedebutdiffusion',
  'datefindiffusion',
].join(',');

const SORTS = {
  recent: 'datedebutdiffusion desc, numerooffreforem desc',
  fin: 'datefindiffusion asc, numerooffreforem asc',
};

const OFFER_PAGE = 'https://www.leforem.be/recherche-offres/offre-detail/';

/* -------------------------------------------------------------------------- */
/* Erreurs                                                                    */
/* -------------------------------------------------------------------------- */

export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {{status?: number, code?: string|number|null, quota?: boolean, resetTime?: string|null}} [info]
   */
  constructor(message, { status = 0, code = null, quota = false, resetTime = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.quota = quota;
    this.resetTime = resetTime;
  }
}

/* -------------------------------------------------------------------------- */
/* Outils                                                                     */
/* -------------------------------------------------------------------------- */

/** Date locale au format AAAA-MM-JJ. */
export function isoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function daysAgo(n) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return d;
}

/** Littéral de chaîne ODSQL entre guillemets doubles. */
function quote(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Nettoie une saisie libre avant de l'injecter dans search(). */
export function cleanText(value) {
  return String(value ?? '')
    .replace(/["\\]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

/**
 * Interprète le champ « Commune ou code postal ».
 * 4 chiffres → code postal ; chiffres incomplets → ignoré ; sinon → commune.
 * @returns {{type: 'cp'|'commune', value: string} | null}
 */
export function parseLieu(value) {
  const text = cleanText(value);
  if (!text) return null;
  if (/^\d+$/.test(text)) return text.length === 4 ? { type: 'cp', value: text } : null;
  return { type: 'commune', value: text };
}

function toQuery(params) {
  return params
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/* -------------------------------------------------------------------------- */
/* Construction des filtres                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Traduit l'état des filtres en clauses where / refine (toutes combinées en ET).
 * @param {object} f        état des filtres (voir app.js)
 * @param {string} [exclude] clé de facette à ignorer (pour calculer ses propres compteurs)
 */
export function buildClauses(f, exclude = null) {
  const where = [];
  const refine = [];

  if (HIDE_EXPIRED) where.push(`datefindiffusion >= date'${isoDate(daysAgo(0))}'`);

  const q = cleanText(f.q);
  if (q) {
    const s = quote(q);
    where.push(`(search(titreoffre, ${s}) OR search(metier, ${s}) OR search(nomemployeur, ${s}))`);
  }

  const lieu = parseLieu(f.lieu);
  if (lieu?.type === 'cp') refine.push(`lieuxtravailcodepostal:${quote(lieu.value)}`);
  if (lieu?.type === 'commune') where.push(`search(lieuxtravaillocalite, ${quote(lieu.value)})`);

  if (f.geo && Number.isFinite(f.geo.lat) && Number.isFinite(f.geo.lon)) {
    // WKT : la longitude d'abord, puis la latitude.
    const radius = Number(f.rayon) || 10;
    where.push(`within_distance(lieuxtravailgeo, geom'POINT(${f.geo.lon} ${f.geo.lat})', ${radius}km)`);
  }

  if (f.exp) where.push('experiencerequise is not null');

  const days = Number(f.depuis);
  if (days > 0) where.push(`datedebutdiffusion >= date'${isoDate(daysAgo(days))}'`);

  for (const [key, field] of Object.entries(FACET_FIELDS)) {
    if (f[key] && key !== exclude) refine.push(`${field}:${quote(f[key])}`);
  }

  return { where, refine };
}

function clausesToParams({ where, refine }) {
  const params = [];
  if (where.length) params.push(['where', where.join(' AND ')]);
  for (const r of refine) params.push(['refine', r]);
  return params;
}

/* -------------------------------------------------------------------------- */
/* Requêtes                                                                   */
/* -------------------------------------------------------------------------- */

async function request(path, params, signal) {
  const url = `${BASE}/${path}?${toQuery(params)}`;

  let response;
  try {
    response = await fetch(url, { signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('Impossible de joindre le service de données.', { status: 0 });
  }

  let body = null;
  try {
    body = await response.json();
  } catch (err) {
    if (err.name === 'AbortError') throw err;
  }

  const code = body?.errorcode ?? body?.error_code ?? null;
  if (response.status === 429 || String(code) === '10005') {
    throw new ApiError(body?.error || 'Quota d\'appels atteint.', {
      status: response.status,
      code,
      quota: true,
      resetTime: body?.reset_time ?? response.headers.get('x-ratelimit-reset'),
    });
  }

  if (!response.ok || !body) {
    throw new ApiError(body?.message || body?.error || `Erreur HTTP ${response.status}`, {
      status: response.status,
      code,
    });
  }

  return body;
}

/**
 * Liste paginée des offres.
 * @returns {Promise<{total_count: number, results: object[]}>}
 */
export async function fetchOffers(filters, { offset = 0, limit = PAGE_SIZE, signal } = {}) {
  const safeLimit = Math.max(0, Math.min(limit, 100, MAX_RESULTS - offset));
  const params = [
    ['select', SELECT_FIELDS],
    ['limit', safeLimit],
    ['offset', offset],
    ['order_by', SORTS[filters.tri] || SORTS.recent],
    ...clausesToParams(buildClauses(filters)),
  ];
  const body = await request('records', params, signal);
  return { total_count: body.total_count ?? 0, results: Array.isArray(body.results) ? body.results : [] };
}

function readFacets(body) {
  const out = {};
  const byField = Object.fromEntries(Object.entries(FACET_FIELDS).map(([k, field]) => [field, k]));
  for (const group of body.facets || []) {
    const key = byField[group.name];
    if (!key) continue;
    out[key] = (group.facets || []).map((f) => ({ value: f.value, count: f.count }));
  }
  return out;
}

/**
 * Compteurs des facettes. Chaque facette tient compte de tous les AUTRES filtres :
 * une facette déjà filtrée est recalculée sans son propre filtre, sinon elle ne
 * contiendrait plus que la valeur choisie.
 * @returns {Promise<Record<string, {value: string, count: number}[]>>}
 */
export async function fetchFacets(filters, signal) {
  const keys = Object.keys(FACET_FIELDS);
  const active = keys.filter((k) => filters[k]);
  const inactive = keys.filter((k) => !filters[k]);

  const calls = [];
  if (inactive.length) {
    calls.push(request('facets', [
      ...inactive.map((k) => ['facet', FACET_FIELDS[k]]),
      ...clausesToParams(buildClauses(filters)),
    ], signal));
  }
  for (const k of active) {
    calls.push(request('facets', [
      ['facet', FACET_FIELDS[k]],
      ...clausesToParams(buildClauses(filters, k)),
    ], signal));
  }

  const bodies = await Promise.all(calls);
  return Object.assign({}, ...bodies.map(readFacets));
}

/**
 * Recherche de domaines d'activité au-delà des 100 premières valeurs de la facette.
 * Regroupe les offres par secteur (les champs multivalués sont dépliés par group_by).
 * @returns {Promise<{value: string, count: number}[]>}
 */
export async function searchSectors(filters, text, signal) {
  const term = cleanText(text);
  if (!term) return [];
  const clauses = buildClauses(filters, 'secteur');
  clauses.where.push(`search(secteurs, ${quote(term)})`);
  const body = await request('records', [
    ['select', 'secteurs, count(*) as n'],
    ['group_by', 'secteurs'],
    ['order_by', 'n desc'],
    ['limit', 100],
    ...clausesToParams(clauses),
  ], signal);
  return (body.results || [])
    .filter((r) => r.secteurs)
    .map((r) => ({ value: r.secteurs, count: r.n }));
}

/**
 * Offres les plus récentes qui contiennent un mot-clé n'importe où dans l'offre
 * (recherche plein texte : intitulé, employeur, métier, commune, province…).
 * @returns {Promise<{total_count: number, results: object[]}>}
 */
export async function fetchKeywordLatest(keyword, { limit = 50, signal } = {}) {
  const term = cleanText(keyword);
  if (!term) return { total_count: 0, results: [] };
  const where = [quote(term)];
  if (HIDE_EXPIRED) where.push(`datefindiffusion >= date'${isoDate(daysAgo(0))}'`);
  const body = await request('records', [
    ['select', SELECT_FIELDS],
    ['limit', Math.min(limit, 100)],
    ['order_by', SORTS.recent],
    ['where', where.join(' AND ')],
  ], signal);
  return { total_count: body.total_count ?? 0, results: Array.isArray(body.results) ? body.results : [] };
}

/**
 * Repère les offres apparues depuis la dernière vérification.
 * `results` est trié de la plus récente à la plus ancienne. Une offre inconnue placée
 * APRÈS la dernière offre déjà connue n'est pas nouvelle : elle remonte seulement parce
 * qu'une offre plus récente a été retirée du jeu de données.
 * @param {object[]} results
 * @param {(id: string) => boolean} isKnown
 */
export function newOffers(results, isKnown) {
  let lastKnown = -1;
  results.forEach((offer, i) => {
    if (isKnown(offer.numerooffreforem)) lastKnown = i;
  });
  const scope = lastKnown === -1 ? results : results.slice(0, lastKnown);
  return scope.filter((offer) => !isKnown(offer.numerooffreforem));
}

/** Lien vers la fiche officielle de l'offre (http/https uniquement). */
export function offerUrl(offer) {
  const fallback = OFFER_PAGE + encodeURIComponent(offer.numerooffreforem ?? '');
  if (!offer.url) return fallback;
  try {
    const u = new URL(offer.url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : fallback;
  } catch {
    return fallback;
  }
}
