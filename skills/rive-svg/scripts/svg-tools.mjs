import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { getImageSize } from './imaging.mjs';

function parseAttrMap(attrText) {
  const attrs = new Map();
  const attrRegex = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = attrRegex.exec(attrText)) !== null) {
    attrs.set(match[1], match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function formatAttrMap(attrs) {
  const parts = [];
  for (const [key, val] of attrs.entries()) {
    parts.push(`${key}="${String(val).replace(/"/g, '&quot;')}"`);
  }
  return parts.join(' ');
}

function parseStyleRules(styleContent) {
  const classRules = new Map();
  const complexWarnings = [];
  const cleaned = styleContent.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRegex = /([^{}]+)\{([^}]*)\}/g;
  let match;

  while ((match = ruleRegex.exec(cleaned)) !== null) {
    const selectorList = match[1].trim();
    const declarations = match[2].trim();
    if (!selectorList || !declarations) continue;

    const selectors = selectorList.split(',').map(s => s.trim()).filter(Boolean);
    for (const selector of selectors) {
      if (/^\.[A-Za-z0-9_-]+$/.test(selector)) {
        const className = selector.slice(1);
        const props = classRules.get(className) ?? {};
        for (const decl of declarations.split(';')) {
          const colon = decl.indexOf(':');
          if (colon === -1) continue;
          const prop = decl.slice(0, colon).trim().toLowerCase();
          const val = decl.slice(colon + 1).trim();
          if (prop && val) props[prop] = val;
        }
        classRules.set(className, props);
      } else {
        complexWarnings.push(`Non-simple CSS selector not inlined: "${selector}"`);
      }
    }
  }
  return { classRules, complexWarnings };
}

function inlineClassStyles(svg, classRules) {
  if (classRules.size === 0) return svg;
  return svg.replace(/<([A-Za-z_:][\w:.-]*)(\s[^>]*?)(\s*\/?)>/g, (full, tag, rawAttrs, selfClose) => {
    if (tag.startsWith('?') || tag.startsWith('!')) return full;
    const attrs = parseAttrMap(rawAttrs);
    const classAttr = attrs.get('class');
    if (!classAttr) return full;

    const remainingClasses = [];
    for (const cls of classAttr.split(/\s+/).filter(Boolean)) {
      const rule = classRules.get(cls);
      if (!rule) {
        remainingClasses.push(cls);
        continue;
      }
      for (const [prop, val] of Object.entries(rule)) {
        if (!attrs.has(prop)) attrs.set(prop, val);
      }
    }

    if (remainingClasses.length > 0) attrs.set('class', remainingClasses.join(' '));
    else attrs.delete('class');

    const serialized = formatAttrMap(attrs);
    return `<${tag}${serialized ? ` ${serialized}` : ''}${selfClose}>`;
  });
}

function parseDefsCatalog(defsBody) {
  const map = new Map();
  const ranges = [];
  const openTagRegex = /<(g|path|circle|ellipse|rect|polygon|polyline|line)\b([^>]*?)(\/?)>/gi;
  let match;

  while ((match = openTagRegex.exec(defsBody)) !== null) {
    const tagName = match[1].toLowerCase();
    const rawAttrs = match[2];
    const selfClose = match[3] === '/';
    const attrs = parseAttrMap(rawAttrs);
    const id = attrs.get('id');
    const startIdx = match.index;

    let endIdx = openTagRegex.lastIndex;
    let inner = '';
    if (!selfClose) {
      const closeRe = new RegExp(`</?${tagName}\\b[^>]*>`, 'gi');
      closeRe.lastIndex = openTagRegex.lastIndex;
      let depth = 1;
      let innerMatch;
      while ((innerMatch = closeRe.exec(defsBody)) !== null) {
        if (innerMatch[0].startsWith('</')) {
          depth -= 1;
          if (depth === 0) {
            inner = defsBody.slice(openTagRegex.lastIndex, innerMatch.index);
            endIdx = closeRe.lastIndex;
            openTagRegex.lastIndex = endIdx;
            break;
          }
        } else if (!innerMatch[0].endsWith('/>')) {
          depth += 1;
        }
      }
    }

    if (id) {
      attrs.delete('id');
      const cleanedAttrStr = formatAttrMap(attrs);
      const elementWithoutId = selfClose
        ? `<${tagName}${cleanedAttrStr ? ` ${cleanedAttrStr}` : ''}/>`
        : `<${tagName}${cleanedAttrStr ? ` ${cleanedAttrStr}` : ''}>${inner}</${tagName}>`;

      map.set(id, {
        tagName,
        attrs,
        inner,
        elementWithoutId,
        raw: defsBody.slice(startIdx, endIdx),
        startIdx,
        endIdx,
      });
      ranges.push({ id, startIdx, endIdx });
    }
  }

  return { map, ranges };
}

function expandUseElements(svg, warnings) {
  const defsMatches = [...svg.matchAll(/<defs\b([^>]*)>([\s\S]*?)<\/defs>/gi)];
  if (defsMatches.length === 0 && !/<use\b/i.test(svg)) {
    return { svg, expandedCount: 0, unresolvedUse: [] };
  }

  const catalog = new Map();
  for (const dm of defsMatches) {
    const { map } = parseDefsCatalog(dm[2]);
    for (const [id, item] of map.entries()) {
      catalog.set(id, item);
    }
  }

  const expandedIds = new Set();
  const unresolvedSet = new Set();
  let expandedCount = 0;

  const replaceUseOnce = input => {
    let changed = false;
    const output = input.replace(/<use\b([^>]*?)(?:\/>|>\s*<\/use>)/gi, (full, rawAttrs) => {
      const attrs = parseAttrMap(rawAttrs);
      const hrefVal = attrs.get('href') ?? attrs.get('xlink:href') ?? '';
      const targetId = hrefVal.startsWith('#') ? hrefVal.slice(1).trim() : '';
      if (!targetId || !catalog.has(targetId)) {
        if (targetId && !unresolvedSet.has(targetId)) {
          unresolvedSet.add(targetId);
          warnings.push(`Unresolved <use> reference "#${targetId}" left untouched.`);
        }
        return full;
      }

      const def = catalog.get(targetId);
      const ux = Number(attrs.get('x') ?? 0) || 0;
      const uy = Number(attrs.get('y') ?? 0) || 0;
      const existingTransform = (attrs.get('transform') ?? '').trim();

      attrs.delete('href');
      attrs.delete('xlink:href');
      attrs.delete('x');
      attrs.delete('y');

      if (ux !== 0 || uy !== 0) {
        const trTranslate = `translate(${ux},${uy})`;
        attrs.set('transform', existingTransform ? `${existingTransform} ${trTranslate}` : trTranslate);
      }

      for (const [k, v] of def.attrs.entries()) {
        if (!attrs.has(k)) attrs.set(k, v);
      }

      expandedIds.add(targetId);
      expandedCount += 1;
      changed = true;

      const mergedAttrStr = formatAttrMap(attrs);
      if (def.tagName === 'g') {
        return `<g${mergedAttrStr ? ` ${mergedAttrStr}` : ''}>${def.inner}</g>`;
      }
      return `<g${mergedAttrStr ? ` ${mergedAttrStr}` : ''}>${def.elementWithoutId}</g>`;
    });
    return { output, changed };
  };

  let out = svg;
  for (let pass = 0; pass < 4; pass += 1) {
    const res = replaceUseOnce(out);
    out = res.output;
    if (!res.changed) break;
  }

  // Remove <defs> entries that were expanded via <use> and are no longer referenced by <use href>
  if (expandedIds.size > 0) {
    const remainingRefs = new Set();
    for (const m of out.matchAll(/\b(?:xlink:)?href\s*=\s*["']#([^"']+)["']/gi)) {
      const refId = (m[1] ?? '').trim();
      if (refId) remainingRefs.add(refId);
    }

    out = out.replace(/<defs\b([^>]*)>([\s\S]*?)<\/defs>/gi, (_full, dAttrs, dBody) => {
      const { ranges } = parseDefsCatalog(dBody);
      if (ranges.length === 0) return `<defs${dAttrs}>${dBody}</defs>`;
      let nextBody = dBody;
      for (const r of ranges.slice().reverse()) {
        if (expandedIds.has(r.id) && !remainingRefs.has(r.id)) {
          nextBody = `${nextBody.slice(0, r.startIdx)}${nextBody.slice(r.endIdx)}`;
        }
      }
      if (!nextBody.trim()) return '';
      return `<defs${dAttrs}>${nextBody.replace(/\n{3,}/g, '\n')}</defs>`;
    });
  }

  return { svg: out, expandedCount, unresolvedUse: [...unresolvedSet] };
}

function deduplicateIdsOutsideDefs(svg, warnings) {
  const segments = [];
  const defsRegex = /<defs\b[^>]*>[\s\S]*?<\/defs>/gi;
  let lastIdx = 0;
  let match;
  while ((match = defsRegex.exec(svg)) !== null) {
    segments.push({ isDefs: false, text: svg.slice(lastIdx, match.index) });
    segments.push({ isDefs: true, text: match[0] });
    lastIdx = defsRegex.lastIndex;
  }
  segments.push({ isDefs: false, text: svg.slice(lastIdx) });

  const bodyIds = new Set();
  const defsIds = new Set();
  for (const seg of segments) {
    const targetSet = seg.isDefs ? defsIds : bodyIds;
    for (const im of seg.text.matchAll(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const id = (im[1] ?? im[2] ?? '').trim();
      if (id) targetSet.add(id);
    }
  }

  const usedIds = new Set([...bodyIds, ...defsIds]);
  const defsRenames = new Map();
  let dedupedCount = 0;
  const dedupedIds = [];

  for (const id of defsIds) {
    if (!bodyIds.has(id)) continue;
    let renamed = `${id}__def`;
    let suffix = 2;
    while (usedIds.has(renamed)) {
      renamed = `${id}__def${suffix}`;
      suffix += 1;
    }
    usedIds.add(renamed);
    defsRenames.set(id, renamed);
  }

  if (defsRenames.size > 0) {
    const seenInDefs = new Set();
    for (const seg of segments) {
      if (seg.isDefs) {
        seg.text = seg.text.replace(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, dVal, sVal) => {
          const orig = (dVal ?? sVal ?? '').trim();
          const renamed = defsRenames.get(orig);
          if (!renamed) return full;
          if (!seenInDefs.has(orig)) {
            seenInDefs.add(orig);
            dedupedCount += 1;
            dedupedIds.push(`${orig}->${renamed}`);
            return `id="${renamed}"`;
          }
          let extra = `${renamed}_2`;
          let n = 3;
          while (usedIds.has(extra)) {
            extra = `${renamed}_${n}`;
            n += 1;
          }
          usedIds.add(extra);
          dedupedCount += 1;
          dedupedIds.push(`${orig}->${extra}`);
          return `id="${extra}"`;
        });
      }
      seg.text = seg.text.replace(/url\(\s*#([^)\s]+)\s*\)/gi, (full, ref) => {
        const renamed = defsRenames.get(ref);
        return renamed ? `url(#${renamed})` : full;
      });
      seg.text = seg.text.replace(/\b((?:xlink:)?href)\s*=\s*(?:"#([^"]+)"|'#([^']+)')/gi, (full, attr, dRef, sRef) => {
        const ref = (dRef ?? sRef ?? '').trim();
        const renamed = defsRenames.get(ref);
        return renamed ? `${attr}="#${renamed}"` : full;
      });
    }
  }

  const seenFinal = new Set();
  for (const seg of segments) {
    if (!seg.isDefs) continue;
    for (const im of seg.text.matchAll(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const id = (im[1] ?? im[2] ?? '').trim();
      if (id) seenFinal.add(id);
    }
  }

  for (const seg of segments) {
    if (seg.isDefs) continue;
    seg.text = seg.text.replace(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, dVal, sVal) => {
      const orig = (dVal ?? sVal ?? '').trim();
      if (!orig) return full;
      if (!seenFinal.has(orig)) {
        seenFinal.add(orig);
        return full;
      }
      let n = 2;
      while (seenFinal.has(`${orig}__dup${n}`)) n += 1;
      const renamed = `${orig}__dup${n}`;
      seenFinal.add(renamed);
      dedupedCount += 1;
      dedupedIds.push(`${orig}->${renamed}`);
      return `id="${renamed}"`;
    });
  }

  if (dedupedCount > 0) {
    warnings.push(`Deduplicated ${dedupedCount} duplicate id attribute(s): ${dedupedIds.join(', ')}`);
  }

  return {
    svg: segments.map(s => s.text).join(''),
    dedupedCount,
  };
}

