# Vendored files

The explorer loads no file from the network at runtime. Each third-party file is copied here and checked.

| File | Package | Version | SHA-256 |
| --- | --- | --- | --- |
| `chart.umd.min.js` | [Chart.js](https://www.chartjs.org) (MIT license) | 4.6.2 | `3f288f4f26882c26b58931fb586a9b4f30370b5de38d69dc005b0bd05b08e113` |
| `marked.esm.js` | [marked](https://marked.js.org) (MIT license) | 18.3.0 | `4d2d824f3035e79b6887380d88c6c9ca0958215d1f4f6c053c562d60babc7172` |
| `purify.es.mjs` | [DOMPurify](https://github.com/cure53/DOMPurify) (Apache-2.0 or MPL-2.0) | 3.5.0 | `5e8c53cd086a012531fc754ee6a7ad7a02e8a06fc4dadd805b912e128c3f6c58` |

Source: `https://cdn.jsdelivr.net/npm/chart.js@4.6.2/dist/chart.umd.min.js`, downloaded 2026-11-28. The file is byte-equal to `package/dist/chart.umd.min.js` in the npm tarball `chart.js-4.6.2.tgz`. That tarball matches the registry integrity value `sha512-xachB+pPHjp0syJi7llUBA1w3kMYl6NF3o7eVrvjnWCT+IB2zMaF2pX5UYDiwbbfsioFEIRnAjreNOMsGj5TIA==`.

marked: `https://cdn.jsdelivr.net/npm/marked@18.3.0/lib/marked.esm.js`, downloaded 2026-11-28, byte-equal to `package/lib/marked.esm.js` in `marked-18.3.0.tgz` (registry integrity `sha512-ed8zmPXlBb3UfGXN5iHMQyMhFpdqLgoV5umUXx/Q1R+FW3q8VpqpyoKUwlENL9appo2UMvNLURDVaT3AMOryGA==`).

DOMPurify: `https://cdn.jsdelivr.net/npm/dompurify@3.5.0/dist/purify.es.mjs`, downloaded 2026-11-28, byte-equal to `package/dist/purify.es.mjs` in `dompurify-3.5.0.tgz` (registry integrity `sha512-LYC0ZkE8P1V42JsRYTwMdme/2ET8SpOc5AA2eOFjP/IadvRd2fwiT4TVz5vkfy0XUx12aS2UaRkTnfVPNOv9vw==`). The page loads it only in browsers without `Element.setHTML()` (see `markdown.js`).

To check the files:

```sh
sha256sum explorer/public/vendor/chart.umd.min.js explorer/public/vendor/marked.esm.js explorer/public/vendor/purify.es.mjs
```

To update a file, download the new version, compare it with the npm tarball of the same version, and change the version and hash in this table.
