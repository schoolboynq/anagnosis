# Third-party notices

## Vendored typefaces (`assets/fonts/`)

Three typeface files are bundled in `assets/fonts/` and embedded in the offline Windows application and browser extension. Each is licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org), unmodified, in the Latin subset published by Fontsource:

- `instrument-sans.woff2`: Instrument Sans. Copyright 2022 The Instrument Sans Project Authors (https://github.com/Instrument/instrument-sans).
- `instrument-serif.woff2`: Instrument Serif. Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif).
- `geist-mono.woff2`: Geist Mono. Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font).

The SIL Open Font License 1.1 permits bundling and redistribution with software; the fonts are not sold by themselves and retain their reserved font names.

## Microsoft Edge WebView2 SDK (`Microsoft.Web.WebView2` 1.0.2903.40)

The Windows binary release redistributes `Microsoft.Web.WebView2.Core.dll`, `Microsoft.Web.WebView2.WinForms.dll`, and `WebView2Loader.dll` under the BSD-3-Clause license:

Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
- The name of Microsoft Corporation, or the names of its contributors may not be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Build tooling

- `esbuild` (`devDependencies` in `package.json`): Copyright (c) 2020 Evan Wallace, MIT License (https://github.com/evanw/esbuild). Used at build time to bundle browser scripts; not redistributed as a standalone binary.
