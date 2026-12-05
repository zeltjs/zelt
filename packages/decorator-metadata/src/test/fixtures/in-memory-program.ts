import * as ts from 'typescript';

const directory = '/virtual';

export type InMemorySubject = {
  readonly checker: ts.TypeChecker;
  /** The return type of the function declared in `subject.ts`. */
  readonly returnType: ts.Type;
};

// Builds a program over in-memory source files, so the types under test stay out of the program
// the package itself is checked with.
/** @throws {Error} */
export const inspectSubject = (files: Readonly<Record<string, string>>): InMemorySubject => {
  const options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ESNext };
  const sources = new Map(
    Object.entries(files).map(([name, text]) => [`${directory}/${name}`, text]),
  );
  const defaults = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...defaults,
    getCurrentDirectory: () => directory,
    getSourceFile: (name, languageVersion) => {
      const text = sources.get(name);
      return text === undefined
        ? defaults.getSourceFile(name, languageVersion)
        : ts.createSourceFile(name, text, languageVersion, true);
    },
    fileExists: (name) => sources.has(name) || defaults.fileExists(name),
    readFile: (name) => sources.get(name) ?? defaults.readFile(name),
  };
  const program = ts.createProgram([...sources.keys()], options, host);
  const checker = program.getTypeChecker();
  const subject = program
    .getSourceFile(`${directory}/subject.ts`)
    ?.statements.find(ts.isFunctionDeclaration);
  const signature = subject ? checker.getSignatureFromDeclaration(subject) : undefined;
  if (!signature) throw new Error('subject.ts must declare a function');
  return { checker, returnType: signature.getReturnType() };
};
