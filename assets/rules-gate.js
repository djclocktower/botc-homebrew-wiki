/* First-time rules agreement gate for the Create / Edit pages.

   Shows a modal with the wiki's rules the first time someone opens an editor,
   with a checkbox they must tick before continuing. The rules come from
   /api/rules (they are written on the dashboard). What is stored, per browser,
   is the version agreed to, so a save there with "Ask everyone to agree again"
   brings this back for everybody. If the rules cannot be read nobody is held
   up by it. */
(function () {
  'use strict';

  var ACK_KEY = 'botc_rules_ack';

  function ackedVersion() {
    try { return localStorage.getItem(ACK_KEY) || ''; } catch (e) { return ''; }
  }
  function setAcked(version) {
    try { localStorage.setItem(ACK_KEY, version); } catch (e) {}
  }

  // ROOT mirrors site.js: '' on root pages, '../' on server-rendered pages.
  var ROOT = window.BotcData.root();

  function build(rules) {
    var overlay = document.createElement('div');
    overlay.className = 'rules-modal open';
    overlay.id = 'rules-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'rules-modal-title');
    overlay.innerHTML =
      '<div class="rules-modal-card">' +
        '<h2 class="rules-modal-title" id="rules-modal-title">Before you start</h2>' +
        '<p class="rules-modal-intro">Please read the wiki rules. You only need to ' +
          'do this once. They are always on the ' +
          '<a href="' + ROOT + 'rules">rules page</a>.</p>' +
        rules.html +
        '<label class="rules-agree"><input type="checkbox" id="rules-agree-box">' +
          '<span>I have read and agree to follow these rules.</span></label>' +
        '<div class="rules-modal-actions">' +
          '<a class="rules-btn-cancel" href="' + (ROOT || '/') + '">Cancel</a>' +
          '<button type="button" class="rules-btn-go" id="rules-continue" disabled>Continue</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);

    var box = overlay.querySelector('#rules-agree-box');
    var go = overlay.querySelector('#rules-continue');
    box.addEventListener('change', function () { go.disabled = !box.checked; });
    go.addEventListener('click', function () {
      if (!box.checked) return;
      setAcked(rules.version);
      overlay.remove();
      document.body.classList.remove('rules-modal-lock');
    });

    document.body.classList.add('rules-modal-lock');
    box.focus();
  }

  fetch('/api/rules').then(function (r) { return r.ok ? r.json() : null; }).then(function (rules) {
    if (rules && rules.version && ackedVersion() !== rules.version) build(rules);
  }).catch(function () {});
})();