function ensureRootSvgAttrs(svg, warnings) {
  return svg.replace(/<svg\b([^>]*)>/i, (full, rawAttrs) => {
    const attrs = parseAttrMap(rawAttrs);
    if (!attrs.has('xmlns')) {
      attrs.set('xmlns', 'http://www.w3.org/2000/svg');
    }
    if (!attrs.has('viewBox')) {
      const parseDim = val => {
        if (!val) return null;
        const m = /^\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*$/i.exec(val);
        return m ? Number(m[1]) : null;
      };
      const w = parseDim(attrs.get('width'));
      const h = parseDim(attrs.get('height'));
      if (w && h) {
        attrs.set('viewBox', `0 0 ${w} ${h}`);
      } else {
        warnings.push('Missing numeric width/height and viewBox on root <svg>; Rive import may scale unpredictably.');
      }
    }
    return `<svg ${formatAttrMap(attrs)}>`;
  });
}

function countPathCommands(svg) {
  let commandCount = 0;
  const pathDRegex = /<path\b[^>]*\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match;
  while ((match = pathDRegex.exec(svg)) !== null) {
    const d = match[1] ?? match[2] ?? '';
    const cmds = d.match(/[MmLlHhVvCcSsQqTtAaZz]/g);
    if (cmds) commandCount += cmds.length;
  }
  return commandCount;
}

