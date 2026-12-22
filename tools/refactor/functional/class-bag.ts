import ts from 'typescript';
import { DEPS } from '../class-shape.js';
import { type ClassModel, isPromoted, isPublic, isThis, refusal } from './class-model.js';
import { hasComment, isNamed, someNode } from './proposal.js';

export type Bag = {
  types: string[];
  depsType: string;
  parameters: string;
  body: string[];
  name: string;
  argumentNames?: string[];
  isFlat: boolean;
};

type Slot = { field: string; value: string; isMirror: boolean };
type Step = { slot: Slot } | { statement: string };
export type Render = (node: ts.Node) => string;

const typed = ({ fields }: ClassModel, names: ReadonlySet<string>) =>
  fields
    .filter((field) => names.has(field.name))
    .map((field) => `${field.name}${field.isOptional ? '?' : ''}: ${field.type};`)
    .join('\n');

const objectType = (name: string, members: string) => `type ${name} = {\n${members}\n};`;

const initializedFields = ({ declaration }: ClassModel) =>
  declaration.members.filter(ts.isPropertyDeclaration).filter((field) => field.initializer);

function assignedField(statement: ts.Statement) {
  const assignment = ts.isExpressionStatement(statement) ? statement.expression : undefined;
  const isAssignment =
    assignment &&
    ts.isBinaryExpression(assignment) &&
    assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(assignment.left) &&
    isThis(assignment.left.expression);
  return isAssignment && ts.isPropertyAccessExpression(assignment.left)
    ? { field: assignment.left.name.text, value: assignment.right }
    : undefined;
}

function copiesOneToOne(model: ClassModel, parameter: ts.ParameterDeclaration) {
  const statements = [...(model.ctor?.body?.statements ?? [])];
  const isBound = (field: string) =>
    ts.isObjectBindingPattern(parameter.name) &&
    parameter.name.elements.some(
      (element) =>
        !element.initializer && !element.propertyName && element.name.getText() === field,
    );
  const isPlain =
    !ts.isObjectBindingPattern(parameter.name) ||
    parameter.name.elements.length === statements.length;
  const copied = statements.map((statement) => {
    const found = assignedField(statement);
    const text = found?.value.getText();
    const isCopy =
      found && (text === `${parameter.name.getText()}.${found.field}` || isBound(found.field));
    return isCopy && (text === found.field || !isBound(found.field)) ? found.field : undefined;
  });
  return (
    isPlain &&
    copied.every(Boolean) &&
    new Set(copied).size === model.fields.length &&
    copied.length === model.fields.length
  );
}

function passedThrough(model: ClassModel): Bag | undefined {
  const { ctor, depsType, fields } = model;
  const [only, ...others] = ctor?.parameters ?? [];
  const isPlain = only?.type && !only.initializer && !only.questionToken;
  if (!only?.type || !isPlain || others.length > 0 || initializedFields(model).length > 0) {
    return undefined;
  }
  const isFlat =
    isPromoted(only) &&
    only.name.getText() === DEPS &&
    fields.length === 1 &&
    (ctor?.body?.statements.length ?? 0) === 0;
  if (!isFlat && (isPromoted(only) || !copiesOneToOne(model, only))) {
    return undefined;
  }
  const isReference = ts.isTypeReferenceNode(only.type);
  const type = isReference ? only.type.getText() : depsType;
  const types = isReference ? [] : [`type ${depsType} = ${only.type.getText()};`];
  return { types, depsType: type, parameters: `${DEPS}: ${type}`, body: [], name: DEPS, isFlat };
}

function flattened(model: ClassModel, render: Render): Bag | undefined {
  const { checker, ctor, depsType, fields } = model;
  const [only, ...others] = ctor?.parameters ?? [];
  const isFlat =
    only?.type &&
    others.length === 0 &&
    isPromoted(only) &&
    only.name.getText() === DEPS &&
    !only.initializer &&
    ts.isTypeReferenceNode(only.type) &&
    (ctor?.body?.statements.length ?? 0) === 0;
  if (!isFlat || !only.type) {
    return undefined;
  }
  const own = initializedFields(model);
  const keys = checker.getTypeAtLocation(only);
  if (
    own.length !== fields.length - 1 ||
    own.some((field) => keys.getProperty(field.name.getText()))
  ) {
    throw refusal('its own fields clash with the names in deps');
  }
  const names = new Set(own.map((field) => field.name.getText()));
  const values = own.map((field) => slotText(slotOf(field, render)));
  const type = only.type.getText();
  return {
    types: [`type ${depsType} = ${type} & {\n${typed(model, names)}\n};`],
    depsType,
    parameters: `${DEPS}: ${type}`,
    body: [`const resolved: ${depsType} = { ...${DEPS}, ${values.join(', ')} };`],
    name: 'resolved',
    isFlat: true,
  };
}

