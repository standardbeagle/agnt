// Records the notifications the page shows, for the Outbox tab (content role).
//
// The proxy sets window.__devtool_outbox_notifications in the page's head when
// the project's outbox records notifications; without it nothing is wrapped.
// A notification is still shown exactly as the app asked: this only posts a
// copy to the proxy, which accepts it from the local browser alone.
// Notifications a service worker shows are recorded in the worker itself
// (workerNotifySnippet in internal/proxy/outbox.go).
(function() {
  'use strict';

  if (window.__devtool_outbox_notifications !== true || window.__devtool_outbox_recording) return;
  window.__devtool_outbox_recording = true;

  var PATH = '/__devtool_outbox/notify';

  function record(title, options) {
    try {
      var o = options || {};
      var body = JSON.stringify({
        title: String(title),
        body: o.body === undefined ? '' : String(o.body),
        icon: o.icon ? String(o.icon) : '',
        url: window.location.href,
        permission: typeof NativeNotification === 'function' ? String(NativeNotification.permission) : ''
      });
      if (!navigator.sendBeacon || !navigator.sendBeacon(PATH, new Blob([body], { type: 'application/json' }))) {
        console.warn('[DevTool] outbox: a notification could not be recorded');
      }
    } catch (e) {
      console.warn('[DevTool] outbox: a notification could not be recorded', e);
    }
  }

  var NativeNotification = window.Notification;
  if (typeof NativeNotification === 'function' && typeof Proxy === 'function') {
    window.Notification = new Proxy(NativeNotification, {
      construct: function(target, args, newTarget) {
        // Build first: a call the browser rejects showed nothing.
        var n = Reflect.construct(target, args, newTarget === window.Notification ? target : newTarget);
        record(args[0], args[1]);
        return n;
      }
    });
  }

  var reg = window.ServiceWorkerRegistration && window.ServiceWorkerRegistration.prototype;
  if (reg && typeof reg.showNotification === 'function') {
    var show = reg.showNotification;
    reg.showNotification = function(title, options) {
      var shown = show.apply(this, arguments);
      record(title, options);
      return shown;
    };
  }
})();
