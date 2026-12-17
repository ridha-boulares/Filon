/*
 * Filon — service worker minimal.
 *
 * Il sert uniquement à afficher les notifications d'alerte (obligatoire sur Android)
 * et à réagir quand on clique dessus. Il ne met rien en cache : le site reste
 * toujours à jour et fonctionne exactement comme sans lui.
 */

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;

  event.waitUntil((async () => {
    // Une seule offre : ouvrir sa fiche sur leforem.be.
    if (url && /^https?:\/\//.test(url)) {
      await self.clients.openWindow(url);
      return;
    }
    // Plusieurs offres : revenir sur Filon et ouvrir le panneau d'alerte.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const filon = windows.find((w) => w.url.startsWith(self.registration.scope));
    if (filon) {
      filon.postMessage({ type: 'filon:alerte' });
      await filon.focus();
      return;
    }
    await self.clients.openWindow(new URL('./#alerte', self.registration.scope).href);
  })());
});
