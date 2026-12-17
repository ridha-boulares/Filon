/**
 * Filon — alertes sur téléphone via ntfy.
 *
 * Lancé par .github/workflows/alertes-ntfy.yml (toutes les 15 minutes environ).
 * Pour chaque mot-clé, cherche les offres en cours qui le contiennent (recherche plein
 * texte, comme l'alerte de la page) et envoie les nouvelles sur un canal ntfy.
 *
 * Variables d'environnement :
 *   MOTS_CLES     mots-clés séparés par des virgules, ex. « namur, comptable »   (obligatoire)
 *   NTFY_TOPIC    nom du canal ntfy (à mettre dans un secret GitHub)             (obligatoire)
 *   NTFY_SERVER   serveur ntfy (défaut : https://ntfy.sh)
 *   NTFY_TOKEN    jeton d'accès, si le canal est protégé
 *   FILON_URL     adresse du site Filon (lien des notifications groupées)
 *   ALERTES_TEST  « 1 » : envoie en plus l'offre la plus récente de chaque mot-clé
 *   ALERTES_ETAT  fichier des offres déjà signalées (défaut : .alertes/vus.json)
 *
 * Aucune dépendance : Node 20 ou plus récent (fetch intégré).
 * Le module se charge aussi dans un navigateur (sans le point d'entrée Node), pour les tests.
 */

export const API_BASES = [
  'https://leforem-digitalwallonia.opendatasoft.com/api/explore/v2.1/catalog/datasets/offres-d-emploi-forem',
  'https://www.odwb.be/api/explore/v2.1/catalog/datasets/offres-d-emploi-forem', // miroir, quota séparé
];

const OFFER_PAGE = 'https://www.leforem.be/recherche-offres/offre-detail/';
const SELECT = [
  'numerooffreforem', 'titreoffre', 'nomemployeur', 'typecontrat', 'regimetravail',
  'lieuxtravaillocalite', 'lieuxtravailcodepostal', 'lieuxtravailregion', 'url', 'datedebutdiffusion',
].join(',');
const LIMIT = 100;       // offres récentes comparées à chaque passage
const MAX_SEEN = 3000;   // identifiants mémorisés par mot-clé
const MAX_SINGLE = 3;    // au-delà, une seule notification groupée par mot-clé
const MAX_LISTED = 5;    // lignes dans une notification groupée

/* -------------------------------------------------------------------------- */
/* Outils                                                                     */
/* -------------------------------------------------------------------------- */