export function normalizeSvgForRive(rawSvg, { expandUse = true } = {}) {
  const warnings = [];
  let svg = String(rawSvg)
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[^>]*\?>/gi, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');

  let removedScripts = 0;
  svg = svg.replace(/<script\b[\s\S]*?<\/script>/gi, () => {
    removedScripts += 1;
    return '';
  });
  if (removedScripts > 0) warnings.push(`Removed ${removedScripts} <script> element(s).`);

  let removedForeignObjects = 0;
  svg = svg.replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, () => {
    removedForeignObjects += 1;
    return '';
  });
  if (removedForeignObjects > 0) warnings.push(`Removed ${removedForeignObjects} <foreignObject> element(s).`);

  let removedFilters = 0;
  svg = svg.replace(/<filter\b[\s\S]*?<\/filter>/gi, () => {
    removedFilters += 1;
    return '';
  });
  svg = svg.replace(/<filter\b[^>]*\/>/gi, () => {
    removedFilters += 1;
    return '';
  });
  svg = svg.replace(/\s+filter\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  if (removedFilters > 0) warnings.push(`Removed ${removedFilters} unsupported <filter> definition(s).`);

  const mergedClassRules = new Map();
  svg = svg.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_full, cssBody) => {
    const { classRules, complexWarnings } = parseStyleRules(cssBody);
    for (const [cls, props] of classRules.entries()) {
      mergedClassRules.set(cls, { ...(mergedClassRules.get(cls) ?? {}), ...props });
    }
    warnings.push(...complexWarnings);
    return '';
  });

  svg = inlineClassStyles(svg, mergedClassRules);

  let expandedUseCount = 0;
  let unresolvedUse = [];
  if (expandUse) {
    const useRes = expandUseElements(svg, warnings);
    svg = useRes.svg;
    expandedUseCount = useRes.expandedCount;
    unresolvedUse = useRes.unresolvedUse;
  }

  const dedupRes = deduplicateIdsOutsideDefs(svg, warnings);
  svg = dedupRes.svg;
  svg = ensureRootSvgAttrs(svg, warnings);

  if (/<image\b/i.test(svg)) warnings.push('Contains raster <image> element(s); Rive animations work best with pure vector paths.');
  if (/<mask\b/i.test(svg)) warnings.push('Contains <mask> element(s); verify mask/clipping behavior after Rive import.');
  if (/mix-blend-mode/i.test(svg)) warnings.push('Contains CSS mix-blend-mode; verify blend mode manually in Rive.');
  if (/\bstyle\s*=\s*/i.test(svg)) warnings.push('Contains inline style="..." attributes; presentation attributes are preferred by Rive.');

  svg = `${svg.replace(/\n{3,}/g, '\n\n').trim()}\n`;

  return {
    svg,
    metrics: {
      pathCount: (svg.match(/<path\b/gi) ?? []).length,
      groupCount: (svg.match(/<g\b/gi) ?? []).length,
      gradientCount: (svg.match(/<(?:linearGradient|radialGradient)\b/gi) ?? []).length,
      commandCount: countPathCommands(svg),
      expandedUseCount,
      unresolvedUseCount: unresolvedUse.length,
      dedupedIdCount: dedupRes.dedupedCount,
      warningCount: warnings.length,
    },
    warnings,
  };
}

