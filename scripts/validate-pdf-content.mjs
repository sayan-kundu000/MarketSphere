import { TOPICS_PART_1 } from './pdf-content-1.mjs';
import { TOPICS_PART_2 } from './pdf-content-2.mjs';
import { TOPICS_PART_3 } from './pdf-content-3.mjs';
import { TOPICS_PART_4 } from './pdf-content-4.mjs';

const allTopics = [
  ...TOPICS_PART_1,
  ...TOPICS_PART_2,
  ...TOPICS_PART_3,
  ...TOPICS_PART_4,
];

let errors = 0;

if (allTopics.length !== 37) {
  console.error(`Expected 37 topics, found ${allTopics.length}`);
  errors += 1;
}

for (let i = 0; i < allTopics.length; i += 1) {
  const t = allTopics[i];
  if (t.number !== i + 1) {
    console.error(`Topic index mismatch at ${i}: number=${t.number}`);
    errors += 1;
  }
  if (t.paragraphs.length !== 7) {
    console.error(`Topic ${t.number} (${t.title}) has ${t.paragraphs.length} paragraphs (expected 7)`);
    errors += 1;
  }
  t.paragraphs.forEach((p, pIdx) => {
    if (p.length !== 17) {
      console.error(`Topic ${t.number} P${pIdx + 1} has ${p.length} sentences (expected 17)`);
      errors += 1;
    }
    p.forEach((s, sIdx) => {
      // Check for internal periods or question marks that could affect sentence counting
      const trimmed = s.trim();
      const withoutTrailing = trimmed.slice(0, -1);
      if (withoutTrailing.includes('.') || withoutTrailing.includes('?') || withoutTrailing.includes('!')) {
        console.error(`Topic ${t.number} P${pIdx + 1} S${sIdx + 1} has internal punctuation: "${trimmed}"`);
        errors += 1;
      }
      if (!trimmed.endsWith('.') && !trimmed.endsWith('?')) {
        console.error(`Topic ${t.number} P${pIdx + 1} S${sIdx + 1} missing terminal period: "${trimmed}"`);
        errors += 1;
      }
      // Also check joined paragraph sentence split count
    });
    const joined = p.join(' ');
    const splitSentences = joined.split(/(?<=[.?])\s+/).filter(Boolean);
    if (splitSentences.length !== 17) {
      console.error(`Topic ${t.number} P${pIdx + 1} joined split count=${splitSentences.length}`);
      errors += 1;
    }
  });
}

if (errors === 0) {
  console.log('ALL 37 TOPICS VALIDATED PERFECTLY: 37 topics * 7 paragraphs * 17 sentences = 4,403 exact clean sentences!');
} else {
  console.error(`Validation found ${errors} discrepancy(ies).`);
  process.exit(1);
}
