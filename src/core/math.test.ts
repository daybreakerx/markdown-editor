import { describe, expect, it } from 'vitest';
import {
  parseBlockMathInDoc,
  parseInlineMathInLine,
  renderKatexToElement,
} from './math';

describe('math parser and KaTeX renderer', () => {
  it('parses valid inline $...$ expressions', () => {
    const line = 'Einstein wrote $E = mc^2$ and Euler wrote $e^{i\\pi}+1=0$.';
    const matches = parseInlineMathInLine(line, 10);
    expect(matches).toHaveLength(2);
    expect(matches[0]).toMatchObject({
      tex: 'E = mc^2',
      from: 10 + 15,
      to: 10 + 25,
    });
    expect(matches[1]?.tex).toBe('e^{i\\pi}+1=0');
  });

  it('does not misclassify currency amounts like $100 and $200 as math', () => {
    expect(parseInlineMathInLine('Costs $100 and $200 today.', 0)).toEqual([]);
    expect(parseInlineMathInLine('Price is $50+$60 total', 0)).toEqual([]);
    expect(parseInlineMathInLine('Save $ 10 $ now', 0)).toEqual([]);
    expect(parseInlineMathInLine('Escaped \\$x\\$ here', 0)).toEqual([]);
  });

  it('skips inline code spans and block $$ delimiters', () => {
    expect(parseInlineMathInLine('Use `$x^2$` in code', 0)).toEqual([]);
    expect(parseInlineMathInLine('Block $$x^2$$ here', 0)).toEqual([]);
  });

  it('parses single-line and multi-line block $$...$$ math while skipping frontmatter and code fences', () => {
    const doc = [
      '---',
      'note: "$$not-math$$"',
      '---',
      '```tex',
      '$$',
      'a + b',
      '$$',
      '```',
      '$$E = mc^2$$',
      '',
      '$$',
      '\\int_0^1 x^2 dx',
      '$$',
    ].join('\n');
    const fmEnd = doc.indexOf('```tex') - 1;
    const blocks = parseBlockMathInDoc(doc, fmEnd);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.tex).toBe('E = mc^2');
    expect(blocks[1]?.tex).toBe('\\int_0^1 x^2 dx');
  });

  it('renders KaTeX safely with trust: false and blocks javascript: hrefs', async () => {
    const valid = await renderKatexToElement('a^2 + b^2 = c^2', false);
    expect(valid.querySelector('.katex')).not.toBeNull();

    const unsafe = await renderKatexToElement(
      '\\href{javascript:alert(1)}{click}',
      false
    );
    expect(unsafe.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(unsafe.querySelector('script')).toBeNull();

    // Invalid TeX must not throw
    const invalid = await renderKatexToElement('\\unknowncommand{', true);
    expect(invalid).toBeInstanceOf(HTMLElement);
  });
});
