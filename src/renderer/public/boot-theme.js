try {
  if (localStorage.getItem('yan.reduceMotion') === 'true') document.documentElement.dataset.reduceMotion = 'true'
  var t = localStorage.getItem('yan.theme')
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t
  if (localStorage.getItem('yan.dark') === 'oled') document.documentElement.dataset.dark = 'oled'
} catch (e) {
}
try {
  var m = window.yan && window.yan.windowMaterial
  if (m) document.documentElement.dataset.material = m
} catch (e) {
}
try {
  requestAnimationFrame(function () { performance.mark('yan:first-frame') })
} catch (e) {
}
