import { openProject } from './project.js';

export function publicExports(packageDir: string) {
  const project = openProject(packageDir);
  const checker = project.program().getTypeChecker();
  const entries = Object.entries(project.program().getCompilerOptions().paths ?? {});
  return new Set(
    entries.flatMap(([specifier, [path]]) => {
      const file = path && project.program().getSourceFile(project.abs(path));
      const symbol = file && checker.getSymbolAtLocation(file);
      const exported = symbol ? checker.getExportsOfModule(symbol) : [];
      return exported.map((item) => `${specifier} ${item.name}`);
    }),
  );
}
