# Text reader for script logos

`tesseract.min.js` and `worker.min.js` are tesseract.js 7.0.0 (Apache-2.0,
github.com/naptha/tesseract.js), copied unchanged from the npm package's
`dist/`. The Grimoire loads them the first time a script's own logo has to be
read (assets/grimoire.js, "Does the logo say the name"). The engine
(tesseract.js-core 7.0.0, ~3 MB) and the English data (~3 MB) are fetched from
cdn.jsdelivr.net on that first use; the picture itself never leaves the
browser.
