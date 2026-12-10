# Golden outputs

Made by the 0.8 JavaScript implementation (`tools/golden.js`, removed in 1.0 together with `lib/theme.js`,
`lib/host.js` and the other Node server files; see commit 61f44de to run it again).
`cargo test` (src-tauri/tests/golden_*.rs) checks that the Rust port gives exactly these results for
`test/fixtures/*.t3theme.css` and the function cases. Don't regenerate them to make a test pass.
