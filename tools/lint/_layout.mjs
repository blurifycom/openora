export function filename(context) {
  return (context.filename ?? context.getFilename?.() ?? '').replace(/\\/g, '/');
}

export function isTestFile(file) {
  return /\.(test|spec)\.ts$/.test(file) || file.includes('/__tests__/');
}

export const ENGINE_ZONES = new Set(['contracts', 'server', 'react', 'scripts']);
export const EXCLUDED_TOP_DIRS = new Set(['common', 'testing']);

export const LAYER_DIRS = new Set([
  'schema',
  'contract',
  'service',
  'router',
  'adapters',
  'react',
  'drizzle',
  '__tests__',
  'seed',
  'moderation',
  'shared',
  'wiring',
]);

const MAX_GROUP_DEPTH = 1;

export function coreSrcSegments(file) {
  const match = file.match(/packages\/core\/src\/(.+)$/);
  return match ? match[1].split('/') : null;
}

export function placeInLayer(file) {
  const segments = coreSrcSegments(file);
  if (!segments || ENGINE_ZONES.has(segments[0]) || EXCLUDED_TOP_DIRS.has(segments[0])) {
    return null;
  }
  const layerIndex = [1, 2].find(
    (index) => segments.length > index + 1 && LAYER_DIRS.has(segments[index]),
  );
  if (layerIndex === undefined) {
    return null;
  }
  const folders = segments.slice(layerIndex + 1, -1);
  const isInTestFolder = folders.at(-1) === '__tests__';
  return {
    module: segments.slice(0, layerIndex).join('/'),
    layer: segments[layerIndex],
    groups: isInTestFolder ? folders.slice(0, -1) : folders,
    isInTestFolder,
    base: segments.at(-1),
  };
}

export const nestsTooDeep = ({ layer, groups }) =>
  layer !== 'drizzle' && groups.length > MAX_GROUP_DEPTH;

export const FUNCTION_NODE_TYPES = new Set([
  'FunctionExpression',
  'ArrowFunctionExpression',
  'FunctionDeclaration',
]);
