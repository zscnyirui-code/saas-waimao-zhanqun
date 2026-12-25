// G1-01: the first typing in an inquiry form tells the site once, so started-but-unsent forms can be counted.
// Only the page path is sent; no cookie and no field content.
export const FORM_START_BEACON_LINES: readonly string[] = [
  '  var formStarted = false;',
  '  if (typeof document.addEventListener === "function") document.addEventListener("input", function (event) {',
  '    var form = event.target && event.target.form;',
  '    if (formStarted || !form || !form.hasAttribute("data-inquiry-form") || typeof navigator === "undefined" || !navigator.sendBeacon) return;',
  '    formStarted = navigator.sendBeacon("/_api/form-start", location.pathname);',
  '  }, true);',
]