export function cleanText(value) {
  return String(value ?? '')
    .replace(/["\\]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

/** « Namur, comptable ;namur » → ["namur", "comptable"] */
export function parseKeywords(text) {
  return [...new Set(
    String(text ?? '')
      .split(/[,;\n]/)
      .map((k) => cleanText(k).toLowerCase())
      .filter((k) => k.length >= 2),
  )];
}

export function buildUrl(base, keyword, today) {
  const params = [
    ['select', SELECT],
    ['where', `"${cleanText(keyword)}" AND datefindiffusion >= date'${today}'`],
    ['order_by', 'datedebutdiffusion desc, numerooffreforem desc'],
    ['limit', String(LIMIT)],
  ];
  return `${base}/records?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

/** Offres en cours contenant le mot-clé, les plus récentes d'abord. Essaie le miroir en cas d'échec. */
export async function fetchLatest(keyword, { fetchImpl = fetch, bases = API_BASES, today } = {}) {
  let lastError = null;
  for (const base of bases) {
    try {
      const res = await fetchImpl(buildUrl(base, keyword, today));
      const body = await res.json().catch(() => null);
      if (res.ok && body && Array.isArray(body.results)) return body.results;
      const quota = res.status === 429 || String(body?.errorcode ?? body?.error_code) === '10005';
      lastError = new Error(`HTTP ${res.status}${quota ? ' (quota atteint)' : ''} sur ${new URL(base).host}`);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error('aucune API configurée');
}

/** Même règle que js/api.js : une offre inconnue sous la dernière offre connue n'est pas nouvelle. */
export function newOffers(results, isKnown) {
  let lastKnown = -1;
  results.forEach((offer, i) => {
    if (isKnown(offer.numerooffreforem)) lastKnown = i;
  });
  const scope = lastKnown === -1 ? results : results.slice(0, lastKnown);
  return scope.filter((offer) => !isKnown(offer.numerooffreforem));
}

function titleCase(s) {
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-'’(])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());
}

export function placeOf(offer) {
  const towns = (offer.lieuxtravaillocalite || []).filter(Boolean).map(titleCase);
  const unique = [...new Set(towns)];
  if (unique.length) return unique.length > 2 ? `${unique.slice(0, 2).join(', ')} +${unique.length - 2}` : unique.join(', ');
  const regions = offer.lieuxtravailregion || [];
  return regions.find((r) => r.startsWith('Province')) || regions[0] || '';
}

export function offerUrl(offer) {
  const fallback = OFFER_PAGE + encodeURIComponent(offer.numerooffreforem ?? '');
  try {
    const u = new URL(offer.url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : fallback;
  } catch {
    return fallback;
  }
}

/** Messages ntfy (format JSON) pour les nouvelles offres d'un mot-clé. */
export function buildMessages(keyword, offers, { filonUrl = '', test = false } = {}) {
  if (offers.length <= MAX_SINGLE) {
    return offers.map((o) => {
      const url = offerUrl(o);
      return {
        title: `${test ? 'Test · ' : ''}Nouvelle offre · ${keyword}`,
        message: [
          o.titreoffre || 'Offre sans intitulé',
          [o.nomemployeur, placeOf(o)].filter(Boolean).join(' · '),
          [o.typecontrat, o.regimetravail].filter(Boolean).join(' · '),
        ].filter(Boolean).join('\n'),
        click: url,
        tags: ['briefcase'],
        actions: [{ action: 'view', label: 'Voir l\'offre', url, clear: true }],
      };
    });
  }
  const lines = offers.slice(0, MAX_LISTED).map((o) => `• ${o.titreoffre || 'Offre'}${placeOf(o) ? ` — ${placeOf(o)}` : ''}`);
  const rest = offers.length - MAX_LISTED;
  if (rest > 0) lines.push(`… et ${rest} autre${rest > 1 ? 's' : ''}`);
  return [{
    title: `${offers.length} nouvelles offres · ${keyword}`,
    message: lines.join('\n'),
    tags: ['briefcase'],
    ...(filonUrl ? { click: filonUrl } : {}),
  }];
}

export async function publish(payload, { server, topic, token, fetchImpl = fetch }) {
  const res = await fetchImpl(`${server.replace(/\/+$/, '')}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ topic, ...payload }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ntfy HTTP ${res.status} ${text.slice(0, 200)}`.trim());
  }
}

/* -------------------------------------------------------------------------- */
/* Passage complet                                                            */
/* -------------------------------------------------------------------------- */

export async function run({
  env,
  loadState,
  saveState,
  fetchImpl = fetch,
  log = (m) => console.log(m),
  warn = (m) => console.log(`::warning::${m}`),
  today = new Date().toISOString().slice(0, 10),
}) {
  const keywords = parseKeywords(env.MOTS_CLES);
  const topic = String(env.NTFY_TOPIC ?? '').trim();
  if (!keywords.length || !topic) {
    log('Alertes non configurées : définissez la variable MOTS_CLES et le secret NTFY_TOPIC (voir le README).');
    return { sent: 0 };
  }
  const ntfy = {
    server: String(env.NTFY_SERVER || 'https://ntfy.sh'),
    topic,
    token: String(env.NTFY_TOKEN ?? '').trim(),
    fetchImpl,
  };

  const state = (await loadState()) || {};
  state.version = 1;
  state.keywords = state.keywords && typeof state.keywords === 'object' ? state.keywords : {};
  let sent = 0;

  for (const keyword of keywords) {
    let results;
    try {
      results = await fetchLatest(keyword, { fetchImpl, today });
    } catch (err) {
      warn(`« ${keyword} » : API indisponible (${err.message}). Nouvel essai au prochain passage.`);
      continue;
    }
    const ids = results.map((o) => String(o.numerooffreforem));

    if (env.ALERTES_TEST === '1') {
      if (results[0]) {
        try {
          await publish(buildMessages(keyword, [results[0]], { test: true })[0], ntfy);
          sent += 1;
          log(`« ${keyword} » : notification de test envoyée.`);
        } catch (err) {
          warn(`« ${keyword} » : test ntfy impossible (${err.message}).`);
        }
      } else {
        log(`« ${keyword} » : aucune offre en cours, pas de test possible.`);
      }
    }

    const known = state.keywords[keyword];
    if (!Array.isArray(known)) {
      // Premier passage (ou liste perdue) : on mémorise sans notifier, pour éviter une avalanche.
      state.keywords[keyword] = ids.slice(0, MAX_SEEN);
      log(`« ${keyword} » : première vérification, ${ids.length} offres en cours mémorisées sans notification.`);
      continue;
    }

    const seen = new Set(known.map(String));
    const fresh = newOffers(results, (id) => seen.has(String(id)));
    const freshIds = new Set(fresh.map((o) => String(o.numerooffreforem)));

    if (!fresh.length) {
      state.keywords[keyword] = [...new Set([...ids, ...known])].slice(0, MAX_SEEN);
      log(`« ${keyword} » : aucune nouvelle offre.`);
      continue;
    }

    const messages = buildMessages(keyword, fresh, { filonUrl: env.FILON_URL });
    try {
      for (const message of messages) {
        await publish(message, ntfy);
        sent += 1;
      }
      state.keywords[keyword] = [...new Set([...ids, ...known])].slice(0, MAX_SEEN);
      log(`« ${keyword} » : ${fresh.length} nouvelle(s) offre(s), ${messages.length} notification(s) envoyée(s).`);
    } catch (err) {
      // Les nouvelles offres restent « inconnues » : elles seront renvoyées au prochain passage.
      state.keywords[keyword] = [...new Set([...ids.filter((id) => !freshIds.has(id)), ...known])].slice(0, MAX_SEEN);
      warn(`« ${keyword} » : envoi ntfy impossible (${err.message}). Nouvel essai au prochain passage.`);
    }
  }

  // Oublier les mots-clés retirés de MOTS_CLES.
  for (const keyword of Object.keys(state.keywords)) {
    if (!keywords.includes(keyword)) delete state.keywords[keyword];
  }
  state.updated = new Date().toISOString();
  await saveState(state);
  return { sent };
}

/* -------------------------------------------------------------------------- */
/* Point d'entrée Node (ignoré dans un navigateur)                            */
/* -------------------------------------------------------------------------- */

if (typeof process !== 'undefined' && process.argv?.[1]) {
  const { pathToFileURL } = await import('node:url');
  if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const file = process.env.ALERTES_ETAT || '.alertes/vus.json';
    await run({
      env: process.env,
      loadState: async () => {
        try {
          return JSON.parse(await fs.readFile(file, 'utf8'));
        } catch {
          return null;
        }
      },
      saveState: async (state) => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, JSON.stringify(state));
      },
    });
  }
}
