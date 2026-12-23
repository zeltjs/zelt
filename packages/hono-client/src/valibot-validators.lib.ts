import type {
  CallExpression,
  Declaration,
  Expression,
  Identifier,
  Node,
  ObjectLiteralExpression,
  Program,
  VariableDeclaration,
} from 'typescript';

type Compiler = { readonly ts: typeof import('typescript'); readonly program: Program };
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const failure = (node: Node, reason: string): Result<never> => {
  const file = node.getSourceFile();
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart());
  return { ok: false, error: `${file.fileName}:${line + 1}:${character + 1}: ${reason}` };
};

const importedName = (
  { ts, program }: Compiler,
  expr: Expression,
  from: string,
): string | undefined => {
  const checker = program.getTypeChecker();
  const binding = ts.isPropertyAccessExpression(expr) ? expr.expression : expr;
  if (!ts.isIdentifier(binding)) return undefined;
  const decl = checker.getSymbolAtLocation(binding)?.declarations?.[0];
  if (!decl) return undefined;
  if (!isImportFrom(ts, decl, from)) return undefined;
  return bindingName(ts, decl, expr);
};

const isImportFrom = (ts: Compiler['ts'], decl: Declaration, from: string): boolean => {
  const statement = ts.findAncestor(decl, ts.isImportDeclaration);
  return (
    !!statement &&
    ts.isStringLiteral(statement.moduleSpecifier) &&
    statement.moduleSpecifier.text === from
  );
};

const bindingName = (
  ts: Compiler['ts'],
  decl: Declaration,
  expr: Expression,
): string | undefined => {
  if (ts.isNamespaceImport(decl) && ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isImportSpecifier(decl) && ts.isIdentifier(expr))
    return (decl.propertyName ?? decl.name).text;
  return undefined;
};

export const requestSchemas = (
  compiler: Compiler,
  declaration: import('typescript').ClassDeclaration,
  routes: readonly { readonly methodName: string }[],
): Result<Identifier[]> => {
  const schemas: Identifier[] = [];
  const methods = declaration.members.filter(compiler.ts.isMethodDeclaration);
  for (const { methodName } of routes) {
    const method = methods.find((member) => member.body && member.name.getText() === methodName);
    if (!method) return failure(declaration, `Cannot locate method ${methodName}`);
    const result = methodSchemas(compiler, method);
    if (!result.ok) return result;
    schemas.push(...result.value);
  }
  return { ok: true, value: schemas };
};

const methodSchemas = (
  compiler: Compiler,
  method: import('typescript').MethodDeclaration,
): Result<Identifier[]> => {
  const { ts } = compiler;
  const schemas: Identifier[] = [];
  for (const { initializer } of method.parameters) {
    if (
      !initializer ||
      !ts.isCallExpression(initializer) ||
      importedName(compiler, initializer.expression, '@zeltjs/core') !== 'request'
    )
      continue;
    const arg = initializer.arguments[0];
    if (!arg) continue;
    if (!ts.isIdentifier(arg)) return failure(arg, 'Use a named const for the request schema');
    schemas.push(arg);
  }
  return { ok: true, value: schemas };
};

type State = Compiler & {
  definitions: Map<VariableDeclaration, string>;
  active: Set<VariableDeclaration>;
  lines: string[];
};

const projectConst = ({ ts, program }: Compiler, decl: Declaration | undefined) => {
  if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer)
    return undefined;
  if (!isModuleConst(ts, decl) || program.isSourceFileFromExternalLibrary(decl.getSourceFile()))
    return undefined;
  return { decl, initializer: decl.initializer };
};

const isModuleConst = (ts: Compiler['ts'], decl: VariableDeclaration): boolean =>
  ts.isVariableDeclarationList(decl.parent) &&
  !!(decl.parent.flags & ts.NodeFlags.Const) &&
  ts.isVariableStatement(decl.parent.parent) &&
  ts.isSourceFile(decl.parent.parent.parent);

const resolveConst = (state: State, id: Identifier) => {
  const { ts, program } = state;
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(id);
  const target =
    symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
  return projectConst(state, target?.valueDeclaration);
};

