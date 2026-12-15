#!/usr/bin/env node
// Writes apps/extension/THIRD_PARTY_NOTICES.md from the extension's production
// dependency tree — every package esbuild bundles into dist/ and media/.
// Their licences (MIT and friends) require the notice to travel with the code,
// and the .vsix is where the code travels. Run after changing dependencies:
//
//   node scripts/third-party-notices.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extDir = join(root, 'apps', 'extension');

// The OFL text, without the Noto copyright line packages/brand/OFL.txt starts with.
const brandOfl = readFileSync(join(root, 'packages', 'brand', 'OFL.txt'), 'utf8');
const OFL = brandOfl.slice(brandOfl.indexOf('-----')).trim();

// Content assets and code vendored inside an npm package are not packages
// themselves, so `pnpm licenses list` can never see them. This block is
// hand-written and appended verbatim on every run, so the attribution survives
// regeneration. Add to it when a new licensed asset or embedded third-party
// code ships in the .vsix.
const ASSET_NOTICES = `
---

# Embedded code

## StackBlur

http://www.quasimondo.com/StackBlurForCanvas — Copyright (c) 2010 Mario
Klingemann, MIT.

Konva's \`Blur\` filter embeds StackBlur 0.5, so it is part of
\`media/webview.js\`. The notice below is the one carried in Konva's source.

\`\`\`
StackBlur - a fast almost Gaussian Blur For Canvas

Version:   0.5
Author:    Mario Klingemann
Website:   http://www.quasimondo.com/StackBlurForCanvas

Copyright (c) 2010 Mario Klingemann

Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation
files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.
\`\`\`

## harfbuzzjs and fonteditor-core

https://github.com/harfbuzz/harfbuzzjs (MIT) and
https://github.com/kekee000/fonteditor-core (MIT). \`@excalidraw/excalidraw\`
inlines both, with their licence headers, for its font subsetting; they are
part of \`media/excalidraw.js\`.

---

# Assets

The extension also ships an icon from Lucide and artwork derived from
third-party font software.

## Lucide

https://lucide.dev — Copyright (c) 2026 Lucide Icons and Contributors, ISC.

\`media/broom-light.svg\` and \`media/broom-dark.svg\` are the Lucide
\`broom-sparkles\` icon (lucide-static 1.91.0), copied in with a fixed stroke
colour for the light and dark themes and drawn at 16 × 16.

\`\`\`
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
\`\`\`

## Noto Sans Cham

https://github.com/notofonts/cham — Copyright 2022 The Noto Project Authors,
SIL Open Font License 1.1.

\`media/icon.png\` and \`media/spiral.svg\` are drawn from the outline of
U+AA5C CHAM PUNCTUATION SPIRAL as it appears in Noto Sans Cham. Glyph outlines
used as artwork are not Font Software under the OFL, so no OFL obligation
attaches to these files and the Reserved Font Name "Noto" is not used for
them; the attribution is given because it is owed in courtesy, and the full
licence text is committed at \`packages/brand/OFL.txt\` in the source
repository.

## Excalidraw fonts

\`media/excalidraw-assets/fonts/\` is copied from \`@excalidraw/excalidraw\`
(\`dist/prod/fonts\`), which self-hosts them for the Excalidraw panel. The
copyright lines are those in each font file. Xiaolai and Liberation Sans are
not shipped.

- Assistant — Copyright 2020 The Assistant Project Authors
  (https://github.com/hafontia/Assistant); Copyright 2010 The Source Sans Pro
  Authors, with Reserved Font Name 'Source'. SIL OFL 1.1.
- Cascadia Code — Copyright (c) 2019 - Present, Microsoft Corporation, with
  Reserved Font Name Cascadia Code. SIL OFL 1.1.
- Lilita One — Copyright (c) 2011 Juan Montoreano, with Reserved Font Names
  "Lilita One". SIL OFL 1.1.
- Nunito — Copyright 2014 The Nunito Project Authors
  (https://github.com/googlefonts/nunito). SIL OFL 1.1.
- Virgil — Copyright (c) 2011 by Your Own Font Foundry
  (https://github.com/excalidraw/virgil). SIL OFL 1.1.
- Excalifont — Copyright (c) 2024 by Excalidraw. SIL OFL 1.1, as stated on
  Excalidraw's Excalifont page (https://plus.excalidraw.com/excalifont).
- Comic Shanns — MIT, below.

\`\`\`
${OFL}
\`\`\`

\`\`\`
MIT License

Copyright (c) 2018 Shannon Miwa
Copyright (c) 2023 Jesus Gonzalez
Copyright (c) 2023 Rodrigo Batista de Moraes
Copyright (c) 2024 Fini Jastrow
Copyright (c) 2024 Kyle Beechly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
\`\`\`
`;

// `pnpm` is `pnpm.cmd` on Windows, and execFile does not consult PATHEXT.
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const raw = execFileSync(pnpm, ['licenses', 'list', '--prod', '--json', '--filter', 'lavagna'], {
  cwd: root,
  encoding: 'utf8',
});
const byLicense = JSON.parse(raw);

// Each entry carries a singular `name` and parallel `versions[]` / `paths[]`
// arrays — one pair per version of that package in the tree. Both have to be
// walked: a package resolved at two versions is bundled twice, and a notice
// file that under-reports is the one bug this file cannot have.
const packages = [];
for (const [license, entries] of Object.entries(byLicense)) {
  for (const entry of entries) {
    entry.versions.forEach((version, i) => {
      packages.push({ name: entry.name, version, license, dir: entry.paths[i], homepage: entry.homepage });
    });
  }
}
// Type-only packages never reach the bundle.
const bundled = packages.filter((p) => !p.name.startsWith('@types/'));
bundled.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

function licenseText(dir) {
  if (!dir || !existsSync(dir)) { return null; }
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  return file ? readFileSync(join(dir, file), 'utf8').trim() : null;
}

let out = `# Third-party notices

Lavagna bundles the following open-source packages into its published
extension (\`dist/extension.js\`, \`media/webview.js\` and \`media/excalidraw.js\`). Each is used under
the licence indicated; the full licence texts follow.

| Package | Version | Licence |
| --- | --- | --- |
`;
for (const p of bundled) {
  out += `| ${p.name} | ${p.version} | ${p.license} |\n`;
}
out += '\n';
for (const p of bundled) {
  const text = licenseText(p.dir);
  out += `\n---\n\n## ${p.name}@${p.version}\n\n`;
  if (p.homepage) { out += `${p.homepage}\n\n`; }
  out += text ? '```\n' + text + '\n```\n' : `_Licence: ${p.license} (no licence file shipped in the package)._\n`;
}
out += ASSET_NOTICES;
writeFileSync(join(extDir, 'THIRD_PARTY_NOTICES.md'), out);
console.log(`Wrote THIRD_PARTY_NOTICES.md for ${bundled.length} packages + assets.`);
