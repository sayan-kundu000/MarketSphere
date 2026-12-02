import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';
import { TOPICS_PART_1 } from './pdf-content-1.mjs';
import { TOPICS_PART_2 } from './pdf-content-2.mjs';
import { TOPICS_PART_3 } from './pdf-content-3.mjs';
import { TOPICS_PART_4 } from './pdf-content-4.mjs';

const ROOT = process.cwd();
const OUT_PDF = path.join(ROOT, 'docs', 'MarketSphere_37_Page_Documentation.pdf');
const OUT_HTML = path.join(ROOT, '.runtime', 'doc37.html');

const topics = [...TOPICS_PART_1, ...TOPICS_PART_2, ...TOPICS_PART_3, ...TOPICS_PART_4];

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

if (topics.length !== 37) throw new Error(`Expected 37 topics, got ${topics.length}`);
for (const t of topics) {
  if (t.paragraphs.length !== 7) throw new Error(`Topic ${t.number} has ${t.paragraphs.length} paragraphs`);
  for (const [idx, p] of t.paragraphs.entries()) {
    if (p.length !== 17) throw new Error(`Topic ${t.number} P${idx + 1} has ${p.length} sentences`);
  }
}

const pagesHtml = topics
  .map((t, idx) => {
    const numStr = String(t.number).padStart(2, '0');
    const parasHtml = t.paragraphs
      .map(
        (p, pIdx) => `
      <div class="para-block">
        <span class="para-tag">P${pIdx + 1}</span>
        <p>${escapeHtml(p.join(' '))}</p>
      </div>`
      )
      .join('\n');

    return `
    <section class="topic-page" data-topic="${t.number}">
      <header class="topic-header">
        <div class="topic-meta">
          <span class="badge">TOPIC ${numStr} OF 37</span>
          <span class="brand">MarketSphere (GitHub: sayan-kundu000/MarketSphere) • Project 04 Technical & Business Documentation</span>
        </div>
        <h1>${numStr}. ${escapeHtml(t.title)}</h1>
        <div class="subtitle">${escapeHtml(t.subtitle)}</div>
      </header>
      <div class="paragraphs">
        ${parasHtml}
      </div>
      <footer class="topic-footer">
        <span>Orion LMS Project 04 • MarketSphere Multi-Vendor Commerce Platform</span>
        <span>Page ${idx + 1} of 37 • 7 Paragraphs • 119 Sentences</span>
      </footer>
    </section>`;
  })
  .join('\n');

const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>MarketSphere 37-Page Documentation</title>
<style>
  @page {
    size: A4 portrait;
    margin: 7mm 9mm 7mm 9mm;
  }
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }
  body {
    font-family: "Segoe UI", Arial, sans-serif;
    color: #0f172a;
    background: #ffffff;
    font-size: 6.45pt;
    line-height: 1.18;
  }
  .topic-page {
    width: 100%;
    height: 282mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    page-break-after: always;
    break-after: page;
  }
  .topic-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  .topic-header {
    background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%);
    color: #ffffff;
    padding: 5.5pt 9pt;
    border-radius: 4.5pt;
    margin-bottom: 4pt;
    flex-shrink: 0;
  }
  .topic-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 2pt;
    font-size: 6pt;
    color: #cbd5e1;
  }
  .badge {
    background: #4f46e5;
    color: #ffffff;
    font-weight: 700;
    padding: 1pt 4.5pt;
    border-radius: 2.5pt;
    letter-spacing: 0.4pt;
  }
  h1 {
    font-size: 10.5pt;
    font-weight: 800;
    line-height: 1.15;
    color: #ffffff;
  }
  .subtitle {
    margin-top: 1.5pt;
    font-size: 6.8pt;
    color: #a5b4fc;
    font-weight: 600;
  }
  .paragraphs {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 2.8pt;
  }
  .para-block {
    background: #f8fafc;
    border-left: 2pt solid #4f46e5;
    border-radius: 0 2.5pt 2.5pt 0;
    padding: 3pt 6pt;
  }
  .para-tag {
    display: inline-block;
    font-size: 5.6pt;
    font-weight: 700;
    color: #4f46e5;
    background: #e0e7ff;
    padding: 0.5pt 3pt;
    border-radius: 2pt;
    margin-right: 3.5pt;
    vertical-align: middle;
  }
  .para-block p {
    display: inline;
    text-align: justify;
    color: #1e293b;
  }
  .topic-footer {
    margin-top: 3.5pt;
    padding-top: 2.5pt;
    border-top: 0.5pt solid #cbd5e1;
    display: flex;
    justify-content: space-between;
    font-size: 6pt;
    color: #64748b;
    font-weight: 600;
    flex-shrink: 0;
  }
