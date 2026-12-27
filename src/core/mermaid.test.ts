import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearMermaidCache,
  renderMermaidSvg,
  sanitizeSvgToElement,
} from './mermaid';

describe('mermaid (pele) renderer and SVG sanitizer', () => {
  beforeEach(() => {
    clearMermaidCache();
  });

  it('renders valid Mermaid diagram via pele/lazy and caches result', async () => {
    const source = 'graph TD\n  A[Start] --> B[End]';
    const svg1 = await renderMermaidSvg(source);
    expect(svg1).toContain('<svg');
    expect(svg1).toContain('pele');

    const svg2 = await renderMermaidSvg(`  ${source}\r\n`);
    expect(svg2).toBe(svg1);
  });

  it('rejects empty or invalid Mermaid syntax without crashing globally', async () => {
    await expect(renderMermaidSvg('   ')).rejects.toThrow();
    await expect(renderMermaidSvg('not_a_valid_diagram_type ???')).rejects.toThrow();
  });

  it('strips scripts, foreignObject, event handlers, and unsafe URLs from SVG', () => {
    const malicious = `
      <svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">
        <script>alert("xss")</script>
        <foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(2)"/></div></foreignObject>
        <a href="javascript:alert(3)"><text onclick="alert(4)">Click</text></a>
        <set attributeName="href" to="javascript:alert(6)" />
        <animate attributeName="href" values="javascript:alert(7)" />
        <rect width="10" height="10" style="fill: u/**/rl(javascript:alert(5)); behavior: url(x.htc)" />
      </svg>
    `;
    const el = sanitizeSvgToElement(malicious);
    expect(el).not.toBeNull();
    expect(el?.getAttribute('onload')).toBeNull();
    expect(el?.querySelector('script')).toBeNull();
    expect(el?.querySelector('foreignObject')).toBeNull();
    expect(el?.querySelector('set')).toBeNull();
    expect(el?.querySelector('animate')).toBeNull();
    expect(el?.querySelector('a')?.getAttribute('href')).toBeNull();
    expect(el?.querySelector('text')?.getAttribute('onclick')).toBeNull();
    expect(el?.querySelector('rect')?.getAttribute('style')).not.toContain(
      'javascript:'
    );
    expect(el?.querySelector('rect')?.getAttribute('style')).not.toContain(
      'behavior'
    );
  });
});