export function parseSvgDimensions(svg) {
  const svgTag = /<svg\b([^>]*)>/i.exec(svg);
  if (!svgTag) return { x: 0, y: 0, w: 1024, h: 1024 };
  const attrs = svgTag[1];
  const vb = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  if (vb) {
    const nums = (vb[1] ?? vb[2] ?? '').trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      return { x: nums[0], y: nums[1], w: nums[2], h: nums[3] };
    }
  }
  const wM = /\bwidth\s*=\s*(?:"([0-9.]+)(?:px)?"|'([0-9.]+)(?:px)?')/i.exec(attrs);
  const hM = /\bheight\s*=\s*(?:"([0-9.]+)(?:px)?"|'([0-9.]+)(?:px)?')/i.exec(attrs);
  if (wM && hM) return { x: 0, y: 0, w: Number(wM[1] ?? wM[2]), h: Number(hM[1] ?? hM[2]) };
  return { x: 0, y: 0, w: 1024, h: 1024 };
}

function mulMat(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function parseTransform(attrText) {
  let mat = [1, 0, 0, 1, 0, 0];
  if (!attrText) return mat;
  for (const m of attrText.matchAll(/(translate|scale|rotate|matrix)\(([^)]*)\)/gi)) {
    const fn = m[1].toLowerCase();
    const nums = (m[2].match(/[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    if (fn === 'translate' && nums.length >= 1) {
      mat = mulMat(mat, [1, 0, 0, 1, nums[0], nums[1] ?? 0]);
    } else if (fn === 'scale' && nums.length >= 1) {
      mat = mulMat(mat, [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0]);
    } else if (fn === 'rotate' && nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length >= 3) {
        const [cx, cy] = [nums[1], nums[2]];
        mat = mulMat(mat, [1, 0, 0, 1, cx, cy]);
        mat = mulMat(mat, [cos, sin, -sin, cos, 0, 0]);
        mat = mulMat(mat, [1, 0, 0, 1, -cx, -cy]);
      } else {
        mat = mulMat(mat, [cos, sin, -sin, cos, 0, 0]);
      }
    } else if (fn === 'matrix' && nums.length >= 6) {
      mat = mulMat(mat, nums.slice(0, 6));
    }
  }
  return mat;
}

function updateBBoxFromPathD(d, bbox, mat) {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return;

  let idx = 0;
  let cmd = '';
  let curX = 0;
  let curY = 0;
  let subX = 0;
  let subY = 0;

  const pushPoint = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const [tx, ty] = applyMat(mat, x, y);
    bbox.minX = Math.min(bbox.minX, tx);
    bbox.minY = Math.min(bbox.minY, ty);
    bbox.maxX = Math.max(bbox.maxX, tx);
    bbox.maxY = Math.max(bbox.maxY, ty);
  };
  const nextNum = () => {
    if (idx >= tokens.length || /^[A-Za-z]$/.test(tokens[idx])) return null;
    return Number(tokens[idx++]);
  };

  while (idx < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[idx])) {
      cmd = tokens[idx++];
      if (cmd === 'Z' || cmd === 'z') {
        curX = subX;
        curY = subY;
        continue;
      }
    }
    const isRel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'M' || upper === 'L' || upper === 'T') {
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) { idx += 1; continue; }
      curX = isRel ? curX + x : x;
      curY = isRel ? curY + y : y;
      pushPoint(curX, curY);
      if (upper === 'M') {
        subX = curX;
        subY = curY;
        cmd = isRel ? 'l' : 'L';
      }
    } else if (upper === 'H') {
      const x = nextNum();
      if (x === null) { idx += 1; continue; }
      curX = isRel ? curX + x : x;
      pushPoint(curX, curY);
    } else if (upper === 'V') {
      const y = nextNum();
      if (y === null) { idx += 1; continue; }
      curY = isRel ? curY + y : y;
      pushPoint(curX, curY);
    } else if (upper === 'C') {
      const vals = [nextNum(), nextNum(), nextNum(), nextNum(), nextNum(), nextNum()];
      if (vals.some(v => v === null)) { idx += 1; continue; }
      pushPoint(isRel ? curX + vals[0] : vals[0], isRel ? curY + vals[1] : vals[1]);
      pushPoint(isRel ? curX + vals[2] : vals[2], isRel ? curY + vals[3] : vals[3]);
      curX = isRel ? curX + vals[4] : vals[4];
      curY = isRel ? curY + vals[5] : vals[5];
      pushPoint(curX, curY);
    } else if (upper === 'S' || upper === 'Q') {
      const vals = [nextNum(), nextNum(), nextNum(), nextNum()];
      if (vals.some(v => v === null)) { idx += 1; continue; }
      pushPoint(isRel ? curX + vals[0] : vals[0], isRel ? curY + vals[1] : vals[1]);
      curX = isRel ? curX + vals[2] : vals[2];
      curY = isRel ? curY + vals[3] : vals[3];
      pushPoint(curX, curY);
    } else if (upper === 'A') {
      const vals = [nextNum(), nextNum(), nextNum(), nextNum(), nextNum(), nextNum(), nextNum()];
      if (vals.some(v => v === null)) { idx += 1; continue; }
      curX = isRel ? curX + vals[5] : vals[5];
      curY = isRel ? curY + vals[6] : vals[6];
      pushPoint(curX, curY);
    } else {
      idx += 1;
    }
  }
}

