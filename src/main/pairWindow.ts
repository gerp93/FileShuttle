/**
 * The tray's "Pair with a hub..." window: a tiny form (hub address, pairing code, machine name) shown in its own sandboxed
 * window with a preload that offers exactly one call. Pure parts only (the page's HTML), so they are tested without Electron.
 */

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function pairWindowHtml(defaults: { hubUrl: string; name: string; replacing: string | null }): string {
  const note = defaults.replacing
    ? `<p class="note">This computer is paired with ${escapeHtml(defaults.replacing)}. Pairing with another hub replaces that pairing only if the new one works; if it fails, nothing changes.</p>`
    : '<p class="note">Make a pairing code on the hub: Settings, Machines, Pair a Machine.</p>';
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>Pair with a hub</title>' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">` +
    '<style>body{font:14px system-ui,Segoe UI,sans-serif;margin:18px;color:#111}label{display:block;margin:10px 0 3px}input{width:100%;box-sizing:border-box;padding:6px;font:inherit}' +
    '.row{display:flex;gap:8px;margin-top:16px}button{font:inherit;padding:6px 16px}.note{color:#444}#msg{margin-top:10px;color:#b00020;min-height:1.4em}</style></head><body>' +
    '<h3 style="margin:0 0 6px">Pair this computer with a hub</h3>' +
    note +
    `<label for="hub">Hub address</label><input id="hub" value="${escapeHtml(defaults.hubUrl)}" placeholder="https://hub.example.ts.net:8765" autofocus>` +
    '<label for="code">Pairing code</label><input id="code" placeholder="XXXX-XXXX" autocomplete="off">' +
    `<label for="name">Machine name</label><input id="name" value="${escapeHtml(defaults.name)}">` +
    '<div class="row"><button id="go">Pair</button><button id="cancel">Cancel</button></div><div id="msg"></div>' +
    '<script>' +
    "var $=function(i){return document.getElementById(i)};" +
    "$('cancel').onclick=function(){window.fsPair.cancel()};" +
    "$('go').onclick=function(){var b=$('go');b.disabled=true;$('msg').textContent='Pairing...';" +
    "window.fsPair.connect({hubUrl:$('hub').value,code:$('code').value,name:$('name').value}).then(function(r){" +
    "if(r&&r.ok){$('msg').style.color='#0a6b2b';$('msg').textContent='Paired.';}else{b.disabled=false;$('msg').style.color='#b00020';$('msg').textContent=(r&&r.error)||'It did not work.';}})" +
    ".catch(function(e){b.disabled=false;$('msg').textContent=String(e);});};" +
    '</script></body></html>'
  );
}