const slotOf = (field: ts.PropertyDeclaration, render: Render): Slot => ({
  field: field.name.getText(),
  value: field.initializer ? render(field.initializer) : 'undefined',
  isMirror: false,
});

const slotText = ({ field, value }: Slot) => (field === value ? field : `${field}: ${value}`);

function named(model: ClassModel, render: Render): Bag | undefined {
  const { ctor, depsType, fields, name } = model;
  const parameters = [...(ctor?.parameters ?? [])];
  const isPlain =
    parameters.length > 0 &&
    parameters.every((node) => isPromoted(node) && node.name.getText() !== DEPS) &&
    (ctor?.body?.statements.length ?? 0) === 0;
  if (!isPlain) {
    return undefined;
  }
  const own = initializedFields(model);
  if (own.length !== fields.length - parameters.length) {
    throw refusal('a field is never set in the constructor');
  }
  const argumentNames = parameters.map((node) => node.name.getText());
  const all = new Set(fields.map((field) => field.name));
  const defaulted = parameters.filter((node) => node.initializer);
  if (own.length === 0 && defaulted.length === 0) {
    const types = [objectType(depsType, typed(model, all))];
    const bag = { types, depsType, parameters: `${DEPS}: ${depsType}`, body: [], name: DEPS };
    return { ...bag, argumentNames, isFlat: false };
  }
  const isDefaulted = new Set(defaulted.map((node) => node.name.getText()));
  const options = fields
    .filter((field) => argumentNames.includes(field.name))
    .map((field) => {
      const isOptional = field.isOptional || isDefaulted.has(field.name);
      return `${field.name}${isOptional ? '?' : ''}: ${field.type};`;
    });
  const settled = new Set([...isDefaulted, ...own.map((field) => field.name.getText())]);
  const bound = parameters.map((node) =>
    node.initializer ? `${node.name.getText()} = ${render(node.initializer)}` : node.name.getText(),
  );
  const values = [...argumentNames, ...own.map((field) => slotText(slotOf(field, render)))];
  return {
    types: [
      objectType(`${name}Options`, options.join('\n')),
      `type ${depsType} = ${name}Options & {\n${typed(model, settled)}\n};`,
    ],
    depsType,
    parameters: `{ ${bound.join(', ')} }: ${name}Options`,
    body: [`const ${DEPS}: ${depsType} = { ${values.join(', ')} };`],
    name: DEPS,
    argumentNames,
    isFlat: false,
  };
}

function stepsOf(model: ClassModel, render: Render): Step[] {
  const statements = [...(model.ctor?.body?.statements ?? [])];
  const hasHiddenWrite = (node: ts.Node) => someNode(node, isThisWrite);
  return [
    ...initializedFields(model).map((field) => ({ slot: slotOf(field, render) })),
    ...statements.map((statement): Step => {
      const found = assignedField(statement);
      if (!found) {
        if (hasHiddenWrite(statement)) {
          throw refusal('the constructor sets a field inside a branch');
        }
        return { statement: render(statement) };
      }
      const value = render(found.value);
      return { slot: { field: found.field, value, isMirror: value === found.field } };
    }),
  ];
}

const isThisWrite = (node: ts.Node) =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
  node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
  ts.isPropertyAccessExpression(node.left) &&
  isThis(node.left.expression);

function assertNoCapture(model: ClassModel, slots: readonly Slot[]) {
  const { ctor } = model;
  const clash = slots
    .filter((slot) => !slot.isMirror)
    .find(({ field }) => ctor && someNode(ctor, isNamed(field)));
  if (clash) {
    throw refusal(`the constructor already uses the name ${clash.field}`);
  }
}

