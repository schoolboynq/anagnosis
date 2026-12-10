# Third-party notices

## Vendored typefaces (`assets/fonts/`)

Three typeface files are bundled in `assets/fonts/` and embedded in the offline Windows application. Each is licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org), unmodified, in the Latin subset published by Fontsource:

- `instrument-sans.woff2`: Instrument Sans. Copyright 2022 The Instrument Sans Project Authors (https://github.com/Instrument/instrument-sans).
- `instrument-serif.woff2`: Instrument Serif. Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif).
- `geist-mono.woff2`: Geist Mono. Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font).

The SIL Open Font License 1.1 permits bundling and redistribution with software; the fonts are not sold by themselves and retain their reserved font names.

## Build tooling

- `esbuild` (`devDependencies` in `package.json`): Copyright (c) 2020 Evan Wallace, MIT License (https://github.com/evanw/esbuild). Used at build time to bundle the browser script for the offline desktop package; not redistributed as a standalone binary.