</style>
</head>
<body>
${pagesHtml}
</body>
</html>`;

async function main() {
  fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_PDF), { recursive: true });
  fs.writeFileSync(OUT_HTML, fullHtml, 'utf8');

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(fullHtml, { waitUntil: 'load' });

    // Auto-fit every single page cleanly so scrollHeight <= clientHeight (ZERO clipping, ZERO overflow!)
    const fitReport = await page.evaluate(() => {
      const pages = [...document.querySelectorAll('.topic-page')];
      const adjusted = [];
      for (const p of pages) {
        let sizePt = 6.45;
        let lineH = 1.18;
        while (p.scrollHeight > p.clientHeight && sizePt > 5.0) {
          sizePt = Number((sizePt - 0.12).toFixed(2));
          lineH = Math.max(1.10, Number((lineH - 0.015).toFixed(3)));
          p.style.fontSize = `${sizePt}pt`;
          p.style.lineHeight = `${lineH}`;
        }
        adjusted.push({
          topic: p.getAttribute('data-topic'),
          sizePt,
          scrollH: p.scrollHeight,
          clientH: p.clientHeight,
          fits: p.scrollHeight <= p.clientHeight,
        });
      }
      return adjusted;
    });

    const badFit = fitReport.filter((r) => !r.fits);
    if (badFit.length > 0) {
      throw new Error(`Pages failed to fit cleanly: ${JSON.stringify(badFit)}`);
    }
    console.log(
      `All 37 pages fit cleanly! Min font: ${Math.min(...fitReport.map((r) => r.sizePt))}pt, Max font: ${Math.max(...fitReport.map((r) => r.sizePt))}pt`
    );

    await page.pdf({
      path: OUT_PDF,
      format: 'A4',
      printBackground: true,
      margin: { top: '7mm', bottom: '7mm', left: '9mm', right: '9mm' },
    });
  } finally {
    await browser.close();
  }

  // Write exact expected end-of-page strings for pypdf completeness verification
  const expectedEndsPath = path.join(ROOT, '.runtime', 'pdf_expected_ends.json');
  fs.writeFileSync(
    expectedEndsPath,
    JSON.stringify(topics.map((t) => t.paragraphs[6][16].slice(0, 45))),
    'utf8'
  );

  const pyExe = path.join(ROOT, '.runtime', 'media-venv', 'Scripts', 'python.exe');
  const checkCode = `
import json
from pypdf import PdfReader

reader = PdfReader(r"${OUT_PDF}")
ends = json.loads(open(r"${expectedEndsPath}", encoding="utf-8").read())
print("PDF_PAGE_COUNT:", len(reader.pages))
assert len(reader.pages) == 37, f"Expected 37 pages, got {len(reader.pages)}"
for idx, page in enumerate(reader.pages, start=1):
    txt = " ".join((page.extract_text() or "").split())
    for tag in [f"TOPIC {idx:02d} OF 37", "P1", "P2", "P3", "P4", "P5", "P6", "P7", f"Page {idx} of 37"]:
        assert tag in txt, f"Page {idx} missing {tag}"
    last_snip = " ".join(ends[idx - 1].split())
    assert last_snip[:25] in txt, f"Page {idx} missing end of P7: {last_snip}"
print("VERIFIED: All 37 pages contain Topic 01..37 + ALL P1..P7 through the final sentence!")
`;
  execFileSync(pyExe, ['-c', checkCode], { stdio: 'inherit' });
  console.log(`Generated and verified complete unclipped PDF at ${OUT_PDF}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
