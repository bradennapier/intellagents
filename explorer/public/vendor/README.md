# Vendored files

The explorer loads no file from the network at runtime. Each third-party file is copied here and checked.

| File | Package | Version | SHA-256 |
| --- | --- | --- | --- |
| `chart.umd.min.js` | [Chart.js](https://www.chartjs.org) (MIT license) | 4.6.1 | `87364cc2b2a76a6684929e7d6b80b18a897794db38400caff1fcf1791c6925d2` |
| `marked.esm.js` | [marked](https://marked.js.org) (MIT license) | 18.1.2 | `e7b0919876c54c2d9ca6b927db18420a081f6fee8cf1ecfd7cb6ea97a3b55309` |
| `purify.es.mjs` | [DOMPurify](https://github.com/cure53/DOMPurify) (Apache-2.0 or MPL-2.0) | 3.4.17 | `60c5d5ccbb466de3de3ba863461a92bf134f8c156cef7992da43e0f659bc5cbd` |

Source: `https://cdn.jsdelivr.net/npm/chart.js@4.6.1/dist/chart.umd.min.js`, downloaded 2026-11-16. The file is byte-equal to `package/dist/chart.umd.min.js` in the npm tarball `chart.js-4.6.1.tgz`. That tarball matches the registry integrity value `sha512-hJyniucsFmq//EvXYvJ6c6mahPoI3kaxdjVH8awTaJ/fDNWeSqqqArixMJWkWNN6fcYvPU3HneSANFNYtRi61g==`.

marked: `https://cdn.jsdelivr.net/npm/marked@18.1.2/lib/marked.esm.js`, downloaded 2026-11-16, byte-equal to `package/lib/marked.esm.js` in `marked-18.1.2.tgz` (registry integrity `sha512-DfOnvLAQ6WYeWxWO1u4RyFOeqyHup6dks5PPqnoFiooU7ipRvidO/2j8plhAHIiZg574E9ZlzSjUiPMLAzFkgg==`).

DOMPurify: `https://cdn.jsdelivr.net/npm/dompurify@3.4.17/dist/purify.es.mjs`, downloaded 2026-11-16, byte-equal to `package/dist/purify.es.mjs` in `dompurify-3.4.17.tgz` (registry integrity `sha512-B/pSlYVHQ58kqISD/yDjuJ1yfzI34m1gF4lAod2bwSRhiN4K5Cl3H8Af7hqB2PmTL911tdEudnnXn5FnhRoz0w==`). The page loads it only in browsers without `Element.setHTML()` (see `markdown.js`).

To check the files:

```sh
sha256sum explorer/public/vendor/chart.umd.min.js explorer/public/vendor/marked.esm.js explorer/public/vendor/purify.es.mjs
```

To update a file, download the new version, compare it with the npm tarball of the same version, and change the version and hash in this table.
