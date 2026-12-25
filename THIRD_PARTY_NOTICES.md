# Third-party notices

GEN CryptoTracer’s project code is licensed under GPL-3.0-only. Bundled components retain their own licenses and copyright notices. [Project license](LICENSE)

| Component | Where its license is supplied |
| --- | --- |
| gen-vue, © 2026 OGEN Technologies | ISC. The npm archive and its original notice ship together. [Vendored license](vendor/gen-vue/LICENSE) |
| Instrument Sans | SIL Open Font License 1.1. [Original notice](apps/web/public/fonts/Instrument-Sans-OFL.txt) |
| IBM Plex Mono | SIL Open Font License 1.1. [Original notice](apps/web/public/fonts/IBM-Plex-Mono-OFL.txt) |
| DM Sans and Manrope | SIL Open Font License 1.1. The gen-vue package includes the original notices in `dist/assets/fonts/dm-sans/LICENSE` and `dist/assets/fonts/manrope/LICENSE`. [Vendored package](vendor/gen-vue/) |
| @sqlite.org/sqlite-wasm | The offline reader embeds this Apache-2.0 package. Its JavaScript retains the original SQLite and Emscripten notices. [Apache license](vendor/sqlite-wasm/LICENSE-Apache-2.0) |
| @noble/hashes | MIT. The offline worker includes this library and the build copies its original notice from the installed package. |

npm dependency versions, integrity hashes and package license metadata are recorded in the lockfile. Each dependency also ships its upstream notices. [Dependency lockfile](package-lock.json)

The web build writes license texts to `dist/web/LICENSES.txt` and a list of bundled frontend dependencies to `dist/web/dependency-licenses.md`. The standalone HTML reader and the reader inside a ZIP include the notices in the document itself.
