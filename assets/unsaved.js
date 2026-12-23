/* unsaved.js: "leave without saving?" on the editors.

   One per page:
     var guard = Unsaved.watch(function () { return what a save would send; });
     guard.saved();              // the form as it stands is the stored page
     var m = guard.mark();       // at the start of a save
     guard.saved(m);             // when that save has succeeded
     guard.touch();              // a change made where no event reaches us

   It warns only when BOTH hold: the person has done something on the page
   since the last baseline (a real key, click or pick, never a script filling
   the form in), and what a save would send differs from that baseline. So
   typing a word and taking it out again warns about nothing, and neither
   does a list that loads late. What was typed while a save was in flight is
   still unsaved when it lands, which is what mark() is for.

   Nothing is compared until the page is being left, and the listener is only
   attached once something was touched (it costs the back/forward cache). */
(function (global) {
  'use strict';

  function watch(read) {
    var touches = 0, cleanAt = 0, base = null, attached = false;

    // Pictures travel as data URLs: a length and a tail tell two apart
    // without keeping megabytes of baseline.
    function state() {
      try {
        return JSON.stringify(read(), function (k, v) {
          return typeof v === 'string' && v.slice(0, 5) === 'data:'
            ? 'data:' + v.length + ':' + v.slice(-64) : v;
        });
      } catch (e) { return null; }
    }
    function dirty() {
      if (touches <= cleanAt || base === null) return false;
      var now = state();
      return now !== null && now !== base;
    }
    function onLeave(e) {
      if (!dirty()) return;
      e.preventDefault();
      e.returnValue = '';
    }
    function touch() {
      touches++;
      if (attached) return;
      attached = true;
      global.addEventListener('beforeunload', onLeave);
    }
    ['input', 'change', 'click', 'keydown', 'drop', 'pointerup'].forEach(function (t) {
      global.document.addEventListener(t, function (e) { if (e.isTrusted) touch(); }, true);
    });

    return {
      touch: touch,
      dirty: dirty,
      mark: function () { return { at: touches, state: state() }; },
      saved: function (m) {
        // Nothing touched since the save began: the form as it is now is the
        // baseline, whatever the answer tidied up in it.
        var late = !!m && touches !== m.at;
        base = late ? m.state : state();
        cleanAt = late ? m.at : touches;
      }
    };
  }

  global.Unsaved = { watch: watch };
})(typeof window !== 'undefined' ? window : this);
