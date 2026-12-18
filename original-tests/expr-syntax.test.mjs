
import { workFillExpr, workCheckExpr, workOptionPointExpr, workItemStateExpr, pdfScrollExpr } from '../lib/extract.mjs';
const cases = [
  ['workFillExpr', workFillExpr([{ i: 0, qid: '123', letters: ['A'] }, { i: 1, text: 'x' }])],
  ['workCheckExpr', workCheckExpr([{ i: 0, qid: '123', letters: ['A'] }])],
  ['workOptionPointExpr', workOptionPointExpr({ i: 0, qid: '123', letters: ['B'] })],
  ['workItemStateExpr', workItemStateExpr({ i: 0, qid: '123' })],
  ['pdfScrollExpr', pdfScrollExpr(0, 760)],
];
let bad = 0;
for (const [name, src] of cases) {
  try {
    new Function('return ' + src);
    console.log('OK  ', name, src.length);
  } catch (e) {
    bad++;
    console.log('FAIL', name, e.message);
    console.log(src.slice(0, 300));
  }
}
process.exit(bad ? 1 : 0);
