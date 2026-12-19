import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Each unit reads one user-written form. The fixtures write the form as the type of a property,
// as resolver signatures do, so an alias around the form itself never sneaks in.
const PRELUDE = `
import type { ID } from '../../authoring/scalar/main';
type Thing = { readonly id: ID; readonly label: string; readonly $code: string };
type Other = { readonly id: string };
import type { ModelRef } from '../../authoring/model-ref/main';
type ModelAlias = ModelRef<Thing>;
type ThingRef = Pick<Thing, 'id'>;
type Identity<T> = T;
type RefOf<Model extends { readonly id: string }> = Pick<Model, 'id'>;
`;

const FILE = fileURLToPath(new URL('./subject.ts', import.meta.url));

type Subject = {
  readonly type: ts.Type;
  readonly thing: ts.Type;
  readonly reader: { readonly checker: ts.TypeChecker; readonly ts: typeof ts };
};

/** @throws {Error} */
export const read = (
  form: string,
  declarations = '',
  optionsOverride: Pick<ts.CompilerOptions, 'exactOptionalPropertyTypes'> = {},
): Subject => {
  const text = `${PRELUDE}\n${declarations}\nexport type Subject = { subject: ${form} };\nexport type ThingType = Thing;`;
  const options: ts.CompilerOptions = {
    strict: true,
    types: [],
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    ...optionsOverride,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, language, ...rest) =>
    name === FILE
      ? ts.createSourceFile(name, text, language, true)
      : getSourceFile(name, language, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => name === FILE || fileExists(name);
  const program = ts.createProgram([FILE], options, host);
  const checker = program.getTypeChecker();
  /** @throws {Error} */
  const alias = (name: string): ts.Type => {
    const statement = program
      .getSourceFile(FILE)
      ?.statements.find((node) => ts.isTypeAliasDeclaration(node) && node.name.text === name);
    if (!statement) throw new Error(`missing ${name}`);
    return checker.getTypeAtLocation(statement);
  };
  const subject = checker.getPropertyOfType(alias('Subject'), 'subject');
  if (!subject) throw new Error('missing subject');
  return {
    type: checker.getTypeOfSymbol(subject),
    thing: alias('ThingType'),
    reader: { checker, ts },
  };
};

export const outcome = (result: { readonly kind: string; readonly reason?: string }): string =>
  result.kind === 'rejected' ? `rejected: ${result.reason ?? ''}` : result.kind;
