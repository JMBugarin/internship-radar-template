// Push and notification clicks only. No fetch handler: responses are never cached.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' ? data.title : 'Internship Radar';
  const body = typeof data.body === 'string' ? data.body : 'New strong match';
  event.waitUntil(self.registration.showNotification(title, { body, tag: typeof data.tag === 'string' ? data.tag : undefined, icon: '/icon-192.png', data: { url: '/' } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin) return w.focus();
      }
      return self.clients.openWindow('/');
    }),
  );
});
