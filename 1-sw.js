/* Keeps a copy of the app and the reading engine on this computer so the tool
 * still works on a weak connection after the first visit. */
var CACHE = 'screenshot-cleaner-v1';
var SHELL = ['./', 'index.html', 'app.js', 'tesseract.min.js', 'worker.min.js',
  'tesseract-core-simd-lstm.wasm.js', 'eng.traineddata.gz'];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(SHELL.map(function (url) {
        return cache.add(url).catch(function () { /* a miss here is retried on first use */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (key) { return key !== CACHE; })
        .map(function (key) { return caches.delete(key); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // The page and its own code always try the network first, so a new version
  // lands the next time he opens the page. The heavy reading engine is served
  // from the saved copy first, so it still works on a weak connection.
  var isPage = request.mode === 'navigate' || /\.html?$/.test(url.pathname) ||
    /(?:^|\/)app\.js$/.test(url.pathname) || url.pathname.slice(-1) === '/';
  if (isPage) {
    event.respondWith(
      fetch(request).then(function (response) {
        var copy = response.clone();
        caches.open(CACHE).then(function (cache) { cache.put(request, copy); });
        return response;
      }).catch(function () {
        return caches.match(request).then(function (hit) { return hit || caches.match('index.html'); });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(function (hit) {
      if (hit) return hit;
      return fetch(request).then(function (response) {
        if (response && response.status === 200 && response.type === 'basic') {
          var copy = response.clone();
          caches.open(CACHE).then(function (cache) { cache.put(request, copy); });
        }
        return response;
      });
    })
  );
});
