// The sign-in and sign-up forms send the browser's time zone, so that dates in emails are the person's own.
(function () {
  'use strict'
  var fields = document.querySelectorAll('input[type="hidden"][name="tz"]')
  if (!fields.length) return
  var zone = ''
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch (e) { return }
  for (var i = 0; i < fields.length; i++) fields[i].value = zone
})()