const reference = (state: State, id: Identifier): Result<string> => {
  const { definitions, active, lines } = state;
  const source = resolveConst(state, id);
  if (!source) return failure(id, `Expected a project-level const for ${id.text}`);
  const { decl, initializer } = source;
  const existing = definitions.get(decl);
  if (existing) return { ok: true, value: existing };
  if (active.has(decl)) return failure(id, `Circular reference to ${id.text}`);
  active.add(decl);
  const result = render(state, initializer);
  if (!result.ok) return result;
  active.delete(decl);
  const name = `_schema${definitions.size}`;
  definitions.set(decl, name);
  lines.push(`const ${name} = ${result.value};`);
  return { ok: true, value: name };
};

const sequence = (state: State, items: readonly Expression[]): Result<string> => {
  const parts: string[] = [];
  for (const item of items) {
    const result = render(state, item);
    if (!result.ok) return result;
    parts.push(result.value);
  }
  return { ok: true, value: parts.join(', ') };
};

const renderCall = (state: State, expr: CallExpression): Result<string> => {
  const name = importedName(state, expr.expression, 'valibot');
  if (
    !name ||
    !/^[a-zA-Z_$][\w$]*$/.test(name) ||
    name.endsWith('Async') ||
    expr.typeArguments ||
    expr.questionDotToken
  )
    return failure(expr, 'Only synchronous Valibot calls without type arguments are supported');
  const args = sequence(state, expr.arguments);
  return args.ok ? { ok: true, value: `v.${name}(${args.value})` } : args;
};
const renderObject = (state: State, expr: ObjectLiteralExpression): Result<string> => {
  const { ts } = state;
  const fields: string[] = [];
  for (const prop of expr.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      !(
        ts.isIdentifier(prop.name) ||
        ts.isStringLiteral(prop.name) ||
        ts.isNumericLiteral(prop.name)
      )
    )
      return failure(prop, 'Expected a static property assignment');
    const field = render(state, prop.initializer);
    if (!field.ok) return field;
    fields.push(`${prop.name.getText()}: ${field.value}`);
  }
  return { ok: true, value: `{ ${fields.join(', ')} }` };
};

const renderLiteral = (ts: Compiler['ts'], expr: Expression): Result<string> => {
  if (ts.isStringLiteralLike(expr)) return { ok: true, value: JSON.stringify(expr.text) };
  if (
    ts.isNumericLiteral(expr) ||
    ts.isRegularExpressionLiteral(expr) ||
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword
  )
    return { ok: true, value: expr.getText() };
  return failure(expr, 'Unsupported expression in client validator');
};

const unwrap = (state: State, expr: Expression): Result<string> => {
  const { ts } = state;
  if (ts.isParenthesizedExpression(expr) || ts.isSatisfiesExpression(expr))
    return render(state, expr.expression);
  if (ts.isAsExpression(expr) && expr.type.getText() === 'const') {
    const result = render(state, expr.expression);
    return result.ok ? { ok: true, value: `${result.value} as const` } : result;
  }
  return renderLiteral(ts, expr);
};

// Only reconstruct known expressions to keep server code out of the client module.
const render = (state: State, expr: Expression): Result<string> => {
  const { ts } = state;
  if (ts.isIdentifier(expr)) return reference(state, expr);
  if (ts.isCallExpression(expr)) return renderCall(state, expr);
  if (ts.isObjectLiteralExpression(expr)) return renderObject(state, expr);
  if (ts.isArrayLiteralExpression(expr)) {
    const items = sequence(state, expr.elements);
    return items.ok ? { ok: true, value: `[${items.value}]` } : items;
  }
  return unwrap(state, expr);
};

export const emitValidators = (
  compiler: Compiler,
  schemas: readonly Identifier[],
): Result<string> => {
  const exports = new Map<string, string>();
  const lines: string[] = ['// THIS FILE IS GENERATED. DO NOT EDIT.'];
  if (schemas.length) lines.push("import * as v from 'valibot';", '');
  const state: State = { ...compiler, definitions: new Map(), active: new Set(), lines };
  for (const schema of schemas) {
    const result = reference(state, schema);
    if (!result.ok) return result;
    const previous = exports.get(schema.text);
    if (previous && previous !== result.value)
      return failure(schema, `Duplicate validator export: ${schema.text}`);
    exports.set(schema.text, result.value);
  }
  const bindings = Array.from(exports, ([name, local]) => `${local} as ${name}`);
  lines.push('', `export { ${bindings.join(', ')} };`, '');
  return { ok: true, value: lines.join('\n') };
};
