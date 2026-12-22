import { cite, DOCS } from '../_messages.mjs';
import {
  coreSrcSegments,
  ENGINE_ZONES,
  EXCLUDED_TOP_DIRS,
  filename,
  LAYER_DIRS,
} from '../_layout.mjs';

function resolveRelativeSegments(fileSegments, spec) {
  const stack = fileSegments.slice(0, -1);
  for (const part of spec.split('/')) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..') {
      if (stack.length === 0) {
        return null;
      }
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.length > 0 ? stack : null;
}

function moduleRootOf(segments) {
  const [domain, ...rest] = segments;
  if (!domain || ENGINE_ZONES.has(domain) || EXCLUDED_TOP_DIRS.has(domain)) {
    return null;
  }
  if (rest.length <= 1 || LAYER_DIRS.has(rest[0])) {
    return [domain];
  }
  return [domain, rest[0]];
}

function checkRelativeZoneEscape(context, segments, domain, mRoot, node, source) {
  if (!source || !source.startsWith('.')) {
    return;
  }
  const targetSegments = resolveRelativeSegments(segments, source);
  if (!targetSegments) {
    return;
  }
  const targetDomain = targetSegments[0];

  if (targetDomain !== domain) {
    if (EXCLUDED_TOP_DIRS.has(targetDomain)) {
      return;
    }
    context.report({
      node,
      message: cite(
        `'${source}' escapes packages/core/src/${domain} into ${targetDomain}. Import from the ` +
          `package's own public subpath (eg @openora/core/${targetDomain}) instead of a relative path.`,
        DOCS.moduleStructure,
      ),
    });
    return;
  }

  if (mRoot.length === 1) {
    return;
  }
  const tRoot = moduleRootOf(targetSegments) ?? [domain];
  if (tRoot.join('/') === mRoot.join('/')) {
    return;
  }

  const targetRest = targetSegments.slice(1);
  if (LAYER_DIRS.has(targetRest[0])) {
    return;
  }
  if (targetRest.length === 1 && targetRest[0].includes('.')) {
    return;
  }

  const targetSlice = `${domain}/${targetRest[0]}`;
  context.report({
    node,
    message: cite(
      `'${source}' escapes the packages/core/src/${mRoot.join('/')} module into the sibling ` +
        `slice packages/core/src/${targetSlice}. Import from that slice's public subpath ` +
        `(eg @openora/core/${domain}/schema/${targetRest[0]}) instead of a relative path.`,
      DOCS.moduleStructure,
    ),
  });
}

export const noRelativeZoneEscape = {
  create(context) {
    const segments = coreSrcSegments(filename(context));
    if (!segments || segments.length < 2) {
      return {};
    }
    const [domain] = segments;
    if (EXCLUDED_TOP_DIRS.has(domain) || domain === 'scripts') {
      return {};
    }
    const mRoot = ENGINE_ZONES.has(domain) ? [domain] : moduleRootOf(segments);
    if (!mRoot) {
      return {};
    }
    const visit = (node) =>
      checkRelativeZoneEscape(context, segments, domain, mRoot, node, node.source?.value);
    return {
      ImportDeclaration: visit,
      ExportNamedDeclaration: visit,
      ExportAllDeclaration: visit,
    };
  },
};
