(function () {
  'use strict';
  if (window.__gdModMenuLoaded) return;
  window.__gdModMenuLoaded = true;

  var style = document.createElement('style');
  style.id = 'gd-mod-menu-style';
  style.textContent = [
    '#gd-mod-menu{position:fixed;inset:0;z-index:9999;display:none;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;background:rgba(4,8,20,.82);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);color:#fff;font-family:Inter,system-ui,sans-serif}',
    '#gd-mod-menu,#gd-mod-menu *{font-family:Arial,Helvetica,sans-serif!important;font-synthesis:none}',
    '#gd-mod-menu.gd-visible{display:flex;animation:gdMenuIn .24s ease-out}',
    '@keyframes gdMenuIn{from{opacity:0}to{opacity:1}}',
    '#gd-mod-menu .gd-panel{width:min(760px,100%);max-height:min(680px,90vh);overflow:auto;padding:clamp(24px,5vw,48px);box-sizing:border-box;border:1px solid rgba(145,190,255,.28);border-radius:22px;background:linear-gradient(145deg,rgba(22,34,65,.98),rgba(9,14,31,.98));box-shadow:0 24px 90px rgba(0,0,0,.55),inset 0 1px rgba(255,255,255,.08);text-align:center}',
    '#gd-mod-menu .gd-eyebrow{color:#83c8ff;font-size:11px;font-weight:800;letter-spacing:.22em;text-transform:uppercase}',
    '#gd-mod-menu h1{margin:10px 0 8px;font-size:clamp(30px,6vw,52px);line-height:1.05}',
    '#gd-mod-menu .gd-subtitle{margin:0 auto 28px;max-width:510px;color:#b8c5df;line-height:1.55}',
    '#gd-mod-menu .gd-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}',
    '#gd-mod-menu button{min-height:78px;border:1px solid rgba(255,255,255,.16);border-radius:14px;padding:16px;color:white;cursor:pointer;font:inherit;font-weight:800;background:linear-gradient(135deg,#347fe8,#2255bb);box-shadow:0 8px 22px rgba(0,0,0,.2);transition:transform .15s,filter .15s}',
    '#gd-mod-menu button:hover{transform:translateY(-2px);filter:brightness(1.12)}',
    '#gd-mod-menu button:focus-visible{outline:3px solid #9bd8ff;outline-offset:3px}',
    '#gd-mod-menu button.gd-secondary{background:linear-gradient(135deg,#34415e,#202b43)}',
    '#gd-mod-menu button small{display:block;margin-top:5px;color:#d6e4ff;font-weight:500}',
    '#gd-mod-menu .gd-footer{margin-top:24px;color:#7788a9;font-size:11px;letter-spacing:.08em}',
    '#gd-mod-menu .gd-back{min-height:48px;margin-top:22px;padding:10px 22px}',
    '#gd-mod-menu .gd-feature{margin:22px auto 0;padding:20px;max-width:520px;text-align:left;border:1px solid rgba(145,190,255,.18);border-radius:14px;background:rgba(255,255,255,.045)}',
    '#gd-mod-menu .gd-feature strong{display:block;margin-bottom:7px;color:#a9d8ff}',
    '#gd-mod-menu .gd-feature p{margin:0;color:#b8c5df;line-height:1.55;font-size:14px}',
    '@media(max-width:560px){#gd-mod-menu{padding:12px}#gd-mod-menu .gd-actions{grid-template-columns:1fr}#gd-mod-menu button{min-height:68px}}'
  ].join('');
  document.head.appendChild(style);

  /* Touch devices need a way to open the game's Tab menu without a physical keyboard. */
  var tabStyle = document.createElement('style');
  tabStyle.id = 'gd-tab-button-style';
  tabStyle.textContent = [
    '#gdTabBtn{position:fixed;right:calc(10px + var(--gd-r,0px));top:calc(58px + var(--gd-t,0px));z-index:30;width:42px;height:42px;border-radius:50%;border:1px solid #555;background:rgba(10,10,10,.65);color:#eee;font:12px/1 monospace;display:none;padding:0;touch-action:manipulation}',
    '@media(pointer:coarse){#gdTabBtn{display:block}}'
  ].join('');
  document.head.appendChild(tabStyle);

  var tabButton = document.createElement('button');
  tabButton.id = 'gdTabBtn';
  tabButton.type = 'button';
  tabButton.textContent = 'Tab';
  tabButton.setAttribute('aria-label', 'Press Tab');
  tabButton.title = 'Open the Tab menu';
  document.body.appendChild(tabButton);

  function sendTab() {
    var options = { key: 'Tab', code: 'Tab', keyCode: 9, which: 9, bubbles: true, cancelable: true };
    window.dispatchEvent(new KeyboardEvent('keydown', options));
    window.dispatchEvent(new KeyboardEvent('keyup', options));
  }
  tabButton.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    sendTab();
    tabButton.blur();
  });

  var root = document.createElement('div');
  root.id = 'gd-mod-menu';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Geometry Dash mod menu');
  root.innerHTML = [
    '<section class="gd-panel">',
    '<div class="gd-eyebrow">Geometry Dash Webport · Mod Edition</div>',
    '<div class="gd-screen gd-home">',
    '<h1>Choose your game</h1>',
    '<p class="gd-subtitle">The original Geometry Dash experience stays exactly where it is. Pick a mode to continue.</p>',
    '<div class="gd-actions">',
    '<button type="button" class="gd-original">Original Levels<small>Play the original game</small></button>',
    '<button type="button" class="gd-secondary gd-mods">Mod Levels<small>Explore the mod hub</small></button>',
    '</div></div>',
    '<div class="gd-screen gd-levels" hidden>',
    '<h1>Mod Levels</h1>',
    '<p class="gd-subtitle">A separate home for custom experiences.</p>',
    '<div class="gd-feature"><strong>Custom level hub</strong><p>This is the foundation for the mod-level browser. The next step is connecting level selection to the Webport engine so custom levels launch with the original jump physics and gameplay.</p></div>',
    '<button type="button" class="gd-secondary gd-back">← Back</button>',
    '</div><div class="gd-footer">ORIGINAL ENGINE · ORIGINAL PHYSICS · NEW EXPERIENCES</div></section>'
  ].join('');
  document.body.appendChild(root);

  var home = root.querySelector('.gd-home');
  var levels = root.querySelector('.gd-levels');
  function showHome() { levels.hidden = true; home.hidden = false; }
  function open() { root.classList.add('gd-visible'); root.querySelector('.gd-original').focus(); }
  function close() { root.classList.remove('gd-visible'); }

  root.querySelector('.gd-original').addEventListener('click', close);
  root.querySelector('.gd-mods').addEventListener('click', function () {
    home.hidden = true; levels.hidden = false; root.querySelector('.gd-back').focus();
  });
  root.querySelector('.gd-back').addEventListener('click', showHome);
  root.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !levels.hidden) {
      showHome(); root.querySelector('.gd-mods').focus();
    }
  });

  function waitForGame() {
    var loader = document.getElementById('gdLoad');
    if (window.__gdRuntimeReady && loader && (loader.classList.contains('off') || getComputedStyle(loader).opacity === '0')) {
      window.setTimeout(open, 450);
      return;
    }
    window.setTimeout(waitForGame, 250);
  }
  waitForGame();
})();