function built(model: ClassModel, render: Render): Bag {
  const { ctor, depsType, fields, file } = model;
  const parameters = [...(ctor?.parameters ?? [])];
  const steps = stepsOf(model, render);
  const slots = steps.flatMap((step) => ('slot' in step ? [step.slot] : []));
  const promoted = parameters.filter(isPromoted).map((node) => node.name.getText());
  const set = new Set([...promoted, ...slots.map((slot) => slot.field)]);
  const isComplete = fields.every((field) => field.isOptional || set.has(field.name));
  if (!isComplete || set.size !== promoted.length + slots.length) {
    throw refusal('a field is set twice or never in the constructor');
  }
  const firstSlot = steps.findIndex((step) => 'slot' in step);
  const isOrdered = !steps.slice(firstSlot).some((step) => 'statement' in step);
  const reads = ctor && someNode(ctor, (node) => isThis(node) && !isAssignmentTarget(node));
  const isInline = !reads && (firstSlot === -1 || isOrdered);
  if (!isInline) {
    assertNoCapture(model, slots);
  }
  const name = parameters.some((node) => isBoundIn(node, DEPS)) ? 'resolved' : DEPS;
  const lines = steps.flatMap((step) => {
    if ('statement' in step) {
      return [step.statement];
    }
    return isInline || step.slot.isMirror ? [] : [`const ${step.slot.field} = ${step.slot.value};`];
  });
  const values = [...promoted, ...slots.map((slot) => (isInline ? slotText(slot) : slot.field))];
  return {
    types: [objectType(depsType, typed(model, new Set(fields.map((field) => field.name))))],
    depsType,
    parameters: parameters
      .map((node) => {
        const start = ts.getModifiers(node)?.at(-1)?.end ?? node.getStart(file);
        return file.text.slice(start, node.end).trim();
      })
      .join(', '),
    body: [...lines, `const ${name}: ${depsType} = { ${values.join(', ')} };`],
    name,
    isFlat: false,
  };
}

const isBoundIn = (node: ts.ParameterDeclaration, name: string) =>
  someNode(node.name, isNamed(name));

const isAssignmentTarget = (node: ts.Node) =>
  ts.isPropertyAccessExpression(node.parent) &&
  ts.isBinaryExpression(node.parent.parent) &&
  node.parent.parent.left === node.parent;

export function bagOf(model: ClassModel, render: Render, isFreshArgument: boolean): Bag {
  const { ctor, fields, file, methods } = model;
  if (initializedFields(model).some((field) => someNode(field, isThis))) {
    throw refusal('a field initializer reads this');
  }
  if (ctor?.body && hasComment(file, ctor.body.getStart(file), ctor.body.end)) {
    throw refusal('a comment in the constructor would be lost');
  }
  const callsItself =
    ctor &&
    someNode(
      ctor,
      (node) =>
        isThis(node) &&
        ts.isPropertyAccessExpression(node.parent) &&
        methods.has(node.parent.name.text),
    );
  if (callsItself) {
    throw refusal('the constructor calls its own methods');
  }
  if (fields.length === 0) {
    const empty = { types: [], depsType: '', parameters: '', body: [], name: '', isFlat: false };
    return ctor && ctor.parameters.length > 0 ? built(model, render) : empty;
  }
  const through = passedThrough(model);
  if (through && (through.isFlat || isFreshArgument)) {
    return through;
  }
  const flat = flattened(model, render);
  if (flat && !isFreshArgument) {
    throw refusal('a caller keeps the deps object it passes');
  }
  return flat ?? named(model, render) ?? built(model, render);
}

export function publicFields({ ctor, declaration }: ClassModel) {
  const nodes = [
    ...(ctor?.parameters ?? []).filter(isPromoted),
    ...declaration.members.filter(ts.isPropertyDeclaration),
  ].filter(isPublic);
  const isReadonly = (node: ts.ParameterDeclaration | ts.PropertyDeclaration) =>
    (ts.getModifiers(node) ?? []).some((item) => item.kind === ts.SyntaxKind.ReadonlyKeyword);
  if (!nodes.every(isReadonly)) {
    throw refusal('it has a public field that is not readonly');
  }
  return nodes.map((node) => node.name.getText());
}