function computeGroupSvgBBox(openTag, inner) {
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const addPoint = (mat, x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const [tx, ty] = applyMat(mat, x, y);
    bbox.minX = Math.min(bbox.minX, tx);
    bbox.minY = Math.min(bbox.minY, ty);
    bbox.maxX = Math.max(bbox.maxX, tx);
    bbox.maxY = Math.max(bbox.maxY, ty);
  };

  const rootTr = /\btransform\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(openTag);
  const stack = [parseTransform(rootTr?.[1] ?? rootTr?.[2] ?? '')];
  const tokRegex = /<\/?g\b[^>]*>|<(?:path|circle|ellipse|use)\b[^>]*>/gi;
  let m;

  while ((m = tokRegex.exec(inner)) !== null) {
    const tag = m[0];
    if (tag.startsWith('</g')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (tag.startsWith('<g')) {
      if (!tag.endsWith('/>')) {
        const tr = /\btransform\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
        const childMat = parseTransform(tr?.[1] ?? tr?.[2] ?? '');
        stack.push(mulMat(stack[stack.length - 1], childMat));
      }
      continue;
    }

    const parentMat = stack[stack.length - 1];
    const tr = /\btransform\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const elemMat = tr ? mulMat(parentMat, parseTransform(tr[1] ?? tr[2] ?? '')) : parentMat;

    if (/^<path\b/i.test(tag)) {
      const d = /\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      if (d) updateBBoxFromPathD(d[1] ?? d[2] ?? '', bbox, elemMat);
    } else if (/^<circle\b/i.test(tag)) {
      const cx = Number((/\bcx\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      const cy = Number((/\bcy\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      const r = Number((/\br\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      addPoint(elemMat, cx - r, cy - r);
      addPoint(elemMat, cx + r, cy + r);
    } else if (/^<ellipse\b/i.test(tag)) {
      const cx = Number((/\bcx\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      const cy = Number((/\bcy\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      const rx = Number((/\brx\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      const ry = Number((/\bry\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      addPoint(elemMat, cx - rx, cy - ry);
      addPoint(elemMat, cx + rx, cy + ry);
    } else if (/^<use\b/i.test(tag)) {
      const ux = Number((/\bx\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      const uy = Number((/\by\s*=\s*["']([^"']+)/.exec(tag)?.[1]) ?? 0);
      addPoint(elemMat, ux - 6, uy - 6);
      addPoint(elemMat, ux + 6, uy + 6);
    }
  }

  return Number.isFinite(bbox.minX) ? bbox : null;
}

function extractTopLevelGroups(body) {
  const groups = [];
  const tagRegex = /<\/?g\b[^>]*>/gi;
  let depth = 0;
  let currentStart = -1;
  let currentOpenTag = '';
  let match;

  while ((match = tagRegex.exec(body)) !== null) {
    const tag = match[0];
    const isClose = tag.startsWith('</');
    const isSelfClose = !isClose && tag.endsWith('/>');
    if (isClose) {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && currentStart !== -1) {
          groups.push({ openTag: currentOpenTag, inner: body.slice(currentStart, match.index) });
          currentStart = -1;
          currentOpenTag = '';
        }
      }
    } else if (isSelfClose) {
      if (depth === 0) groups.push({ openTag: tag, inner: '' });
    } else {
      if (depth === 0) {
        currentOpenTag = tag;
        currentStart = match.index + tag.length;
      }
      depth += 1;
    }
  }
  return groups;
}

function inferRoleAndPivot(id, box) {
  const [x, y, w, h] = box;
  const low = id.toLowerCase();
  if (low === 'background') return { role: 'background', pivot: [Math.round(x + w / 2), Math.round(y + h / 2)] };
  if (/back[-_]?hair/.test(low)) return { role: 'hair_back', pivot: [Math.round(x + w / 2), Math.round(y + h * 0.1)] };
  if (/front[-_]?hair|bangs/.test(low)) return { role: 'hair_front', pivot: [Math.round(x + w / 2), Math.round(y + h * 0.1)] };
  if (/hair[-_]?ornament|headdress|headband/.test(low)) return { role: 'headwear', pivot: [Math.round(x + w / 2), Math.round(y + h * 0.85)] };
  if (/face|head|eye/.test(low)) return { role: 'head_face', pivot: [Math.round(x + w / 2), Math.round(y + h * 0.9)] };
  if (/collar|choker|neck/.test(low)) return { role: 'neck_collar', pivot: [Math.round(x + w / 2), Math.round(y + h * 0.75)] };
  if (/bodice|torso|corset/.test(low)) return { role: 'torso', pivot: [Math.round(x + w / 2), Math.round(y + h * 0.5)] };
  if (/hand|arm|sleeve|cuff/.test(low)) return { role: 'arm_hand', pivot: [Math.round(x + w * 0.35), Math.round(y + h * 0.2)] };
  if (/fan|parasol|weapon|staff/.test(low)) return { role: 'prop', pivot: [Math.round(x + w * 0.55), Math.round(y + h * 0.78)] };
  if (/skirt|apron|dress/.test(low)) return { role: 'skirt_drapery', pivot: [Math.round(x + w / 2), Math.round(y + h * 0.08)] };
  if (/waist|belt|ornament|ribbon|watch|key|chain/.test(low)) return { role: 'ornament', pivot: [Math.round(x + w * 0.35), Math.round(y + h * 0.15)] };
  return { role: 'part', pivot: [Math.round(x + w / 2), Math.round(y + h / 2)] };
}

function intersectionArea(a, b) {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

export async function extractPartsPlan({ svgPath, refPath = null }) {
  const rawSvg = await readFile(resolve(svgPath), 'utf8');
  const normalizedSvg = normalizeSvgForRive(rawSvg, { expandUse: true }).svg;
  const viewBox = parseSvgDimensions(normalizedSvg);
  const refSize = refPath ? await getImageSize(refPath) : { width: viewBox.w, height: viewBox.h };

  let body = normalizedSvg.replace(/<defs\b[\s\S]*?<\/defs>/gi, '');
  const rootMatch = /<svg\b[^>]*>/i.exec(body);
  if (rootMatch) body = body.slice(rootMatch.index + rootMatch[0].length);
  body = body.replace(/<\/svg\s*>\s*$/i, '');

  const rawGroups = extractTopLevelGroups(body);
  const parts = [];

  rawGroups.forEach((grp, idx) => {
    const idMatch = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(grp.openTag);
    const id = (idMatch?.[1] ?? idMatch?.[2] ?? '').trim() || `layer_${idx}`;
    const svgBBox = computeGroupSvgBBox(grp.openTag, grp.inner);
    if (!svgBBox) return;

    const clamp = (val, lo, hi) => Math.max(lo, Math.min(hi, val));
    const px0 = clamp(Math.floor(((svgBBox.minX - viewBox.x) / viewBox.w) * refSize.width), 0, refSize.width);
    const py0 = clamp(Math.floor(((svgBBox.minY - viewBox.y) / viewBox.h) * refSize.height), 0, refSize.height);
    const px1 = clamp(Math.ceil(((svgBBox.maxX - viewBox.x) / viewBox.w) * refSize.width), 0, refSize.width);
    const py1 = clamp(Math.ceil(((svgBBox.maxY - viewBox.y) / viewBox.h) * refSize.height), 0, refSize.height);

    const box = [px0, py0, Math.max(1, px1 - px0), Math.max(1, py1 - py0)];
    const { role, pivot } = inferRoleAndPivot(id, box);
    const pathCount = (grp.inner.match(/<(?:path|circle|ellipse|use)\b/gi) ?? []).length;

    parts.push({
      id,
      zIndex: idx,
      role,
      box,
      pivot,
      pathCount,
      occludedBy: [],
      needsHiddenRedraw: false,
      editPrompt: '',
    });
  });

  for (let i = 0; i < parts.length; i += 1) {
    const current = parts[i];
    if (current.role === 'background') continue;
    const area = Math.max(1, current.box[2] * current.box[3]);
    for (let j = i + 1; j < parts.length; j += 1) {
      const upper = parts[j];
      if (upper.role === 'background') continue;
      const overlap = intersectionArea(current.box, upper.box);
      if (overlap / area >= 0.05) current.occludedBy.push(upper.id);
    }
    current.needsHiddenRedraw = current.occludedBy.length > 0;
    current.editPrompt = current.needsHiddenRedraw
      ? `Isolate only the "${current.id}" (${current.role}) layer from the reference illustration on a pure solid white (#FFFFFF) background at identical scale and position, preserving the exact original line art, colors, and shading while naturally completing occluded areas behind ${current.occludedBy.join(', ')} for independent Rive rigging.`
      : `Isolate only the "${current.id}" (${current.role}) layer from the reference illustration on a pure solid white (#FFFFFF) background at identical scale and position for Rive vectorization.`;
  }

  return {
    sourceSvg: resolve(svgPath),
    referenceImage: refPath ? resolve(refPath) : null,
    viewBox,
    refSize,
    totalParts: parts.length,
    occludedPartsCount: parts.filter(p => p.needsHiddenRedraw).length,
    parts,
  };
}

function sanitizeIdPrefix(id) {
  return String(id).replace(/[^A-Za-z0-9_-]/g, '_');
}

function isNearWhiteHex(color) {
  const c = color.trim().toLowerCase();
  if (c === 'white') return true;
  if (/^#[0-9a-f]{3}$/.test(c)) {
    const r = parseInt(c[1] + c[1], 16);
    const g = parseInt(c[2] + c[2], 16);
    const b = parseInt(c[3] + c[3], 16);
    return r >= 250 && g >= 250 && b >= 250;
  }
  if (/^#[0-9a-f]{6}$/.test(c)) {
    const r = parseInt(c.slice(1, 3), 16);
    const g = parseInt(c.slice(3, 5), 16);
    const b = parseInt(c.slice(5, 7), 16);
    return r >= 250 && g >= 250 && b >= 250;
  }
  return false;
}

function stripFullCanvasWhiteBg(body, dims) {
  let cleaned = body.replace(/<rect\b([^>]*)\/?>(?:<\/rect>)?/gi, (full, attrs) => {
    const fill = /\bfill\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)?.[1] ?? '';
    if (!isNearWhiteHex(fill)) return full;
    const w = Number(/\bwidth\s*=\s*(?:"([0-9.]+)|'([0-9.]+))/i.exec(attrs)?.[1] ?? 0);
    const h = Number(/\bheight\s*=\s*(?:"([0-9.]+)|'([0-9.]+))/i.exec(attrs)?.[1] ?? 0);
    if (w >= dims.w * 0.95 && h >= dims.h * 0.95) return '';
    return full;
  });

  cleaned = cleaned.replace(/<path\b([^>]*?)\/?>(?:<\/path>)?/gi, (full, attrs) => {
    const fill = /\bfill\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)?.[1] ?? '';
    if (!isNearWhiteHex(fill)) return full;
    const d = /\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)?.[1] ?? '';
    const nums = (d.match(/[-+]?(?:\d*\.\d+|\d+)/g) ?? []).map(Number);
    if (nums.length < 4 || nums.length > 16) return full;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      minX = Math.min(minX, nums[i]);
      maxX = Math.max(maxX, nums[i]);
      minY = Math.min(minY, nums[i + 1]);
      maxY = Math.max(maxY, nums[i + 1]);
    }
    if (minX <= dims.x + 2 && minY <= dims.y + 2 && maxX >= dims.x + dims.w - 2 && maxY >= dims.y + dims.h - 2) {
      return '';
    }
    return full;
  });

  return cleaned;
}

function namespacePartSvg(rawSvg, partId, dropWhiteBackground) {
  const normalized = normalizeSvgForRive(rawSvg, { expandUse: true }).svg;
  const dims = parseSvgDimensions(normalized);
  const prefix = `${sanitizeIdPrefix(partId)}__`;

  const localIds = new Set();
  for (const m of normalized.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const idVal = m[1] ?? m[2];
    if (idVal) localIds.add(idVal);
  }

  let scoped = normalized;
  if (localIds.size > 0) {
    scoped = scoped.replace(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi, (full, dVal, sVal) => {
      const val = dVal ?? sVal;
      return localIds.has(val) ? `id="${prefix}${val}"` : full;
    });
    scoped = scoped.replace(/url\(\s*#([^)\s]+)\s*\)/gi, (full, ref) => {
      return localIds.has(ref) ? `url(#${prefix}${ref})` : full;
    });
    scoped = scoped.replace(/\b((?:xlink:)?href)\s*=\s*(?:"#([^"]+)"|'#([^']+)')/gi, (full, attr, dRef, sRef) => {
      const ref = dRef ?? sRef;
      return localIds.has(ref) ? `${attr}="#${prefix}${ref}"` : full;
    });
  }

  const defsChunks = [];
  scoped = scoped.replace(/<defs\b[^>]*>([\s\S]*?)<\/defs>/gi, (_full, inner) => {
    const trimmed = inner.trim();
    if (trimmed) defsChunks.push(trimmed);
    return '';
  });

  let body = scoped
    .replace(/<\?xml[^>]*\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[\s\S]*?<svg\b[^>]*>/i, '')
    .replace(/<\/svg\s*>\s*$/i, '')
    .trim();

  if (dropWhiteBackground) {
    body = stripFullCanvasWhiteBg(body, dims);
  }

  return { defs: defsChunks, body: body.trim(), dims };
}

export async function assembleRiveSvg({ manifestPath = null, manifest: manifestObj = null, outputPath }) {
  const manifest = manifestObj ?? JSON.parse((await readFile(resolve(manifestPath), 'utf8')).replace(/^\uFEFF/, ''));
  const width = Number(manifest.width) || 1024;
  const height = Number(manifest.height) || 1024;
  const viewBox = manifest.viewBox || `0 0 ${width} ${height}`;
  const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
  const baseDir = manifestPath ? dirname(resolve(manifestPath)) : process.cwd();

  const allDefs = [];
  const layerBlocks = [];
  const partSummaries = [];

  for (const part of parts) {
    const svgFullPath = resolve(baseDir, part.svgPath);
    const rawPartSvg = await readFile(svgFullPath, 'utf8');
    const dropWhite = part.dropWhiteBackground !== false;
    const processed = namespacePartSvg(rawPartSvg, part.id, dropWhite);
    allDefs.push(...processed.defs);

    const attrs = [`id="${sanitizeIdPrefix(part.id)}"`];
    if (part.role) attrs.push(`data-rive-role="${String(part.role).replace(/"/g, '&quot;')}"`);
    if (Array.isArray(part.pivot) && part.pivot.length === 2) {
      attrs.push(`data-rive-pivot="${Math.round(part.pivot[0])},${Math.round(part.pivot[1])}"`);
    }

    const ox = Number(part.offsetX || 0);
    const oy = Number(part.offsetY || 0);
    let sx = 1;
    let sy = 1;

    if (Number.isFinite(part.scale) && part.scale > 0) {
      sx = part.scale;
      sy = part.scale;
    } else if (Number.isFinite(part.targetWidth) && part.targetWidth > 0 && processed.dims.w > 0) {
      sx = part.targetWidth / processed.dims.w;
      sy = Number.isFinite(part.targetHeight) && part.targetHeight > 0
        ? part.targetHeight / processed.dims.h
        : sx;
    } else if (
      ox === 0 &&
      oy === 0 &&
      (processed.dims.w !== width || processed.dims.h !== height) &&
      Math.abs((processed.dims.w / processed.dims.h) - (width / height)) < 0.02
    ) {
      sx = width / processed.dims.w;
      sy = height / processed.dims.h;
    }

    const transforms = [];
    if (ox !== 0 || oy !== 0) transforms.push(`translate(${ox} ${oy})`);
    if (Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6) {
      transforms.push(Math.abs(sx - sy) < 1e-6 ? `scale(${Number(sx.toFixed(6))})` : `scale(${Number(sx.toFixed(6))} ${Number(sy.toFixed(6))})`);
    }
    if (transforms.length > 0) attrs.push(`transform="${transforms.join(' ')}"`);

    const partPaths = (processed.body.match(/<path\b/gi) ?? []).length;
    partSummaries.push({
      id: part.id,
      role: part.role ?? 'part',
      offsetX: ox,
      offsetY: oy,
      scaleX: Number(sx.toFixed(4)),
      scaleY: Number(sy.toFixed(4)),
      pathCount: partPaths,
    });
    layerBlocks.push(`  <g ${attrs.join(' ')}>\n${processed.body}\n  </g>`);
  }

  const defsBlock = allDefs.length > 0 ? `  <defs>\n${allDefs.join('\n')}\n  </defs>\n` : '';
  const combinedRaw = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">\n${defsBlock}${layerBlocks.join('\n')}\n</svg>\n`;

  const { svg: finalSvg, metrics, warnings } = normalizeSvgForRive(combinedRaw, { expandUse: true });
  const resolvedOut = resolve(outputPath);
  await mkdir(dirname(resolvedOut), { recursive: true });
  await writeFile(resolvedOut, finalSvg, 'utf8');

  return {
    outputPath: resolvedOut,
    width,
    height,
    viewBox,
    parts: partSummaries,
    metrics,
    warnings,
  };
}
