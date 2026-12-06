/*
 * Registers the service worker (public/sw.js). Browsers only allow it in a secure context: https, or
 * http://localhost on the server machine itself. start.bat serves https://<LAN IP> through Caddy (see
 * docs/en/https.md); with HTTPS_MODE=off (http://<LAN IP>:3000) the app works online only on phones.
 *
 * Updates never interrupt the user: a new version waits until they press "Update", and the offline
 * queue lives in IndexedDB, which a reload does not touch.
 */

type Listener = (waiting: ServiceWorker | null) => void;
let waiting: ServiceWorker | null = null;
const listeners = new Set<Listener>();

function announce(sw: ServiceWorker | null) {
  waiting = sw;
  for (const fn of listeners) fn(sw);
}

export function onUpdateReady(fn: Listener) {
  listeners.add(fn);
  fn(waiting);
  return () => void listeners.delete(fn);
}

/** Activates the waiting version; the page reloads once it has taken over. */
export function applyUpdate() {
  waiting?.postMessage({ type: 'SKIP_WAITING' });
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext || import.meta.env.DEV) return;
  let reloading = false;
  // Only a replacement needs a reload. The very first install also fires controllerchange (clients.claim),
  // and reloading then would throw away whatever the user started on their first visit.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !hadController) return;
    reloading = true;
    window.location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) announce(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const sw = reg.installing;
          sw?.addEventListener('statechange', () => {
            // The first install needs no prompt; a replacement does.
            if (sw.state === 'installed' && navigator.serviceWorker.controller) announce(sw);
          });
        });
        // Pages open from the cached shell (sw.template.js), so new versions are found here: when the app
        // comes back to the foreground, and now and then for long-open tabs. A server that is off just
        // makes the check fail quietly.
        const check = () => void reg.update().catch(() => undefined);
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
        setInterval(check, 60 * 60_000);
      })
      .catch((err) => console.warn('Service worker registration failed', err));
  });
}
