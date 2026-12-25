/* Private controls are fetched separately from the shared published HTML. */
(function () {
  if (!window.botcMePromise || !window.PAGE_TYPE || !window.PAGE_SLUG) return;
  window.botcMePromise.then(function (me) {
    if (!me || !me.loggedIn) return;
    // Before any of it is drawn: Back must not keep it (data.js).
    if (me.isAdmin) window.BotcData.ownControls();
    if (me.isAdmin && window.PAGE_TYPE === 'character') draftButton();
    return fetch('/api/page-viewer?type=' + encodeURIComponent(window.PAGE_TYPE) +
      '&slug=' + encodeURIComponent(window.PAGE_SLUG), { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('Viewer controls unavailable'); return r.json(); })
      .then(function (data) {
        if (data.notice || data.editHref || data.pages) window.BotcData.ownControls();
        if (data.notice && !document.querySelector('.page-notice-partial')) {
          var holder = document.createElement('div'); holder.innerHTML = data.notice;
          var note = holder.firstElementChild;
          var slug = note.getAttribute('data-partial-slug'), sig = note.getAttribute('data-partial-sig');
          var dismissed = {};
          try { dismissed = JSON.parse(localStorage.getItem('botc_partial_dismissed')) || {}; } catch (e) {}
          if (dismissed[slug] !== sig) {
            document.body.insertBefore(note, document.body.firstChild);
            note.querySelector('.page-notice-close').addEventListener('click', function () {
              dismissed[slug] = sig;
              var keys = Object.keys(dismissed); keys.slice(0, Math.max(0, keys.length - 200)).forEach(function(k){ delete dismissed[k]; });
              try { localStorage.setItem('botc_partial_dismissed', JSON.stringify(dismissed)); } catch (e) {}
              note.remove();
            });
          }
        }
        var controls = document.getElementById('page-owner-controls');
        if (controls && data.editHref) {
          controls.className = 'page-owner-bar';
          var edit = document.createElement('a'); edit.className = 'cta-secondary page-owner-edit';
          edit.href = data.editHref; edit.innerHTML = '<span class="ico ico-edit" aria-hidden="true"></span>';
          edit.appendChild(document.createTextNode(' Edit this ' + window.PAGE_TYPE));
          controls.replaceChildren(edit);
        }
        var pages = document.getElementById('page-wiki-links');
        if (pages && data.pages !== null && data.pages !== undefined) {
          pages.innerHTML = data.pages;
        }
      });
  }).catch(function () { /* the content remains readable; editing is still reachable from the topbar */ });

  /* Admins: send this character to drafts with a reason, the same call as the
     dashboard's "Send a page to drafts" card. The form is last in the info
     card's stack (charpage.js adds its own buttons once toolSession()
     answers); a link beside Edit in the top bar, and one in the hamburger
     menu, open it. */
  function draftButton() {
    var card = document.querySelector('.char-infocard');
    if (!card) return;
    var ready = window.BotcData && window.BotcData.toolSession ? window.BotcData.toolSession() : Promise.resolve();
    ready.catch(function () {}).then(function () {
      var box = document.createElement('div');
      box.className = 'admin-draft'; box.id = 'admin-draft';
      box.innerHTML = '<button type="button" class="add-to-script-btn" aria-expanded="false" aria-controls="admin-draft-form">Send to Drafts</button>' +
        '<form id="admin-draft-form" hidden>' +
          '<label for="admin-draft-reason">Reason, sent to the creator</label>' +
          '<textarea id="admin-draft-reason" rows="4" maxlength="1000"></textarea>' +
          '<div class="admin-draft-row"><button type="submit" class="add-to-script-btn on">Send</button>' +
          '<button type="button" class="add-to-script-btn" data-cancel>Cancel</button></div>' +
        '</form><p class="admin-draft-msg" role="status"></p>';
      var open = box.firstElementChild, form = box.querySelector('form');
      var reason = box.querySelector('textarea'), msg = box.querySelector('.admin-draft-msg');
      var send = form.querySelector('[type="submit"]');
      function show(on) {
        form.hidden = !on; open.hidden = on;
        open.setAttribute('aria-expanded', on ? 'true' : 'false');
        msg.textContent = '';
        (on ? reason : open).focus({ preventScroll: true });
        if (on) box.scrollIntoView({ block: 'center' });
      }
      var links = [];
      function link(bar, after, label, cls) {
        if (!bar) return;
        var a = document.createElement('a');
        a.href = '#admin-draft'; a.className = 'edit-link' + cls; a.textContent = label;
        a.addEventListener('click', function (e) {
          e.preventDefault();
          var burger = document.getElementById('hamburger');
          if (burger && burger.classList.contains('open')) burger.click();
          show(true);
        });
        bar.insertBefore(a, after && after.parentNode === bar ? after.nextSibling : null);
        links.push(a);
      }
      open.addEventListener('click', function () { show(true); });
      form.querySelector('[data-cancel]').addEventListener('click', function () { show(false); });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = reason.value.trim();
        if (text.length < 5) { msg.textContent = 'Write a reason first.'; reason.focus(); return; }
        send.disabled = true; msg.textContent = '';
        fetch('/api/admin/draft-page', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'character', slug: window.PAGE_SLUG, reason: text })
        }).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            if (!r.ok || !d.ok) throw new Error(d.error || 'That did not work. Try again.');
            form.remove(); open.remove(); links.forEach(function (a) { a.remove(); });
            // Half the wiki has no owner account, so say whether anyone was told.
            msg.textContent = d.notified ? 'Now a draft. The creator has been told why.'
              : 'Now a draft. Nobody was messaged.';
          });
        }).catch(function (err) { msg.textContent = err.message; send.disabled = false; });
      });
      card.appendChild(box);
      link(document.querySelector('.crumb'), document.getElementById('edit-btn'), 'To Drafts', '');
      link(document.getElementById('nav-dropdown'), document.getElementById('edit-btn-mobile'), 'Send to Drafts', ' edit-link-clone');
    });
  }
})();
