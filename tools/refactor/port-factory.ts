import ts from 'typescript';
import { type ClassPlan, DEPS, type Shape, membersOf } from './class-shape.js';

type PublicMember = { name: string; value: string; type: string };

const isPublic = (node: ts.Node) =>
  !ts.canHaveModifiers(node) ||
  !(ts.getModifiers(node) ?? []).some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword);

function parameterOf(node: ts.ParameterDeclaration, file: ts.SourceFile) {
  const written = node.name.getText(file);
  const name = ts.isIdentifier(node.name) && written !== DEPS ? written : 'input';
  return { name, text: `${name}${file.text.slice(node.name.end, node.end)}` };
}

function depsValue({ construction }: Shape, names: string[]) {
  if (construction.kind === 'factory') {
    return `${construction.name}(${names.join(', ')})`;
  }
  return construction.kind === 'object' ? names.join('') : `{ ${names.join(', ')} }`;
}

function publicMembers(shape: Shape, plan: ClassPlan): PublicMember[] {
  const { checker, declaration, file, needsDeps } = shape;
  const { fields, methods } = membersOf(declaration, file);
  const typeOf = (node: ts.Node) =>
    checker.typeToString(checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.NoTruncation);
  const values = fields.filter(isPublic).map((node) => {
    const name = node.name.getText(file);
    return { name, value: `${DEPS}.${name}`, type: typeOf(node) };
  });
  const functions = methods.filter(isPublic).map((node) => {
    const name = node.name.getText(file);
    const target = plan.rename?.[name] ?? name;
    const args = node.parameters.length === 0 ? '' : '...args';
    const call = `(${args}) => ${target}(${[DEPS, args].filter(Boolean).join(', ')})`;
    return needsDeps.has(name)
      ? { name, value: call, type: typeOf(node) }
      : { name, value: target, type: `typeof ${target}` };
  });
  return [...values, ...functions];
}

function implementedType(
  type: ts.ExpressionWithTypeArguments,
  { checker, file }: Shape,
  own: ReadonlySet<string>,
) {
  const text = type.getText(file);
  const declared = checker.getTypeAtLocation(type).getProperties();
  const optional = declared.filter(({ flags }) => flags & ts.SymbolFlags.Optional);
  const present = optional.filter(({ name }) => own.has(name)).map(({ name }) => `'${name}'`);
  const isFull = present.length > 0 && present.length === optional.length;
  const narrowed = `${text} & Required<Pick<${text}, ${present.join(' | ')}>>`;
  return {
    names: declared.map(({ name }) => name),
    text: isFull ? `Required<${text}>` : present.length > 0 ? narrowed : text,
  };
}

function returnType(shape: Shape, members: PublicMember[]) {
  const own = new Set(members.map(({ name }) => name));
  const implemented = (shape.declaration.heritageClauses ?? [])
    .flatMap((clause) => [...clause.types])
    .map((type) => implementedType(type, shape, own));
  const declared = new Set(implemented.flatMap(({ names }) => names));
  const added = members
    .filter(({ name }) => !declared.has(name))
    .map(({ name, type }) => `${name}: ${type}`);
  return [
    ...implemented.map(({ text }) => text),
    ...(added.length > 0 ? [`{ ${added.join('; ')} }`] : []),
  ].join(' & ');
}

export function portFactoryText(shape: Shape, plan: ClassPlan) {
  const { ctor } = membersOf(shape.declaration, shape.file);
  const parameters = (ctor?.parameters ?? []).map((node) => parameterOf(node, shape.file));
  const members = publicMembers(shape, plan);
  const value = depsValue(
    shape,
    parameters.map(({ name }) => name),
  );
  const bound = members.map(({ name, value: item }) => (name === item ? name : `${name}: ${item}`));
  const signature = `${plan.port}(${parameters.map(({ text }) => text).join(', ')})`;
  return `export function ${signature}: ${returnType(shape, members)} {
const ${DEPS}: ${plan.deps} = ${value};
return { ${bound.join(', ')} };
}`;
}
