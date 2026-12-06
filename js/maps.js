/* BARQ Maps helper — Google Maps integration (owner-approved preparation, 2026-12-04).
   Loaded BEFORE js/app.js (see index.html); exposes window.BARQ_MAPS.

   TWO MODES, by design:
   - NO API KEY (BARQ_CONFIG.GOOGLE_MAPS_API_KEY is empty — the shipped default):
     hasKey() is false, every helper resolves null/false, and js/app.js renders
     NO map UI at all — the app behaves exactly as it did before this module.
   - KEY PRESENT: the Google Maps JavaScript API (libraries=geometry) is
     lazy-loaded on first use; pin pickers, reverse geocoding, Distance Matrix
     road distances and the lightweight live-location watch activate.
   Any load failure (offline, blocked, bad key) resolves false/null — callers
   always fall back to the text-based flow (center + zone + exact address). */
(function (root) {
  'use strict';

  function cfgKey() {
    try { const c = root.BARQ_CONFIG || {}; return String(c.GOOGLE_MAPS_API_KEY || '').trim(); }
    catch (e) { return ''; }
  }
  function hasKey() { return cfgKey().length > 0; }
  function gmaps() { return (root.google && root.google.maps) || null; }

  let loadPromise = null, loadFailed = false;
  /* Lazy-load the Google Maps JS API once. Resolves true when google.maps is
     usable, false otherwise (no key / network / blocked). Never rejects. */
  function load() {
    if (!hasKey()) return Promise.resolve(false);
    if (gmaps()) return Promise.resolve(true);
    if (loadFailed) return Promise.resolve(false);
    if (loadPromise) return loadPromise;
    loadPromise = new Promise(resolve => {
      try {
        const s = document.createElement('script');
        s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(cfgKey()) +
                '&libraries=geometry&language=ar&region=JO';
        s.async = true; s.defer = true;
        s.onload = () => resolve(!!gmaps());
        s.onerror = () => { loadFailed = true; resolve(false); };
        (document.head || document.body || document.documentElement).appendChild(s);
      } catch (e) { loadFailed = true; resolve(false); }
    });
    return loadPromise;
  }

  /* Draggable-pin picker on element `el`, centred on opts.center ({lat,lng}).
     opts.onChange(lat, lng) fires on pin drag-end and on map click.
     Returns { map, marker, getPosition, setPosition } or null when unavailable. */
  function createPinPicker(el, opts) {
    const g = gmaps(); if (!g || !el) return null;
    opts = opts || {};
    const center = opts.center || { lat: 31.9539, lng: 35.9106 }; // Amman fallback
    let pos = { lat: Number(center.lat), lng: Number(center.lng) };
    const map = new g.Map(el, { center: pos, zoom: opts.zoom || 13,
      mapTypeControl: false, streetViewControl: false, fullscreenControl: false });
    const marker = new g.Marker({ position: pos, map, draggable: true, title: opts.title || 'الموقع' });
    function emit() { if (typeof opts.onChange === 'function') opts.onChange(pos.lat, pos.lng); }
    if (marker.addListener) marker.addListener('dragend', () => {
      const p = marker.getPosition && marker.getPosition();
      if (p) { pos = { lat: p.lat(), lng: p.lng() }; emit(); }
    });
    if (map.addListener) map.addListener('click', e => {
      if (e && e.latLng) { pos = { lat: e.latLng.lat(), lng: e.latLng.lng() };
        if (marker.setPosition) marker.setPosition(e.latLng); emit(); }
    });
    return { map, marker,
      getPosition: () => ({ lat: pos.lat, lng: pos.lng }),
      setPosition: (lat, lng) => { pos = { lat: Number(lat), lng: Number(lng) };
        if (marker.setPosition) marker.setPosition(pos);
        if (map.setCenter) map.setCenter(pos); } };
  }

  /* Read-only map with static markers (e.g. driver location + pickup pin).
     opts.markers: [{lat, lng, title}]. Returns { map, markers } or null. */
  function createViewerMap(el, opts) {
    const g = gmaps(); if (!g || !el) return null;
    opts = opts || {};
    const list = (opts.markers || []).filter(m => m && isFinite(Number(m.lat)) && isFinite(Number(m.lng)));
    if (!list.length) return null;
    const map = new g.Map(el, { center: { lat: Number(list[0].lat), lng: Number(list[0].lng) },
      zoom: opts.zoom || 13, mapTypeControl: false, streetViewControl: false, fullscreenControl: false });
    const markers = list.map(m => new g.Marker({ position: { lat: Number(m.lat), lng: Number(m.lng) }, map, title: m.title || '' }));
    return { map, markers };
  }

  /* SERVICE ACCESS RULE (§26, verified live 2026-12-04): Distance Matrix and
     Geocoding are called ONLY through the JS API library services below
     (google.maps.DistanceMatrixService / google.maps.Geocoder) — NEVER via
     the HTTP JSON endpoints (maps.googleapis.com/maps/api/distancematrix/json
     or /geocode/json). The owner's key is referrer-restricted by design, and
     Google rejects referrer-restricted keys on those endpoints with
     REQUEST_DENIED ("API keys with referer restrictions cannot be used with
     this API" — reproduced directly). Do not "simplify" these calls to
     fetch(): that silently breaks distance + geocoding (both resolve null
     and pricing falls back to the stored/admin distances). */

  /* STATUS RECORDING (§27): every call to the two helpers below records the
     status Google returned on BARQ_MAPS.lastDistanceStatus /
     BARQ_MAPS.lastGeocodeStatus ('OK', 'REQUEST_DENIED', 'ZERO_RESULTS', …;
     'UNAVAILABLE' when the JS service object is missing, 'ERROR' when the
     call itself threw). The helpers still resolve null on any failure and
     never throw — the recording exists so the app can SHOW the passenger why
     the map measurement failed instead of silently falling back (and so a
     Google-side denial, e.g. billing verification not completed, is
     diagnosable from the live page). */

  /* §28 — FREE FALLBACK PROVIDERS (v22): the owner's Google project returns
     REQUEST_DENIED for Distance Matrix + Geocoding because the free-trial
     billing verification was never completed, and the owner declines to add
     a card. So when a Google helper resolves null (ANY non-OK status), the
     SAME measurement is retried against the free OpenStreetMap services —
     no key, no billing, CORS-enabled:
       distance  -> OSRM public routing API (router.project-osrm.org)
       geocoding -> Nominatim (nominatim.openstreetmap.org)
     An OSRM/Nominatim result is a real measured road distance / address and
     counts exactly like a Google one downstream (the price summary names it
     «عبر الخريطة»); the v21 failure note appears only when BOTH providers
     fail. HONESTY/OPS: the OSRM public server is a free DEMO service with
     fair-use limits — fine for closed testing and early volume; production
     can self-host OSRM (same response shape) or complete Google billing
     later, with NO change to this module's contract either way.

     SOURCE + STATUS RECORDING (§28, extends §27): every call records
     BARQ_MAPS.lastDistanceSource ('google' | 'osrm' | null) and
     lastGeocodeSource ('google' | 'nominatim' | null) — null when no
     provider produced a result. The status fields keep the §27 scheme for
     Google ('OK', 'REQUEST_DENIED', element status, 'UNAVAILABLE', 'ERROR')
     and gain 'OSRM_OK' / 'NOMINATIM_OK' when the fallback wins. When BOTH
     providers fail, the recorded status stays the most actionable one:
     Google's service/element status when Google actually answered,
     otherwise 'OSRM_ERROR' / 'NOMINATIM_ERROR'. */

  function fetchJson(url) {
    if (typeof fetch !== 'function') return Promise.resolve(null);
    try {
      return fetch(url, { headers: { 'Accept': 'application/json' } })
        .then(r => (r && r.ok) ? r.json() : null)
        .catch(() => null);
    } catch (e) { return Promise.resolve(null); }
  }

  /* OSRM driving distance (km, 0.1 precision) between two {lat,lng} points,
     or null. NOTE the OSRM URL takes LONGITUDE first: /{lng},{lat};{lng},{lat}. */
  function osrmDistanceKm(from, to) {
    const url = 'https://router.project-osrm.org/route/v1/driving/' +
      Number(from.lng) + ',' + Number(from.lat) + ';' + Number(to.lng) + ',' + Number(to.lat) +
      '?overview=false';
    return fetchJson(url).then(data => {
      const d = data && data.code === 'Ok' && data.routes && data.routes[0] && data.routes[0].distance;
      return (typeof d === 'number' && isFinite(d)) ? Math.round(d / 100) / 10 : null;
    });
  }

  /* Nominatim reverse geocode -> display_name (Arabic preferred), or null. */
  function nominatimReverse(lat, lng) {
    const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' +
      Number(lat) + '&lon=' + Number(lng) + '&accept-language=ar';
    return fetchJson(url).then(data =>
      (data && data.display_name) ? String(data.display_name) : null);
  }

  /* Nominatim FORWARD search (Stage 14, v46): a free-text place query
     -> the best single candidate { lat, lng, displayName }, or null.
     Used ONLY by the admin locality-coordinates tool, to PROPOSE a
     point the admin then inspects on the map and accepts/corrects —
     a search result is never saved unattended (the save goes through
     the guarded admin_set_locality_coords RPC). countrycodes=jo
     keeps hits inside Jordan; limit=1 takes the top candidate. */
  function nominatimSearch(query) {
    const q = String(query || '').trim();
    if (!q) return Promise.resolve(null);
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=jo&q=' +
      encodeURIComponent(q) + '&accept-language=ar';
    return fetchJson(url).then(data => {
      const hit = Array.isArray(data) && data[0];
      if (!hit) return null;
      const lat = Number(hit.lat), lng = Number(hit.lon);
      if (!isFinite(lat) || !isFinite(lng)) return null;
      return { lat, lng, displayName: hit.display_name ? String(hit.display_name) : '' };
    });
  }

  /* Google reverse geocoding (JS Geocoder): address string or null.
     Records api.lastGeocodeStatus per the §27 scheme. */
  function googleReverseGeocode(lat, lng) {
    const g = gmaps(); if (!g || !g.Geocoder) { api.lastGeocodeStatus = 'UNAVAILABLE'; return Promise.resolve(null); }
    return new Promise(resolve => {
      try {
        new g.Geocoder().geocode({ location: { lat: Number(lat), lng: Number(lng) } }, (results, status) => {
          api.lastGeocodeStatus = status || 'UNKNOWN';
          if (status === 'OK' && results && results[0] && results[0].formatted_address) resolve(results[0].formatted_address);
          else resolve(null);
        });
      } catch (e) { api.lastGeocodeStatus = 'ERROR'; resolve(null); }
    });
  }

  /* Reverse geocoding: coordinates -> a human address string, or null.
     Google first; on any null, the free Nominatim fallback (§28). Silent on
     total failure — callers keep the text address flow. */
  function reverseGeocode(lat, lng) {
    return googleReverseGeocode(lat, lng).then(addr => {
      if (addr) { api.lastGeocodeSource = 'google'; return addr; }
      const googleStatus = api.lastGeocodeStatus;
      return nominatimReverse(lat, lng).then(naddr => {
        if (naddr) { api.lastGeocodeStatus = 'NOMINATIM_OK'; api.lastGeocodeSource = 'nominatim'; return naddr; }
        api.lastGeocodeSource = null;
        if (!googleStatus || googleStatus === 'UNAVAILABLE' || googleStatus === 'ERROR')
          api.lastGeocodeStatus = 'NOMINATIM_ERROR';
        return null;
      });
    });
  }

  /* Google road distance (km, 0.1 precision) between two {lat,lng} points
     via the Distance Matrix API (driving), or null. Records
     api.lastDistanceStatus per the §27 scheme. */
  function googleDistanceKm(from, to) {
    const g = gmaps(); if (!g || !g.DistanceMatrixService) { api.lastDistanceStatus = 'UNAVAILABLE'; return Promise.resolve(null); }
    return new Promise(resolve => {
      try {
        new g.DistanceMatrixService().getDistanceMatrix({
          origins: [{ lat: Number(from.lat), lng: Number(from.lng) }],
          destinations: [{ lat: Number(to.lat), lng: Number(to.lng) }],
          travelMode: (g.TravelMode && g.TravelMode.DRIVING) || 'DRIVING'
        }, (res, status) => {
          try {
            api.lastDistanceStatus = status || 'UNKNOWN';
            const el = res && res.rows && res.rows[0] && res.rows[0].elements && res.rows[0].elements[0];
            // Service said OK but the ELEMENT failed (e.g. ZERO_RESULTS):
            // the element status is the actionable one — record it instead.
            if (status === 'OK' && el && el.status && el.status !== 'OK') api.lastDistanceStatus = el.status;
            if (status === 'OK' && el && el.status === 'OK' && el.distance && typeof el.distance.value === 'number')
              resolve(Math.round(el.distance.value / 100) / 10);
            else resolve(null);
          } catch (e) { resolve(null); }
        });
      } catch (e) { api.lastDistanceStatus = 'ERROR'; resolve(null); }
    });
  }

  /* Road distance (km, 0.1 precision) between two {lat,lng} points: Google
     Distance Matrix first; on any null, the free OSRM fallback (§28).
     Resolves null only when BOTH fail — callers fall back to the zone's
     stored distance_km. */
  function distanceKm(from, to) {
    if (!from || !to) { api.lastDistanceStatus = 'UNAVAILABLE'; api.lastDistanceSource = null; return Promise.resolve(null); }
    return googleDistanceKm(from, to).then(km => {
      if (km != null) { api.lastDistanceSource = 'google'; return km; }
      const googleStatus = api.lastDistanceStatus;
      return osrmDistanceKm(from, to).then(okm => {
        if (okm != null) { api.lastDistanceStatus = 'OSRM_OK'; api.lastDistanceSource = 'osrm'; return okm; }
        api.lastDistanceSource = null;
        if (!googleStatus || googleStatus === 'UNAVAILABLE' || googleStatus === 'ERROR')
          api.lastDistanceStatus = 'OSRM_ERROR';
        return null;
      });
    });
  }

  /* OSRM route GEOMETRY (v28, booking-confirmation screen): the full driving
     route between two {lat,lng} points as a polyline path. Same free OSRM
     service as osrmDistanceKm (§28), with overview=full&geometries=geojson —
     coordinates come back as [lng, lat] pairs and are normalised here to
     {lat, lng} objects. Resolves { geometry: [{lat,lng}...], distanceKm }
     or null on any failure — the caller keeps the straight centre-to-centre
     line, and the confirmation screen works with no route at all. */
  function osrmRoute(from, to) {
    if (!from || !to) return Promise.resolve(null);
    const url = 'https://router.project-osrm.org/route/v1/driving/' +
      Number(from.lng) + ',' + Number(from.lat) + ';' + Number(to.lng) + ',' + Number(to.lat) +
      '?overview=full&geometries=geojson';
    return fetchJson(url).then(data => {
      const route = data && data.code === 'Ok' && data.routes && data.routes[0];
      if (!route || !route.geometry || !Array.isArray(route.geometry.coordinates)) return null;
      const geometry = route.geometry.coordinates
        .map(pair => ({ lat: Number(pair && pair[1]), lng: Number(pair && pair[0]) }))
        .filter(p => isFinite(p.lat) && isFinite(p.lng));
      if (geometry.length < 2) return null;
      return { geometry, distanceKm: (typeof route.distance === 'number' && isFinite(route.distance))
        ? Math.round(route.distance / 100) / 10 : null };
    });
  }

  /* Route map for the booking-confirmation screen (v28): a read-only map with
     origin/destination markers and a polyline. It starts as the straight
     from→to line; setPath(points) replaces it with the real road geometry
     (OSRM) and re-fits the bounds. DISPLAY ONLY — no dragging, no picking:
     locations in BARQ are chosen by the administrative cascade, never by pin.
     Returns { map, markers, setPath } or null when Maps is unavailable. */
  function createRouteMap(el, opts) {
    const g = gmaps(); if (!g || !el) return null;
    opts = opts || {};
    const from = { lat: Number(opts.from && opts.from.lat), lng: Number(opts.from && opts.from.lng) };
    const to = { lat: Number(opts.to && opts.to.lat), lng: Number(opts.to && opts.to.lng) };
    if (!isFinite(from.lat) || !isFinite(from.lng) || !isFinite(to.lat) || !isFinite(to.lng)) return null;
    const map = new g.Map(el, { center: from, zoom: 10,
      mapTypeControl: false, streetViewControl: false, fullscreenControl: false });
    const markers = [ new g.Marker({ position: from, map, title: opts.fromTitle || 'نقطة الانطلاق' }),
                      new g.Marker({ position: to, map, title: opts.toTitle || 'الوجهة' }) ];
    let line = null;
    let currentPath = [from, to];
    function setPath(points) {
      try {
        const pts = (points || []).map(p => ({ lat: Number(p && p.lat), lng: Number(p && p.lng) }))
          .filter(p => isFinite(p.lat) && isFinite(p.lng));
        if (pts.length < 2 || !g.Polyline) return false;
        if (line && line.setMap) line.setMap(null);
        line = new g.Polyline({ path: pts, map, strokeColor: '#1d4ed8', strokeOpacity: 0.9, strokeWeight: 4 });
        currentPath = pts;
        if (g.LatLngBounds && map.fitBounds) {
          const b = new g.LatLngBounds(); pts.forEach(p => b.extend(p)); map.fitBounds(b);
        }
        return true;
      } catch (e) { return false; }
    }
    /* v29: re-fit the viewport over the CURRENT path (straight line or the
       OSRM geometry, whichever is showing) — used after a resize, when the
       container's real size is finally known. */
    function refit() {
      try {
        if (g.LatLngBounds && map.fitBounds && currentPath.length >= 2) {
          const b = new g.LatLngBounds(); currentPath.forEach(p => b.extend(p)); map.fitBounds(b);
          return true;
        }
        if (map.setCenter && currentPath.length) { map.setCenter(currentPath[0]); return true; }
        return false;
      } catch (e) { return false; }
    }
    setPath([from, to]); // straight line until the OSRM geometry lands
    return { map, markers, setPath, refit };
  }

  /* v29: the blank-confirm-map fix's maps half — a map created while its
     container was hidden/zero-size paints no tiles until Google is told the
     size changed. Fire the official 'resize' event (feature-detected: test
     fakes may not implement google.maps.event) and re-fit the route. */
  function refreshRouteMap(ctl) {
    const g = gmaps(); if (!g || !ctl || !ctl.map) return false;
    try {
      if (g.event && g.event.trigger) g.event.trigger(ctl.map, 'resize');
      if (ctl.refit) ctl.refit();
      return true;
    } catch (e) { return false; }
  }

  /* Geolocation watch for the driver's lightweight live location: invokes
     cb(lat, lng) at most once every ~15 seconds. Returns a stop() function,
     or null when geolocation is unavailable. Uses the browser Geolocation API
     directly (no Google key needed for the watch itself). */
  function watchLocation(cb) {
    if (typeof navigator === 'undefined' || !navigator.geolocation || !navigator.geolocation.watchPosition) return null;
    let last = 0;
    const id = navigator.geolocation.watchPosition(pos => {
      const now = Date.now();
      if (now - last < 15000) return; // throttle: ~15s between state updates
      last = now;
      if (pos && pos.coords) cb(pos.coords.latitude, pos.coords.longitude);
    }, () => {}, { enableHighAccuracy: true, maximumAge: 10000 });
    return function stop() { try { navigator.geolocation.clearWatch(id); } catch (e) {} };
  }

  const api = { hasKey, enabled: hasKey, load, createPinPicker, createViewerMap, createRouteMap, refreshRouteMap, osrmRoute, reverseGeocode, nominatimSearch, distanceKm, watchLocation,
    /* §27: last statuses returned by the Google services (null = no call yet).
       Read by js/app.js to surface a failed map measurement to the passenger.
       §28: lastDistanceSource / lastGeocodeSource name the provider that
       produced the last result ('google' | 'osrm' / 'nominatim' | null). */
    lastDistanceStatus: null, lastGeocodeStatus: null,
    lastDistanceSource: null, lastGeocodeSource: null };
  root.BARQ_MAPS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
