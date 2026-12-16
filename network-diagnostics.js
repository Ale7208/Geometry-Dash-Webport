(function () {
  'use strict';

  if (window.__gdNetworkDiagnosticsInstalled) return;
  window.__gdNetworkDiagnosticsInstalled = true;

  var stats = {
    fetchStarted: 0,
    fetchSucceeded: 0,
    fetchFailed: 0,
    xhrStarted: 0,
    xhrSucceeded: 0,
    xhrFailed: 0,
    fallbacks: 0,
    lastActivity: null,
    lastSuccess: null,
    lastError: null,
    events: []
  };
  window.__gdNetworkDiagnostics = stats;

  function stamp() {
    return new Date().toLocaleTimeString();
  }

  function log(kind, message) {
    var item = { time: stamp(), kind: kind, message: String(message || '') };
    stats.events.unshift(item);
    if (stats.events.length > 12) stats.events.length = 12;
    stats.lastActivity = item.time;
    if (kind === 'error') stats.lastError = item;
    if (kind === 'ok') stats.lastSuccess = item;
    render();
  }

  function describeError(error) {
    if (!error) return 'Error desconocido';
    return error.message || String(error);
  }

  function statusText() {
    if (!window.LibcurlTransport) return 'Librería libcurl no cargada';
    if (window.__gdWispReady) return 'Cliente libcurl inicializado';
    return 'Cliente libcurl sin inicializar';
  }

  function addRow(parent, label, value) {
    var row = document.createElement('div');
    row.className = 'gd-netdiag-row';
    var name = document.createElement('span');
    name.className = 'gd-netdiag-label';
    name.textContent = label;
    var data = document.createElement('span');
    data.className = 'gd-netdiag-value';
    data.textContent = value;
    row.appendChild(name);
    row.appendChild(data);
    parent.appendChild(row);
  }

  var style = document.createElement('style');
  style.id = 'gd-network-diagnostics-style';
  style.textContent = [
    '#gd-netdiag-toggle{position:fixed;left:calc(12px + env(safe-area-inset-left));bottom:calc(12px + env(safe-area-inset-bottom));z-index:2147483000;border:1px solid #697586;border-radius:9px;background:#17202b;color:#fff;padding:8px 11px;font:600 12px/1.2 system-ui,sans-serif;letter-spacing:.04em;box-shadow:0 2px 12px #0008;touch-action:manipulation}',
    '#gd-netdiag-panel{position:fixed;left:calc(12px + env(safe-area-inset-left));bottom:calc(54px + env(safe-area-inset-bottom));z-index:2147483000;width:min(360px,calc(100vw - 24px));max-height:min(62vh,520px);overflow:auto;box-sizing:border-box;padding:12px;border:1px solid #526174;border-radius:12px;background:#111923;color:#e8edf4;box-shadow:0 8px 32px #000b;font:12px/1.45 system-ui,sans-serif;display:none}',
    '#gd-netdiag-panel.open{display:block}',
    '#gd-netdiag-panel *{box-sizing:border-box}',
    '.gd-netdiag-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;font-size:14px;font-weight:700}',
    '.gd-netdiag-close{border:0;background:#293647;color:#fff;border-radius:6px;padding:4px 8px;font:inherit}',
    '.gd-netdiag-row{display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px solid #293442}',
    '.gd-netdiag-label{color:#9eacbd}.gd-netdiag-value{text-align:right;overflow-wrap:anywhere}',
    '.gd-netdiag-section{margin:10px 0 4px;color:#b9c9dc;font-weight:700}',
    '.gd-netdiag-events{margin:0;padding:0;list-style:none}',
    '.gd-netdiag-events li{padding:5px 0;border-top:1px solid #293442;overflow-wrap:anywhere}',
    '.gd-netdiag-time{color:#91a0b2;margin-right:6px}',
    '.gd-netdiag-note{margin-top:8px;color:#9eacbd;font-size:11px}'
  ].join('');
  (document.head || document.documentElement).appendChild(style);

  var toggle = document.createElement('button');
  toggle.id = 'gd-netdiag-toggle';
  toggle.type = 'button';
  toggle.textContent = 'NET';
  toggle.setAttribute('aria-label', 'Abrir diagnóstico de red');
  toggle.setAttribute('aria-expanded', 'false');

  var panel = document.createElement('section');
  panel.id = 'gd-netdiag-panel';
  panel.setAttribute('aria-label', 'Diagnóstico de red');
  panel.setAttribute('aria-live', 'polite');

  function render() {
    if (!panel) return;
    panel.textContent = '';

    var head = document.createElement('div');
    head.className = 'gd-netdiag-head';
    var title = document.createElement('span');
    title.textContent = 'Diagnóstico de red';
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'gd-netdiag-close';
    close.textContent = 'Cerrar';
    close.addEventListener('click', closePanel);
    head.appendChild(title);
    head.appendChild(close);
    panel.appendChild(head);

    addRow(panel, 'Transporte', window.__gdOnlineTransport || 'No detectado');
    addRow(panel, 'Libcurl', statusText());
    addRow(panel, 'WISP', window.__gdWispURL || window.__gdWispWispURL || 'URL no disponible');
    addRow(panel, 'Solicitudes Fetch', stats.fetchStarted + ' iniciadas · ' + Math.max(0, stats.fetchStarted - stats.fetchSucceeded - stats.fetchFailed) + ' pendientes · ' + stats.fetchSucceeded + ' OK · ' + stats.fetchFailed + ' error');
    addRow(panel, 'Solicitudes XHR', stats.xhrStarted + ' iniciadas · ' + Math.max(0, stats.xhrStarted - stats.xhrSucceeded - stats.xhrFailed) + ' pendientes · ' + stats.xhrSucceeded + ' OK · ' + stats.xhrFailed + ' error');
    addRow(panel, 'Fallbacks WISP', String(stats.fallbacks));
    addRow(panel, 'Última actividad', stats.lastActivity || 'Sin actividad registrada');
    addRow(panel, 'Último éxito', stats.lastSuccess ? stats.lastSuccess.time : 'Ninguno');
    addRow(panel, 'Último error', stats.lastError ? stats.lastError.time + ' — ' + stats.lastError.message : 'Ninguno');

    var section = document.createElement('div');
    section.className = 'gd-netdiag-section';
    section.textContent = 'Actividad reciente';
    panel.appendChild(section);

    var list = document.createElement('ul');
    list.className = 'gd-netdiag-events';
    stats.events.forEach(function (item) {
      var li = document.createElement('li');
      var time = document.createElement('span');
      time.className = 'gd-netdiag-time';
      time.textContent = item.time;
      li.appendChild(time);
      li.appendChild(document.createTextNode('[' + item.kind.toUpperCase() + '] ' + item.message));
      list.appendChild(li);
    });
    if (!stats.events.length) {
      var empty = document.createElement('li');
      empty.textContent = 'Todavía no se han registrado solicitudes WISP.';
      list.appendChild(empty);
    }
    panel.appendChild(list);

    var note = document.createElement('div');
    note.className = 'gd-netdiag-note';
    note.textContent = 'El estado “inicializado” no garantiza que el WebSocket siga conectado. Se confirma con las solicitudes reales.';
    panel.appendChild(note);
  }

  function openPanel() {
    panel.classList.add('open');
    toggle.setAttribute('aria-expanded', 'true');
    render();
  }

  function closePanel() {
    panel.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
  }

  toggle.addEventListener('click', function () {
    if (panel.classList.contains('open')) closePanel();
    else openPanel();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closePanel();
  });

  (document.body || document.documentElement).appendChild(toggle);
  (document.body || document.documentElement).appendChild(panel);

  function wrapFetch() {
    var original = window.__gdWispFetch;
    if (typeof original !== 'function' || original.__gdNetworkDiagnosticsWrapped) return false;

    var wrapped = function () {
      stats.fetchStarted++;
      stats.lastActivity = stamp();
      var result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        stats.fetchFailed++;
        stats.fallbacks++;
        log('error', 'WISP Fetch: ' + describeError(error) + ' (se intentará el proxy de respaldo)');
        throw error;
      }
      return Promise.resolve(result).then(function (response) {
        if (response && response.status >= 400) {
          stats.fetchFailed++;
          log('error', 'WISP Fetch respondió HTTP ' + response.status);
        } else {
          stats.fetchSucceeded++;
          log('ok', 'WISP Fetch completado' + (response ? ' · HTTP ' + response.status : ''));
        }
        return response;
      }, function (error) {
        stats.fetchFailed++;
        stats.fallbacks++;
        log('error', 'WISP Fetch: ' + describeError(error) + ' (se intentará el proxy de respaldo)');
        throw error;
      });
    };
    wrapped.__gdNetworkDiagnosticsWrapped = true;
    window.__gdWispFetch = wrapped;
    return true;
  }

  function wrapXhr() {
    var originalSend = XMLHttpRequest.prototype.send;
    if (originalSend.__gdNetworkDiagnosticsWrapped) return;
    var wrappedSend = function () {
      var xhr = this;
      if (xhr.__gdWispXhrState && !xhr.__gdNetworkDiagnosticsObserved) {
        xhr.__gdNetworkDiagnosticsObserved = true;
        stats.xhrStarted++;
        stats.lastActivity = stamp();
        var settled = false;
        function finish(ok, message) {
          if (settled) return;
          settled = true;
          if (ok) {
            stats.xhrSucceeded++;
            log('ok', message);
          } else {
            stats.xhrFailed++;
            log('error', message);
          }
        }
        xhr.addEventListener('load', function () {
          var status = Number(xhr.status) || 0;
          finish(status > 0 && status < 400, 'WISP XHR · HTTP ' + status);
        });
        xhr.addEventListener('error', function () { finish(false, 'WISP XHR: error de red'); });
        xhr.addEventListener('timeout', function () { finish(false, 'WISP XHR: timeout'); });
        xhr.addEventListener('abort', function () { finish(false, 'WISP XHR: solicitud cancelada'); });
      }
      return originalSend.apply(this, arguments);
    };
    wrappedSend.__gdNetworkDiagnosticsWrapped = true;
    XMLHttpRequest.prototype.send = wrappedSend;
  }

  wrapFetch();
  wrapXhr();

  var refresh = window.setInterval(function () {
    if (!panel.classList.contains('open')) return;
    if (typeof window.__gdWispFetch === 'function' && !window.__gdWispFetch.__gdNetworkDiagnosticsWrapped) wrapFetch();
    render();
  }, 1000);

  window.addEventListener('pagehide', function () {
    window.clearInterval(refresh);
  });

  log('info', 'Panel de diagnóstico iniciado');
})();